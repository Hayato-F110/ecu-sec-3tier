"""一括確認マトリクス（メーカー用）。行＝ECU、列＝対策項目、セル＝状態。

守りの決まり（CLAUDE.md・docs/test-plans/SC3-11.md）：
- 呼べるのはメーカーの会社のシステム管理者・確認者だけ（app/deps.py の oem_user）
- 承認済みの版だけを見せる。新しい版が承認されるまで、前の承認済みの版を見せる（決まり4）
- 下書き・承認待ち・差し戻しの版の中身は、どの形でも返さない
- 一覧は読むだけなので監査ログは書かない。確認完了・修正依頼は監査ログに残す
- 絞り込み（SC3-17）は API で行う。値が決まりの外なら 422。知らない名前の条件は無視する
- CSV の出力（SC3-17）は状態だけを出す（根拠の文・コメントは出さない）。表計算ソフトが式として
  動かさないよう、すべての値を " で囲み、式の始まりの文字で始まる値の先頭に ' を付ける。
  会社の外へ持ち出せる形なので、出力は監査ログに残す（条件と件数）
"""

import csv
import io
from typing import Annotated, Literal

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request, status
from fastapi.responses import Response
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError

from app.api.ecus import client_ip, commit_with_log
from app.deps import BIGINT_MAX, Db, OemUser, Repo, recheck_user, reviewer_of_ecu
from app.models import (
    Assessment,
    AuditLog,
    Comment,
    Ecu,
    User,
)
from app.schemas import (
    ChangeRequestIn,
    ConfirmIn,
    EntryStatus,
    MatrixCell,
    MatrixItem,
    MatrixRow,
    MatrixView,
    ReviewOut,
)
from app.unread import unread_counts

router = APIRouter(prefix="/api/matrix", tags=["matrix"])

# 絞り込みの条件（docs/test-plans/SC3-17.md の決めたこと Q・R）。省略は「すべて」
SupplierFilter = Annotated[int | None, Query(gt=0, le=BIGINT_MAX)]
ReviewFilter = Annotated[Literal["unreviewed", "confirmed", "change_requested"] | None, Query()]
ItemFilter = Annotated[EntryStatus | None, Query()]


def build_matrix(
    db: Db,
    repo: Repo,
    user: OemUser,
    supplier_id: int | None,
    review_status: str | None,
    item_status: str | None,
) -> MatrixView:
    """マトリクスを作り、条件で行を絞る（JSON と CSV で同じ関数を使い、意味をそろえる）。
    - supplier_id：その会社の ECU だけ（メーカーの会社・ない番号なら0行）
    - review_status：承認済みの版の確認状況（承認済みの版がない行は、どれにも当たらない）
    - item_status：その状態の対策項目を1つ以上もつ ECU（承認済みの版の状態で見る）
    列（対策項目）は絞らない
    """
    view = _whole_matrix(user, db, repo)
    view.rows = [
        r
        for r in view.rows
        if (supplier_id is None or r.supplier_id == supplier_id)
        and (review_status is None or r.review_status == review_status)
        and (item_status is None or any(c.status == item_status for c in r.cells))
    ]
    return view


@router.get("", response_model=MatrixView)
def get_matrix(
    user: OemUser,
    db: Db,
    repo: Repo,
    supplier_id: SupplierFilter = None,
    review_status: ReviewFilter = None,
    item_status: ItemFilter = None,
) -> MatrixView:
    return build_matrix(db, repo, user, supplier_id, review_status, item_status)


# CSV の値がこの文字で始まると、表計算ソフトが式として動かす（CSV injection）。
# 全角の ＝＋－＠ も式とみなすソフトがあるので含める（SC3-17 レビュー1回目の6）
FORMULA_FIRST = ("=", "+", "-", "@", "\t", "\r", "＝", "＋", "－", "＠")
# 読み込むときに先頭の空白を外すソフトがあるので、空白（半角・全角）を飛ばしてから見る
LEADING_SPACES = " 　"
# UTF-8 の印（BOM）。Excel が文字コードを取り違えないように、CSV の先頭に付ける
BOM = chr(0xFEFF)


def _cell(value: object) -> str:
    text = "" if value is None else str(value)
    return "'" + text if text.lstrip(LEADING_SPACES).startswith(FORMULA_FIRST) else text


@router.get(".csv", response_class=Response)
def export_matrix_csv(
    user: OemUser,
    db: Db,
    repo: Repo,
    request: Request,
    supplier_id: SupplierFilter = None,
    review_status: ReviewFilter = None,
    item_status: ItemFilter = None,
) -> Response:
    """今の条件のマトリクスを CSV で返す（決めたこと M・P）。出力したことを監査ログに残す。
    Excel で文字化けしないよう、先頭に BOM（UTF-8 の印）を付ける
    """
    view = build_matrix(db, repo, user, supplier_id, review_status, item_status)
    out = io.StringIO()
    writer = csv.writer(out, quoting=csv.QUOTE_ALL, lineterminator="\r\n")
    writer.writerow(
        [_cell(v) for v in ("会社", "ECU", "品番", "車種", "版", "確認状況")]
        + [_cell(i.code) for i in view.items]
    )
    for r in view.rows:
        writer.writerow(
            [
                _cell(v)
                for v in (
                    r.supplier_name,
                    r.ecu_name,
                    r.part_no,
                    r.vehicle_model,
                    r.version,
                    r.review_status,
                    *(c.status for c in r.cells),
                )
            ]
        )

    # 条件は決まりの中の値だけ（入口で確かめ済み）なので、そのまま書いても 200 文字を超えない
    conditions = "&".join(
        f"{k}={v}"
        for k, v in (
            ("supplier_id", supplier_id),
            ("review_status", review_status),
            ("item_status", item_status),
        )
        if v is not None
    )
    db.add(
        AuditLog(
            user_id=user.id,
            action="matrix_exported",
            target=f"matrix:{conditions or 'all'};rows={len(view.rows)}",
            ip=client_ip(request),
        )
    )
    db.commit()
    return Response(
        content=BOM + out.getvalue(),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="matrix.csv"'},
    )


def _whole_matrix(user: OemUser, db: Db, repo: Repo) -> MatrixView:
    items = repo.all_measure_items()

    # ECU ごとの、承認済みの版の中でいちばん新しい版（作業中の版は見ない）
    approved = repo.newest_approved_by_ecu()
    # 承認済みの版の、項目ごとの状態だけを読む（根拠・対応予定日は読まない）
    statuses = repo.entry_statuses([a.id for a in approved.values()])

    # 未読の数は、コメントの切り出しのときに読み書きの層へ移す（SC3-22）
    unread = unread_counts(db, user, list(approved))
    rows = []
    for ecu, company in repo.ecus_with_supplier_by_name():
        a = approved.get(ecu.id)
        rows.append(
            MatrixRow(
                ecu_id=ecu.id,
                supplier_id=company.id,
                supplier_name=company.name,
                ecu_name=ecu.name,
                part_no=ecu.part_no,
                vehicle_model=ecu.vehicle_model,
                version=a.version if a else None,
                review_status=a.review_status if a else None,
                unread_count=unread.get(ecu.id, 0),
                cells=[
                    MatrixCell(item_id=m.id, status=statuses.get((a.id, m.id)) if a else None)
                    for m in items
                ],
            )
        )
    return MatrixView(
        items=[MatrixItem(id=m.id, code=m.code, title=m.title) for m in items], rows=rows
    )


# ---- 確認完了・修正依頼（docs/test-plans/SC3-15.md の #1〜#3） ----
# 調べる順番：401 → メーカーの会社か（403）→ ECU があるか（404）→ 確認者か（403）
# → 本文の形（422）→ 状態（409）

Reviewer = Annotated[tuple[Ecu, User], Depends(reviewer_of_ecu)]
# 「result」の値で形を選ぶ（修正依頼のときだけ理由が必須。確認完了に理由を送ると 422）
ReviewIn = Annotated[ConfirmIn | ChangeRequestIn, Body(discriminator="result")]


@router.post("/ecus/{ecu_id}/review", response_model=ReviewOut)
def review(body: ReviewIn, target: Reviewer, db: Db, request: Request) -> ReviewOut:
    """最新の承認済みの版に、確認完了か修正依頼を記録する（1つの版に1回だけ）。
    修正依頼の理由は、種類「修正依頼」のコメントとして残す（監査ログには入れない）。
    修正依頼のあと、サプライヤが保存すると新しい版の下書きができる（app/api/ecus.py の new_version）
    """
    ecu, user = target
    # ECU の行と版をロックしてから状態を確かめる（同時の確認を1つずつにする）
    db.execute(select(Ecu.id).where(Ecu.id == ecu.id).with_for_update())
    recheck_user(db, user)
    current = db.scalars(
        select(Assessment)
        .where(Assessment.ecu_id == ecu.id, Assessment.status == "approved")
        .order_by(Assessment.version.desc())
        .limit(1)
        .with_for_update()
    ).one_or_none()
    if current is None:
        raise HTTPException(status.HTTP_409_CONFLICT, detail="承認済みの版がありません")
    if body.version > current.version:
        raise HTTPException(status.HTTP_409_CONFLICT, detail="その版はまだ承認されていません")
    if body.version < current.version:
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="新しい版が承認されました。見直してください"
        )
    if current.review_status != "unreviewed":
        raise HTTPException(status.HTTP_409_CONFLICT, detail="この版はすでに確認済みです")

    # DB の時計（トランザクションの開始の時刻）。ほかのコメント・監査ログの日時（server_default
    # の now()）と同じ時計にし、アプリと DB の時計のずれで並びが前後しないようにする。
    # 欄を書き換える前に読む（この問い合わせの前に、書きかけの行が自動で DB に送られ、
    # 「確認者があれば日時も必須」の制約に当たるため）
    now = db.scalar(select(func.now()))
    current.review_status = body.result
    current.reviewed_by = user.id
    current.reviewed_at = now
    if isinstance(body, ChangeRequestIn):
        # コメントの日時は確認の日時にそろえる（同じ1回の操作なので、並べたとき前後しない）
        comment = Comment(
            assessment_id=current.id,
            author_id=user.id,
            kind="change_request",
            body=body.reason,
            created_at=current.reviewed_at,
        )
        db.add(comment)
        # コメントの番号を得るために DB へ送る。ここで制約に当たっても 500 にせず、
        # 確定のときと同じく 409 にし、何も残さない
        try:
            db.flush()
        except IntegrityError as exc:
            db.rollback()
            raise HTTPException(
                status.HTTP_409_CONFLICT, detail="ほかの操作と重なりました。やり直してください"
            ) from exc
        # コメントも監査ログでたどれるように、コメントの番号の行を足す（本文は入れない。決まり5）
        db.add(
            AuditLog(
                user_id=user.id,
                action="comment_change_request",
                target=f"comment:{comment.id}",
                ip=client_ip(request),
            )
        )
        action = "request_change"
    else:
        action = "confirm"
    commit_with_log(db, user, action, current, request)
    return ReviewOut(ecu_id=ecu.id, version=current.version, review_status=current.review_status)

"""コメント（質問・回答）と既読（サプライヤとメーカーの両方が呼ぶ。docs/test-plans/SC3-15.md）。

守りの決まり（CLAUDE.md）：
- 会社ごとの絞り込みは app/deps.py の visible_ecu（サプライヤは自社の ECU だけ。
  他社も存在しない番号も同じ 404。メーカーは全社）
- コメントは最新の承認済みの版に付ける（決めたこと1）。質問・回答は状態を変えない
- 書いた人は、ログインした本人。返すのは会社の名前だけ（メールアドレス・利用者の番号は返さない）
- 質問・回答は監査ログに残す（本文は入れない）

調べる順番（投稿）：401 → 会社の種類と役割（403）→ 見える ECU か（404）
→ 質問か回答ができる役割か（403）→ 本文の形（422）→ その種類を書ける役割か（403）
→ 版（409）→ 対策項目・親のコメント（422）
"""

from typing import Annotated

from fastapi import APIRouter, Body, Depends, HTTPException, Query, Request, status
from sqlalchemy import and_, literal, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError

from app.api.ecus import approved_version, approved_versions, client_ip, latest_approved
from app.deps import BIGINT_MAX, Db, MemberUser, VisibleEcu, commenter_of_ecu, recheck_user
from app.models import Assessment, AuditLog, Comment, CommentRead, Company, Ecu, MeasureItem, User
from app.schemas import (
    AnswerIn,
    CommentOut,
    CommentsView,
    MatrixItem,
    QuestionIn,
    ReadIn,
    ThreadOut,
    UnreadOut,
)
from app.unread import unread_counts

router = APIRouter(prefix="/api/ecus", tags=["comments"])

Commenter = Annotated[tuple[Ecu, User], Depends(commenter_of_ecu)]
# 「kind」の値で形を選ぶ（質問には版の番号、回答には親の番号が必須。修正依頼は確認の API だけ）
CommentIn = Annotated[QuestionIn | AnswerIn, Body(discriminator="kind")]
# 種類ごとに、書ける役割（仕様の役割の表）
WRITERS = {"question": "reviewer", "answer": "approver"}


@router.get("/{ecu_id}/comments", response_model=CommentsView)
def get_comments(
    ecu: VisibleEcu,
    user: MemberUser,
    db: Db,
    version: Annotated[int | None, Query(gt=0, le=BIGINT_MAX)] = None,
) -> CommentsView:
    """承認済みの版のコメント。version がなければ最新の承認済みの版。読むだけで、既読にはしない。
    前の版（SC3-57）は読むだけで、未読の印を付けない（未読は最新の版だけ。決めたこと L）。
    承認済みでない版・ない版は、ない ECU と同じ 404（中身も有無も見せない）"""
    latest = latest_approved(db, ecu.id)
    current = latest if version is None else approved_version(db, ecu.id, version)
    versions = approved_versions(db, ecu.id)
    if current is None:
        return CommentsView(
            ecu_name=ecu.name, part_no=ecu.part_no, version=None, items=[], threads=[]
        )
    is_latest = latest is not None and current.id == latest.id
    threads: dict[int, ThreadOut] = {}
    # 番号の順（ECU の行のロックで1件ずつ作るので、書いた順と同じ）。質問は回答より必ず先に来る
    for comment, company_name, read_by in db.execute(
        select(Comment, Company.name, CommentRead.user_id)
        .join(User, User.id == Comment.author_id)
        .join(Company, Company.id == User.company_id)
        .outerjoin(
            CommentRead,
            and_(CommentRead.comment_id == Comment.id, CommentRead.user_id == user.id),
        )
        .where(Comment.assessment_id == current.id)
        .order_by(Comment.id)
    ).tuples():
        unread = is_latest and comment.author_id != user.id and read_by is None
        out = comment_out(comment, company_name, unread)
        if comment.parent_id is None:
            threads[comment.id] = ThreadOut(**out.model_dump(), answers=[])
        else:
            threads[comment.parent_id].answers.append(out)
    # 全社共通のマスタ（会社のデータは含まない）。マトリクスと同じ並び順
    items = db.scalars(select(MeasureItem).order_by(MeasureItem.sort_order, MeasureItem.id))
    return CommentsView(
        ecu_name=ecu.name,
        part_no=ecu.part_no,
        version=current.version,
        items=[MatrixItem(id=m.id, code=m.code, title=m.title) for m in items],
        threads=list(threads.values()),
        approved_versions=versions,
    )


def comment_out(comment: Comment, company_name: str, unread: bool) -> CommentOut:
    return CommentOut(
        id=comment.id,
        kind=comment.kind,
        item_id=comment.item_id,
        body=comment.body,
        company_name=company_name,
        created_at=comment.created_at,
        unread=unread,
    )


@router.post("/{ecu_id}/comments", response_model=CommentOut)
def add_comment(body: CommentIn, target: Commenter, db: Db, request: Request) -> CommentOut:
    ecu, user = target
    if user.role != WRITERS[body.kind]:
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="この操作はできません")
    # ECU の行をロックしてから版を決める（新しい版の承認と同時でも、前の版に付けない）
    db.execute(select(Ecu.id).where(Ecu.id == ecu.id).with_for_update())
    recheck_user(db, user)
    current = latest_approved(db, ecu.id)
    if current is None:
        raise HTTPException(status.HTTP_409_CONFLICT, detail="承認済みの版がありません")

    parent_id = None
    if isinstance(body, QuestionIn):
        if body.version > current.version:
            raise HTTPException(status.HTTP_409_CONFLICT, detail="その版はまだ承認されていません")
        if body.version < current.version:
            raise HTTPException(
                status.HTTP_409_CONFLICT, detail="新しい版が承認されました。見直してください"
            )
        item_id = body.item_id
        if item_id is not None and db.get(MeasureItem, item_id) is None:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, detail="存在しない対策項目です"
            )
    else:
        # 親は、この ECU の最新の承認済みの版の質問だけ。ほかの ECU・他社のコメントも、
        # 存在しない番号も、同じ 422（存在が漏れない）
        parent = db.scalars(
            select(Comment).where(
                Comment.id == body.parent_id,
                Comment.assessment_id == current.id,
                Comment.kind == "question",
            )
        ).one_or_none()
        if parent is None:
            # 同じ ECU の前の版の質問なら、版が変わったことを伝える（同じ ECU の中だけを調べるので、
            # 他社・ほかの ECU のコメントは、存在しない番号と同じ 422 のまま）
            old = db.scalar(
                select(Comment.id)
                .join(Assessment, Assessment.id == Comment.assessment_id)
                .where(
                    Comment.id == body.parent_id,
                    Comment.kind == "question",
                    Assessment.ecu_id == ecu.id,
                )
            )
            if old is not None:
                raise HTTPException(
                    status.HTTP_409_CONFLICT, detail="新しい版が承認されました。見直してください"
                )
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, detail="回答する質問がありません"
            )
        parent_id, item_id = parent.id, parent.item_id

    company = db.get_one(Company, user.company_id)
    comment = Comment(
        assessment_id=current.id,
        item_id=item_id,
        parent_id=parent_id,
        author_id=user.id,
        kind=body.kind,
        body=body.body,
    )
    db.add(comment)
    # DB の制約の違反は 409 にし、何も残さない
    try:
        db.flush()
        db.add(
            AuditLog(
                user_id=user.id,
                action=f"comment_{body.kind}",
                target=f"comment:{comment.id}",
                ip=client_ip(request),
            )
        )
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="ほかの操作と重なりました。やり直してください"
        ) from exc
    return comment_out(comment, company.name, unread=False)


@router.post("/{ecu_id}/comments/read", response_model=UnreadOut)
def mark_read(body: ReadIn, ecu: VisibleEcu, user: MemberUser, db: Db) -> UnreadOut:
    """画面で見た番号（up_to_id）までを、自分だけ既読にする。
    見たあとに届いたコメントは未読のまま残る。何度呼んでも同じ（すでに既読なら何もしない）"""
    current = latest_approved(db, ecu.id)
    if current is not None:
        # DB の中で1文で書く（件数に比例して大きな文にしない）。番号の順に書き、同じ人の2つの画面が
        # 同時に呼んでも、行のロックの取り合いにしない
        seen = (
            select(literal(user.id), Comment.id)
            .where(
                Comment.assessment_id == current.id,
                Comment.id <= body.up_to_id,
                Comment.author_id != user.id,
            )
            .order_by(Comment.id)
        )
        db.execute(
            insert(CommentRead)
            .from_select(["user_id", "comment_id"], seen)
            .on_conflict_do_nothing()
        )
        db.commit()
    return UnreadOut(unread_count=unread_counts(db, user, [ecu.id]).get(ecu.id, 0))

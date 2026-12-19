"""ダミーデータの投入。すべて架空（実在の会社・ECU・対策の情報は含まない）。

使い方（backend で）：
- uv run python -m app.seed：ダミーデータを入れる
- uv run python -m app.seed --set-passwords：今ある全員のパスワードのハッシュだけを入れ直す
- パスワードは環境変数 SEED_USER_PASSWORD（.env）。なければ全員「!」（ログインできない印）。
  平文のパスワードはリポジトリにも DB にも置かない（DB には bcrypt のハッシュだけ）
- 乱数の種を固定しているので、何度作り直しても同じデータになる
- 会社が1件でもあれば何もしない（2回流しても増えない）
- メールは example.com（例示専用に予約されたドメイン）、IP は 192.0.2.0/24（文書用に予約された範囲）
"""

import argparse
import random
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from pydantic import SecretStr
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import REPO_ROOT
from app.models import (
    Assessment,
    AssessmentEditor,
    AssessmentEntry,
    AuditLog,
    Comment,
    CommentRead,
    Company,
    Ecu,
    MeasureItem,
    User,
)
from app.security import MAX_PASSWORD_BYTES, hash_password

SEED = 2026
# パスワードではなく「ログインできない」印
LOCKED_PASSWORD = "!"  # noqa: S105
START = datetime(2026, 11, 1, 9, 0, tzinfo=ZoneInfo("Asia/Tokyo"))

MEASURE_ITEMS = [
    (
        "SECURE_BOOT",
        "セキュアブート",
        "起動時にソフトの署名を確かめ、改ざんされたソフトを動かさない",
    ),
    (
        "SECOC",
        "メッセージ認証（SecOC）",
        "車内ネットワークのメッセージに認証子を付け、なりすましを防ぐ",
    ),
    ("DEBUG_PORT", "デバッグポートの無効化", "出荷品で JTAG などのデバッグ用の口を閉じる"),
    ("KEY_MGMT", "鍵管理", "鍵を安全な領域に置き、書き込み・更新の手順を決める"),
    ("UPDATE_SIG", "更新ソフトの署名検証", "書き換えるソフトの署名を確かめてから更新する"),
    ("VULN_MON", "脆弱性の監視", "使っている部品の脆弱性情報を集めて評価する"),
    ("DIAG_AUTH", "診断アクセスの認証", "診断機からの書き換え・読み出しの前に認証する"),
    ("IDS", "侵入検知", "車内ネットワークの異常な通信を見つけて記録する"),
    ("SEC_LOG", "セキュリティログ", "セキュリティに関わる出来事を記録し、改ざんを防ぐ"),
    ("CRYPTO", "暗号の実装", "推奨される暗号の方式と鍵の長さを使う"),
]
ECU_NAMES = [
    "ゲートウェイ",
    "ボディ制御",
    "パワートレイン制御",
    "ブレーキ制御",
    "ステアリング制御",
    "メーター",
    "車載情報機器",
    "テレマティクス",
    "運転支援",
    "バッテリー管理",
]
VEHICLE_MODELS = ["架空車 Alpha", "架空車 Beta", "架空車 Gamma"]
SUPPLIER_LETTERS = ["a", "b", "c", "d"]
ECUS_PER_SUPPLIER = [8, 8, 7, 7]  # 合計 30
ENTRY_STATUSES = ["done", "done", "done", "in_progress", "not_done", "not_applicable"]


@dataclass
class SupplierUsers:
    company: Company
    admin: User
    editor: User
    approver: User


class Clock:
    """作成日時を少しずつ進める（同じ時刻ばかりにしない）。"""

    def __init__(self) -> None:
        self.now = START

    def tick(self, minutes: int = 37) -> datetime:
        self.now += timedelta(minutes=minutes)
        return self.now


def new_user(company: Company, prefix: str, role: str, password_hash: str) -> User:
    return User(
        company_id=company.id,
        email=f"{prefix}-{role}@example.com",
        password_hash=password_hash,
        role=role,
    )


def seed(session: Session, password: str | None = None) -> bool:
    """ダミーデータを入れる。入れたら True、すでにデータがあれば何もせず False。

    password があれば全員にそのハッシュ、なければ全員「!」（ログインできない）。
    """
    if session.scalar(select(func.count()).select_from(Company)):
        return False
    # bcrypt はわざと遅い（1回 0.2 秒ほど）。全員分を計算せず、1回だけ計算して使い回す
    hashed = hash_password(password) if password else LOCKED_PASSWORD

    # 暗号用ではない。毎回同じ並びにするため
    rng = random.Random(SEED)  # noqa: S311
    clock = Clock()

    # メーカーの会社と利用者
    oem = Company(name="架空自動車 株式会社", type="oem")
    session.add(oem)
    session.flush()
    oem_admin = new_user(oem, "oem", "sys_admin", hashed)
    reviewer = new_user(oem, "oem", "reviewer", hashed)
    session.add_all([oem_admin, reviewer])

    items = [
        MeasureItem(code=code, title=title, description=desc, sort_order=n)
        for n, (code, title, desc) in enumerate(MEASURE_ITEMS, start=1)
    ]
    session.add_all(items)

    # サプライヤの会社と、役割ごとに1人ずつの利用者
    suppliers: list[SupplierUsers] = []
    for letter in SUPPLIER_LETTERS:
        company = Company(name=f"架空電装 {letter.upper()} 社", type="supplier")
        session.add(company)
        session.flush()
        su = SupplierUsers(
            company,
            new_user(company, letter, "supplier_admin", hashed),
            new_user(company, letter, "editor", hashed),
            new_user(company, letter, "approver", hashed),
        )
        session.add_all([su.admin, su.editor, su.approver])
        suppliers.append(su)
    session.flush()

    # ECU と版の履歴。4つの型を順に割り当て、どの画面にも中身が出るようにする
    for su, letter, count in zip(suppliers, SUPPLIER_LETTERS, ECUS_PER_SUPPLIER, strict=True):
        for i in range(count):
            ecu = Ecu(
                supplier_id=su.company.id,
                name=ECU_NAMES[i % len(ECU_NAMES)],
                part_no=f"DMY-{letter.upper()}{i + 1:03d}",
                vehicle_model=VEHICLE_MODELS[i % len(VEHICLE_MODELS)],
            )
            session.add(ecu)
            session.flush()
            add_history(session, rng, clock, ecu, su, reviewer, items, pattern=i % 4)

    session.flush()
    return True


def add_history(
    session: Session,
    rng: random.Random,
    clock: Clock,
    ecu: Ecu,
    su: SupplierUsers,
    reviewer: User,
    items: list[MeasureItem],
    pattern: int,
) -> None:
    """ECU ごとの版の履歴。pattern で、どの状態の版を作るかを変える。
    0：承認済み（未確認）
    1：承認済み（確認完了、質問と回答あり）→ 新しい版が承認待ち
    2：承認済み（修正依頼中）→ 新しい版が差し戻し
    3：下書きだけ
    """
    if pattern == 3:
        draft = Assessment(ecu_id=ecu.id, version=1, status="draft")
        add_version(session, rng, draft, items, su.editor)
        return

    # 出来事は「申請 → 承認 → コメント → 確認 → 次の版の申請」の順。
    # 監査ログの日時は、その出来事の日時（submitted_at など）をそのまま使う
    v1 = approved_version(clock, ecu, su)
    add_version(session, rng, v1, items, su.editor)
    audit(session, su.editor, "submit", f"assessment:{v1.id}", v1.submitted_at)
    audit(session, su.approver, "approve", f"assessment:{v1.id}", v1.approved_at)

    if pattern == 0:
        return

    if pattern == 1:
        # 質問と回答があり、確認完了のあとに、次の版を申請した
        question = add_comment(session, clock, v1, reviewer, "question", items[0])
        answer = add_comment(session, clock, v1, su.approver, "answer", items[0], question)
        session.add_all(
            [
                CommentRead(user_id=su.approver.id, comment_id=question.id, read_at=clock.tick()),
                CommentRead(user_id=reviewer.id, comment_id=answer.id, read_at=clock.tick()),
            ]
        )
        review(session, clock, v1, reviewer, "confirmed")
        v2 = Assessment(
            ecu_id=ecu.id,
            version=2,
            status="pending",
            submitted_by=su.editor.id,
            submitted_at=clock.tick(),
        )
        add_version(session, rng, v2, items, su.editor)
        audit(session, su.editor, "submit", f"assessment:{v2.id}", v2.submitted_at)
    else:
        # 修正依頼を受けて次の版を申請したが、差し戻された
        request = add_comment(session, clock, v1, reviewer, "change_request", items[1])
        session.add(CommentRead(user_id=su.editor.id, comment_id=request.id, read_at=clock.tick()))
        review(session, clock, v1, reviewer, "change_requested")
        v2 = Assessment(
            ecu_id=ecu.id,
            version=2,
            status="rejected",
            submitted_by=su.editor.id,
            submitted_at=clock.tick(),
            reject_reason="（ダミー）根拠の説明が足りないため差し戻します",
        )
        add_version(session, rng, v2, items, su.editor)
        audit(session, su.editor, "submit", f"assessment:{v2.id}", v2.submitted_at)
        audit(session, su.approver, "reject", f"assessment:{v2.id}", clock.tick())


def review(session: Session, clock: Clock, version: Assessment, reviewer: User, status: str):
    """メーカーの確認者が、確認完了か修正依頼を記録する。"""
    version.review_status = status
    version.reviewed_by = reviewer.id
    version.reviewed_at = clock.tick()
    action = "confirm" if status == "confirmed" else "request_change"
    audit(session, reviewer, action, f"assessment:{version.id}", version.reviewed_at)


def approved_version(clock: Clock, ecu: Ecu, su: SupplierUsers) -> Assessment:
    return Assessment(
        ecu_id=ecu.id,
        version=1,
        status="approved",
        submitted_by=su.editor.id,
        submitted_at=clock.tick(),
        approved_by=su.approver.id,
        approved_at=clock.tick(),
        review_status="unreviewed",
    )


def add_version(
    session: Session,
    rng: random.Random,
    version: Assessment,
    items: list[MeasureItem],
    editor: User,
) -> None:
    session.add(version)
    session.flush()
    session.add(AssessmentEditor(assessment_id=version.id, user_id=editor.id))
    for item in items:
        status = rng.choice(ENTRY_STATUSES)
        planned = None
        # 対応中・未対応には対応予定日が要る（申請のときの決まりと同じ）
        if status in ("in_progress", "not_done"):
            planned = date(2027, 1, 1) + timedelta(days=rng.randrange(0, 180))
        session.add(
            AssessmentEntry(
                assessment_id=version.id,
                item_id=item.id,
                status=status,
                evidence=f"（ダミー）{item.title}の対応状況の説明",
                planned_date=planned,
            )
        )


def add_comment(
    session: Session,
    clock: Clock,
    version: Assessment,
    author: User,
    kind: str,
    item: MeasureItem,
    parent: Comment | None = None,
) -> Comment:
    body = {
        "question": f"（ダミー）{item.title}の根拠の資料を教えてください",
        "answer": "（ダミー）設計書の該当の節を追記しました",
        "change_request": f"（ダミー）{item.title}の対応予定日を見直してください",
    }[kind]
    comment = Comment(
        assessment_id=version.id,
        item_id=item.id,
        parent_id=parent.id if parent else None,
        author_id=author.id,
        kind=kind,
        body=body,
        created_at=clock.tick(),
    )
    session.add(comment)
    session.flush()
    # コメントも監査ログに残す
    audit(session, author, f"comment_{kind}", f"comment:{comment.id}", comment.created_at)
    return comment


def audit(session: Session, user: User, action: str, target: str, at: datetime | None) -> None:
    # 日時が空だと created_at に NULL が入り、NOT NULL で失敗する。呼び出しの誤りとして止める
    if at is None:
        raise ValueError(f"監査ログの日時が空：{action} {target}")
    session.add(
        AuditLog(
            user_id=user.id,
            action=action,
            target=target,
            ip=f"192.0.2.{user.id % 250 + 1}",
            created_at=at,
        )
    )


def set_passwords(session: Session, password: str) -> int:
    """今ある全員のパスワードのハッシュだけを入れ直す（ほかの列は変えない）。変えた人数を返す。

    データを消さずに（docker compose down -v なしで）ログインできるようにするため。
    """
    hashed = hash_password(password)
    users = list(session.scalars(select(User)))
    for user in users:
        user.password_hash = hashed
    session.flush()
    return len(users)


class SeedSettings(BaseSettings):
    """ダミーデータの利用者のパスワード。main() だけで読む（テストは .env に左右されない）。"""

    model_config = SettingsConfigDict(env_file=REPO_ROOT / ".env", extra="ignore")
    seed_user_password: SecretStr | None = None


def main() -> None:
    from app.db import make_engine

    parser = argparse.ArgumentParser(description="ダミーデータ")
    parser.add_argument(
        "--set-passwords",
        action="store_true",
        help="今ある全員のパスワードのハッシュだけを SEED_USER_PASSWORD で入れ直す",
    )
    args = parser.parse_args()
    # .env か環境変数からだけ受け取る。コマンドの引数では受け取らない
    # （引数はシェルの履歴やプロセスの一覧に残るため）
    secret = SeedSettings().seed_user_password
    password = (secret.get_secret_value() if secret else "") or None  # 空は「なし」
    if args.set_passwords and password is None:
        raise SystemExit("SEED_USER_PASSWORD が空です（.env に入れてください）")
    if password is not None and len(password.encode("utf-8")) > MAX_PASSWORD_BYTES:
        raise SystemExit(f"SEED_USER_PASSWORD は {MAX_PASSWORD_BYTES} バイトまでにしてください")

    engine = make_engine()
    with Session(engine) as session, session.begin():
        if args.set_passwords:
            set_passwords(session, password)  # pyright: ignore[reportArgumentType]
            # 表示する人数は、パスワードを受け取った関数の戻り値ではなく、別に数え直す
            # （パスワードの値から出た値を表示していない、とコードの解析が分かるように）
            count = session.scalar(select(func.count()).select_from(User))
            message = f"{count} 人のパスワードを入れ直した"
        else:
            inserted = seed(session, password)
            message = "ダミーデータを入れた" if inserted else "データがすでにあるので何もしなかった"
    print(message)
    engine.dispose()


if __name__ == "__main__":
    main()

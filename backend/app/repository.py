"""読み書きの層。API はこの関数だけを呼び、DB の種類を知らない。

車載でいえば、アプリから直にレジスタを触っていた所を、ドライバの層に切り出す形。
ここには決まり（Repository）と PostgreSQL 用（SqlRepository）を置く。DynamoDB 用は
app/dynamo_repository.py で、同じ関数を持つ。会社ごとの絞り込みは、絞り込みの引数を
必ず取る関数にして、呼ぶ側が書き忘れないようにする。
"""

from collections.abc import Collection, Iterator
from contextlib import contextmanager
from datetime import date, datetime
from typing import Protocol

from sqlalchemy import ColumnElement, Subquery, and_, case, func, literal, null, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.login_limit import LOCK_TIME, MAX_FAILURES
from app.models import (
    OPEN_STATUSES,
    Assessment,
    AssessmentEditor,
    AssessmentEntry,
    AuditLog,
    Comment,
    CommentRead,
    Company,
    Ecu,
    LoginAttempt,
    MeasureItem,
    User,
)

# 入力1件の値：(対策項目の番号, 状態, 根拠, 対応予定日)
EntryValues = tuple[int, str | None, str | None, date | None]


class Conflict(Exception):
    """一意の決まり・状態の決まりに反した書き込み（同時の操作など）。API は 409 にする。
    PostgreSQL では制約の違反、DynamoDB では条件つきの書き込みの失敗をこれに置き換え、
    API が DB の種類ごとの例外を知らなくて済むようにする"""


class Overlapped(Conflict):
    """一意の決まりではなく、同時の操作と重なって断られた（DynamoDB の版の条件）。
    重複（「メールアドレスは使われています」など）と言わず、やり直しを求める。
    PostgreSQL は行のロックで待つので、これは出さない"""


class TooLarge(Exception):
    """1回に書く中身が、保存先の上限を超えた（DynamoDB の1項目は 400KB まで）。API は 422 にする。
    出典：https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/ServiceQuotas.html"""


# API が 409 にする例外。PostgreSQL では、読む問い合わせの前に書きかけの行が自動で送られ
# （autoflush）、そこで制約の違反が起きることがあるので、IntegrityError も入れる
# （置き換えきれない所でも、409 にする）
CONFLICT_ERRORS: tuple[type[Exception], ...] = (Conflict, IntegrityError)


@contextmanager
def _conflict_on_integrity_error() -> Iterator[None]:
    try:
        yield
    except IntegrityError as exc:
        raise Conflict(str(exc.orig)) from exc


class Repository(Protocol):
    def user_by_email(self, email: str) -> User | None:
        """メールアドレスで利用者を探す。大文字・小文字を区別しない"""
        ...

    def count_login_attempt(self, user_id: int, *, now: datetime) -> int | None:
        """ログインの試みを1つ数え、続けて何回目か（1〜MAX_FAILURES）を返す。
        MAX_FAILURES 回目で止める期限を入れる。止めている間は数えずに None。
        呼んだらすぐ commit して確定する（照合の間、行のロックを持ち続けない）"""
        ...

    def clear_login_attempts(self, user_id: int, *, attempt: int) -> None:
        """ログインの成功で、続けての失敗の数を 0 に戻す（commit で確定）。attempt は自分が
        何回目か（count_login_attempt の結果）。数が attempt のままのときだけ戻す：照合の間に
        ほかの要求が数えた失敗と、付けた止めを、本人の成功で消さない
        （止めが付くのは数が MAX_FAILURES のときだけなので、それを付けた本人だけが消せる）"""
        ...

    def unlock_login(self, user_id: int) -> None:
        """管理者が止めを解く：期限を消し、失敗の数を 0 にする。数えたことのない人なら
        何もしない。PostgreSQL は commit で確定、DynamoDB はすぐ確定（取引に入れると、攻撃者が
        数えている最中に取引ごと断られて解けない）"""
        ...

    def login_locks(self, user_ids: list[int], *, now: datetime) -> set[int]:
        """user_ids のうち、今ログインを止められている人（期限ちょうどは止まっていない）"""
        ...

    def add_audit_log(
        self, *, user_id: int | None, action: str, target: str, ip: str | None
    ) -> None:
        """監査ログを1件足す（確定は commit）"""
        ...

    def audit_logs_before(
        self, *, before_id: int | None, limit: int
    ) -> list[tuple[AuditLog, User | None, Company | None]]:
        """監査ログを番号の大きい順に limit 件。before_id があれば、それより小さい番号だけ。
        した人と、その人の会社も添える（いなければ None）"""
        ...

    def all_companies(self) -> list[Company]:
        """全社（番号の順）。システム管理者の画面だけが使う"""
        ...

    def all_ecus_with_supplier(self) -> list[tuple[Ecu, Company]]:
        """全社の ECU と、その会社（会社の番号・品番・番号の順）。システム管理者の画面だけが使う"""
        ...

    def all_measure_items(self) -> list[MeasureItem]:
        """対策項目（並び順・番号の順）。会社のデータではない"""
        ...

    def users_with_company(self, *, company_id: int | None) -> list[tuple[User, Company]]:
        """利用者と、その会社（会社の番号・利用者の番号の順）。company_id が None なら全社
        （システム管理者だけ。呼ぶ側が役割を確かめてから None を渡す）"""
        ...

    def companies(self, *, company_id: int | None) -> list[Company]:
        """会社（番号の順）。company_id が None なら全社（呼ぶ側が役割を確かめてから渡す）"""
        ...

    def newest_approved_by_ecu(self) -> dict[int, Assessment]:
        """ECU の番号 → 承認済みの版の中でいちばん新しい版（作業中の版は見ない）。
        メーカーのマトリクスだけが使う"""
        ...

    def entry_statuses(self, assessment_ids: list[int]) -> dict[tuple[int, int], str]:
        """(版の番号, 対策項目の番号) → 状態。根拠・対応予定日は読まない"""
        ...

    def ecus_with_supplier_by_name(self) -> list[tuple[Ecu, Company]]:
        """全社の ECU と、その会社（会社の名前・品番・番号の順）。メーカーのマトリクスだけが使う"""
        ...

    def open_version(self, ecu_id: int, *, lock: bool = False) -> Assessment | None:
        """作業中の版（下書き・承認待ち・差し戻し）。ECU ごとに1つまで。
        lock：PostgreSQL では行をロックする（同時の操作を1つずつにする）"""
        ...

    def latest_approved(self, ecu_id: int, *, lock: bool = False) -> Assessment | None:
        """承認済みの版の中でいちばん新しい版。lock：PostgreSQL では行をロックする"""
        ...

    def db_now(self) -> datetime:
        """DB の時計（PostgreSQL ではトランザクションの開始の時刻）。
        コメント・監査ログの日時と同じ時計にする"""
        ...

    def approved_version_numbers(self, ecu_id: int) -> list[int]:
        """承認済みの版の番号（小さい順）"""
        ...

    def approved_version(self, ecu_id: int, version: int) -> Assessment | None:
        """承認済みの版 version（承認済みでない・ない版は None）"""
        ...

    def lock_ecu(self, ecu_id: int) -> None:
        """ECU の行をロックする（同じ ECU への同時の操作を1つずつにする）"""
        ...

    def ecus_of_company(self, company_id: int) -> list[Ecu]:
        """その会社の ECU（品番の順）。会社の番号は必ず渡す（他社のデータを返さない）"""
        ...

    def newest_version_by_ecu(self, ecu_ids: list[int]) -> dict[int, Assessment]:
        """ECU の番号 → 番号のいちばん大きい版（状態を問わない）"""
        ...

    def newest_approved_review_status(self, ecu_ids: list[int]) -> dict[int, str | None]:
        """ECU の番号 → いちばん新しい承認済みの版の、メーカーの確認状況"""
        ...

    def measure_item_ids(self) -> set[int]:
        """対策項目の番号"""
        ...

    def items_with_entries(
        self, assessment_id: int | None
    ) -> list[tuple[MeasureItem, AssessmentEntry | None]]:
        """対策項目（並び順・番号の順）と、その版の入力（なければ None）。
        assessment_id が None なら、入力はすべて None"""
        ...

    def entries(self, assessment_id: int) -> list[AssessmentEntry]:
        """その版の入力"""
        ...

    def put_entries(self, assessment_id: int, entries: list[EntryValues]) -> None:
        """その版の入力を書く（(対策項目の番号, 状態, 根拠, 対応予定日) の並び。
        あれば書き換え、なければ足す。送らなかった項目は前の値のまま）。確定は commit"""
        ...

    def is_editor(self, assessment_id: int, user_id: int) -> bool:
        """その版を保存・申請した人か"""
        ...

    def add_editor(self, assessment_id: int, user_id: int) -> None:
        """保存・申請した人を残す（すでにいれば何もしない）"""
        ...

    def max_version(self, ecu_id: int) -> int | None:
        """その ECU の版の番号の最大（版がなければ None）"""
        ...

    def create_version(self, ecu_id: int, version: int) -> Assessment:
        """新しい版（下書き）を作り、番号を決める（確定は commit）"""
        ...

    def comments_of_version(
        self, assessment_id: int, reader_id: int
    ) -> list[tuple[Comment, str, int | None]]:
        """その版のコメント（番号の順）と、書いた人の会社の名前と、reader_id の既読の印
        （既読なら reader_id、未読なら None）"""
        ...

    def measure_item_exists(self, item_id: int) -> bool: ...

    def question_in_version(self, assessment_id: int, comment_id: int) -> Comment | None:
        """その版の質問 comment_id（ない・回答・ほかの版なら None）"""
        ...

    def question_of_ecu_exists(self, ecu_id: int, comment_id: int) -> bool:
        """その ECU のどれかの版の質問に comment_id があるか（同じ ECU の中だけを調べる）"""
        ...

    def company(self, company_id: int) -> Company:
        """会社（なければ例外）"""
        ...

    def add_comment(
        self,
        *,
        assessment_id: int,
        item_id: int | None,
        parent_id: int | None,
        author_id: int,
        kind: str,
        body: str,
        created_at: datetime | None = None,
    ) -> Comment:
        """コメントを足し、番号を決める（確定は commit。制約の違反はここで例外になる）"""
        ...

    def mark_read(self, *, user_id: int, assessment_id: int, up_to_id: int) -> None:
        """その版の、up_to_id 以下で自分以外が書いたコメントを既読にする
        （すでに既読なら何もしない）"""
        ...

    def unread_counts(self, user_id: int, ecu_ids: Collection[int]) -> dict[int, int]:
        """ECU の番号ごとの未読の件数（0件の ECU は入らない）。会社の絞り込みはしない
        （呼ぶ側が、見せてよい ECU の番号だけを渡す）"""
        ...

    def user_by_id(self, user_id: int) -> User | None: ...

    def reload_user(self, user: User, *, lock: bool) -> None:
        """利用者を読み直す。
        lock：PostgreSQL では共有ロック（確定まで無効化・役割変更を待たせる）"""
        ...

    def lock_user_for_update(self, user: User) -> None:
        """利用者を読み直して行をロックする（同じ人のパスワードの同時の変更を1つずつにする）"""
        ...

    def find_company(self, company_id: int) -> Company | None: ...

    def lock_companies(self, company_ids: set[int]) -> list[Company]:
        """会社の行を番号の順にロックして返す（ない番号は入らない）。
        会社を参照するだけの書き込み（ECU の登録など）は待たせない"""
        ...

    def add_user(self, *, company_id: int, email: str, password_hash: str, role: str) -> User:
        """有効な利用者を足し、番号を決める。メールアドレスの重複はここで例外になる"""
        ...

    def add_company(self, *, name: str, type: str) -> Company:
        """会社を足し、番号を決める。名前の重複はここで例外になる"""
        ...

    def add_ecu(self, *, supplier_id: int, name: str, part_no: str, vehicle_model: str) -> Ecu:
        """ECU を足し、番号を決める。品番の重複はここで例外になる"""
        ...

    def add_measure_item(
        self, *, code: str, title: str, description: str, sort_order: int
    ) -> MeasureItem:
        """対策項目を足し、番号を決める。番号の重複はここで例外になる"""
        ...

    def user_in_scope(self, user_id: int, *, company_id: int | None) -> User | None:
        """利用者 user_id。company_id があれば、その会社の利用者だけ（他社なら None）。
        None なら全社（呼ぶ側がシステム管理者だと確かめてから渡す）"""
        ...

    def ecu_in_scope(self, ecu_id: int, *, company_id: int | None) -> Ecu | None:
        """ECU ecu_id。company_id があれば、その会社の ECU だけ（他社なら None）。
        None なら全社（呼ぶ側がメーカーの役割だと確かめてから渡す）"""
        ...

    def commit(self) -> None:
        """確定する。決まりに反していれば Conflict（何も残さない。呼ぶ側が rollback する）"""
        ...

    def rollback(self) -> None: ...


class SqlRepository:
    """PostgreSQL 用（SQLAlchemy の接続の上に乗せる）"""

    def __init__(self, session: Session) -> None:
        self.session = session

    def user_by_email(self, email: str) -> User | None:
        # users の一意の索引も lower(email)
        return self.session.scalars(
            select(User).where(func.lower(User.email) == func.lower(email))
        ).one_or_none()

    def count_login_attempt(self, user_id: int, *, now: datetime) -> int | None:
        row = LoginAttempt.__table__.c
        # 1つの文で「読む・数える・止める」をする。同時に来た要求は、行のロックで1つずつになる。
        # 止める期限が過ぎていれば、1回目から数え直す。止めている間は WHERE に合わず、何も変えない
        failures = case((row.locked_until.is_not(None), 1), else_=row.failures + 1)
        locked_until = case(
            (and_(row.locked_until.is_(None), row.failures + 1 >= MAX_FAILURES), now + LOCK_TIME),
            else_=null(),
        )
        return self.session.scalar(
            insert(LoginAttempt)
            .values(user_id=user_id, failures=1, locked_until=None)
            .on_conflict_do_update(
                index_elements=[row.user_id],
                set_={"failures": failures, "locked_until": locked_until},
                where=or_(row.locked_until.is_(None), row.locked_until <= now),
            )
            .returning(row.failures)
        )

    def clear_login_attempts(self, user_id: int, *, attempt: int) -> None:
        # 止めが付くのは数が MAX_FAILURES のときだけなので、数が同じなら、ほかの要求の止めは消さない
        self.session.execute(
            update(LoginAttempt)
            .where(LoginAttempt.user_id == user_id, LoginAttempt.failures == attempt)
            .values(failures=0, locked_until=None)
        )

    def unlock_login(self, user_id: int) -> None:
        # 行は消さない（API 用の DB ユーザーは、この表の行を消せない。app/db_roles.py）
        self.session.execute(
            update(LoginAttempt)
            .where(LoginAttempt.user_id == user_id)
            .values(failures=0, locked_until=None)
        )

    def login_locks(self, user_ids: list[int], *, now: datetime) -> set[int]:
        return set(
            self.session.scalars(
                select(LoginAttempt.user_id).where(
                    LoginAttempt.user_id.in_(user_ids), LoginAttempt.locked_until > now
                )
            )
        )

    def add_audit_log(
        self, *, user_id: int | None, action: str, target: str, ip: str | None
    ) -> None:
        self.session.add(AuditLog(user_id=user_id, action=action, target=target, ip=ip))

    def audit_logs_before(
        self, *, before_id: int | None, limit: int
    ) -> list[tuple[AuditLog, User | None, Company | None]]:
        # した人が空の記録（誤ったメールアドレスでのログインなど）も落とさないように、外部結合にする
        query = (
            select(AuditLog, User, Company)
            .outerjoin(User, User.id == AuditLog.user_id)
            .outerjoin(Company, Company.id == User.company_id)
            .order_by(AuditLog.id.desc())
            .limit(limit)
        )
        if before_id is not None:
            query = query.where(AuditLog.id < before_id)
        return [(log, user, company) for log, user, company in self.session.execute(query).all()]

    # ---- 会社・利用者・マスタの一覧 ----

    def all_companies(self) -> list[Company]:
        return list(self.session.scalars(select(Company).order_by(Company.id)))

    def all_ecus_with_supplier(self) -> list[tuple[Ecu, Company]]:
        rows = self.session.execute(
            select(Ecu, Company)
            .join(Company, Company.id == Ecu.supplier_id)
            .order_by(Company.id, Ecu.part_no, Ecu.id)
        )
        return [(ecu, company) for ecu, company in rows]

    def all_measure_items(self) -> list[MeasureItem]:
        return list(
            self.session.scalars(
                select(MeasureItem).order_by(MeasureItem.sort_order, MeasureItem.id)
            )
        )

    def users_with_company(self, *, company_id: int | None) -> list[tuple[User, Company]]:
        query = select(User, Company).join(Company, Company.id == User.company_id)
        if company_id is not None:
            query = query.where(User.company_id == company_id)
        rows = self.session.execute(query.order_by(User.company_id, User.id))
        return [(user, company) for user, company in rows]

    def companies(self, *, company_id: int | None) -> list[Company]:
        query = select(Company).order_by(Company.id)
        if company_id is not None:
            query = query.where(Company.id == company_id)
        return list(self.session.scalars(query))

    @staticmethod
    def _newest(*conditions: ColumnElement[bool]) -> Subquery:
        """条件に合う版のうち、ECU ごとに番号のいちばん大きいもの（ECU の番号と版の番号）"""
        return (
            select(Assessment.ecu_id, func.max(Assessment.version).label("version"))
            .where(*conditions)
            .group_by(Assessment.ecu_id)
            .subquery()
        )

    @staticmethod
    def _is_newest(newest: Subquery) -> ColumnElement[bool]:
        """_newest の結果と、版の行をつなぐ条件"""
        return and_(Assessment.ecu_id == newest.c.ecu_id, Assessment.version == newest.c.version)

    def newest_approved_by_ecu(self) -> dict[int, Assessment]:
        newest = self._newest(Assessment.status == "approved")
        rows = self.session.scalars(select(Assessment).join(newest, self._is_newest(newest)))
        return {a.ecu_id: a for a in rows}

    def entry_statuses(self, assessment_ids: list[int]) -> dict[tuple[int, int], str]:
        rows = self.session.execute(
            select(
                AssessmentEntry.assessment_id, AssessmentEntry.item_id, AssessmentEntry.status
            ).where(AssessmentEntry.assessment_id.in_(assessment_ids))
        )
        return {(assessment_id, item_id): status for assessment_id, item_id, status in rows}

    def ecus_with_supplier_by_name(self) -> list[tuple[Ecu, Company]]:
        rows = self.session.execute(
            select(Ecu, Company)
            .join(Company, Company.id == Ecu.supplier_id)
            .order_by(Company.name, Ecu.part_no, Ecu.id)
        )
        return [(ecu, company) for ecu, company in rows]

    # ---- 版と入力 ----

    # lock=True は行のロック（SELECT … FOR UPDATE）。同時の保存・承認を1つずつにする
    def open_version(self, ecu_id: int, *, lock: bool = False) -> Assessment | None:
        query = select(Assessment).where(
            Assessment.ecu_id == ecu_id, Assessment.status.in_(OPEN_STATUSES)
        )
        if lock:
            query = query.with_for_update()
        return self.session.scalars(query).one_or_none()

    def latest_approved(self, ecu_id: int, *, lock: bool = False) -> Assessment | None:
        query = (
            select(Assessment)
            .where(Assessment.ecu_id == ecu_id, Assessment.status == "approved")
            .order_by(Assessment.version.desc())
            .limit(1)
        )
        if lock:
            query = query.with_for_update()
        return self.session.scalars(query).one_or_none()

    def db_now(self) -> datetime:
        """DB の時計（取引の開始の時刻）。アプリの時計を使うと、DB が付ける日時と前後しうる"""
        return self.session.scalar(select(func.now()))

    def approved_version_numbers(self, ecu_id: int) -> list[int]:
        return list(
            self.session.scalars(
                select(Assessment.version)
                .where(Assessment.ecu_id == ecu_id, Assessment.status == "approved")
                .order_by(Assessment.version)
            )
        )

    def approved_version(self, ecu_id: int, version: int) -> Assessment | None:
        return self.session.scalars(
            select(Assessment).where(
                Assessment.ecu_id == ecu_id,
                Assessment.version == version,
                Assessment.status == "approved",
            )
        ).one_or_none()

    def lock_ecu(self, ecu_id: int) -> None:
        self.session.execute(select(Ecu.id).where(Ecu.id == ecu_id).with_for_update())

    def ecus_of_company(self, company_id: int) -> list[Ecu]:
        return list(
            self.session.scalars(
                select(Ecu).where(Ecu.supplier_id == company_id).order_by(Ecu.part_no)
            )
        )

    def newest_version_by_ecu(self, ecu_ids: list[int]) -> dict[int, Assessment]:
        # ECU ごとに、番号のいちばん大きい版だけを読む（版が増えても読む行は ECU の数だけ）
        newest = self._newest(Assessment.ecu_id.in_(ecu_ids))
        rows = self.session.scalars(select(Assessment).join(newest, self._is_newest(newest)))
        return {a.ecu_id: a for a in rows}

    def newest_approved_review_status(self, ecu_ids: list[int]) -> dict[int, str | None]:
        newest = self._newest(Assessment.ecu_id.in_(ecu_ids), Assessment.status == "approved")
        rows = self.session.execute(
            select(Assessment.ecu_id, Assessment.review_status).join(
                newest, self._is_newest(newest)
            )
        )
        return dict(rows.all())

    def measure_item_ids(self) -> set[int]:
        return set(self.session.scalars(select(MeasureItem.id)))

    def items_with_entries(
        self, assessment_id: int | None
    ) -> list[tuple[MeasureItem, AssessmentEntry | None]]:
        # まだ入力のない項目も返すように、外部結合にする
        # 並びの番号が同じ項目は番号の順（登録で同じ値ができる。ほかの API と同じ順にする）
        if assessment_id is None:
            return [(m, None) for m in self.all_measure_items()]
        rows = self.session.execute(
            select(MeasureItem, AssessmentEntry)
            .outerjoin(
                AssessmentEntry,
                and_(
                    AssessmentEntry.item_id == MeasureItem.id,
                    AssessmentEntry.assessment_id == assessment_id,
                ),
            )
            .order_by(MeasureItem.sort_order, MeasureItem.id)
        )
        return [(m, e) for m, e in rows]

    def entries(self, assessment_id: int) -> list[AssessmentEntry]:
        return list(
            self.session.scalars(
                select(AssessmentEntry).where(AssessmentEntry.assessment_id == assessment_id)
            )
        )

    def put_entries(self, assessment_id: int, entries: list[EntryValues]) -> None:
        existing = {e.item_id: e for e in self.entries(assessment_id)}
        for item_id, status, evidence, planned_date in entries:
            row = existing.get(item_id)
            if row is None:
                row = AssessmentEntry(assessment_id=assessment_id, item_id=item_id)
                self.session.add(row)
            row.status = status
            row.evidence = evidence
            row.planned_date = planned_date
        # 続けて同じ版の入力を読む呼び出し（新しい版に写したあとの保存）に見えるように送る
        self._flush()

    def is_editor(self, assessment_id: int, user_id: int) -> bool:
        return self.session.get(AssessmentEditor, (assessment_id, user_id)) is not None

    def add_editor(self, assessment_id: int, user_id: int) -> None:
        # ECU の行をロックしているので、同じ人の二重の追加は起きない
        if not self.is_editor(assessment_id, user_id):
            self.session.add(AssessmentEditor(assessment_id=assessment_id, user_id=user_id))

    def max_version(self, ecu_id: int) -> int | None:
        return self.session.scalar(
            select(func.max(Assessment.version)).where(Assessment.ecu_id == ecu_id)
        )

    def create_version(self, ecu_id: int, version: int) -> Assessment:
        draft = Assessment(ecu_id=ecu_id, version=version, status="draft")
        self.session.add(draft)
        self._flush()
        return draft

    # ---- コメントと既読 ----

    def comments_of_version(
        self, assessment_id: int, reader_id: int
    ) -> list[tuple[Comment, str, int | None]]:
        # 番号の順（ECU の行のロックで1件ずつ作るので、書いた順と同じ）。質問は回答より必ず先に来る
        rows = self.session.execute(
            select(Comment, Company.name, CommentRead.user_id)
            .join(User, User.id == Comment.author_id)
            .join(Company, Company.id == User.company_id)
            .outerjoin(
                CommentRead,
                and_(CommentRead.comment_id == Comment.id, CommentRead.user_id == reader_id),
            )
            .where(Comment.assessment_id == assessment_id)
            .order_by(Comment.id)
        )
        return [(comment, name, read_by) for comment, name, read_by in rows]

    def measure_item_exists(self, item_id: int) -> bool:
        return self.session.get(MeasureItem, item_id) is not None

    def question_in_version(self, assessment_id: int, comment_id: int) -> Comment | None:
        """回答の親にできる質問か。同じ版の中だけを探す
        （他社・ほかの ECU の番号は、存在しない番号と同じ扱い）"""
        return self.session.scalars(
            select(Comment).where(
                Comment.id == comment_id,
                Comment.assessment_id == assessment_id,
                Comment.kind == "question",
            )
        ).one_or_none()

    def question_of_ecu_exists(self, ecu_id: int, comment_id: int) -> bool:
        """同じ ECU の前の版の質問か（「版が変わった」と伝えるため。ほかの ECU は探さない）"""
        found = self.session.scalar(
            select(Comment.id)
            .join(Assessment, Assessment.id == Comment.assessment_id)
            .where(
                Comment.id == comment_id,
                Comment.kind == "question",
                Assessment.ecu_id == ecu_id,
            )
        )
        return found is not None

    def company(self, company_id: int) -> Company:
        return self.session.get_one(Company, company_id)

    def add_comment(
        self,
        *,
        assessment_id: int,
        item_id: int | None,
        parent_id: int | None,
        author_id: int,
        kind: str,
        body: str,
        created_at: datetime | None = None,
    ) -> Comment:
        comment = Comment(
            assessment_id=assessment_id,
            item_id=item_id,
            parent_id=parent_id,
            author_id=author_id,
            kind=kind,
            body=body,
        )
        # 渡さなければ DB の既定（now()）
        if created_at is not None:
            comment.created_at = created_at
        self.session.add(comment)
        self._flush()
        return comment

    def mark_read(self, *, user_id: int, assessment_id: int, up_to_id: int) -> None:
        # DB の中で1文で書く（件数に比例して大きな文にしない）。番号の順に書き、同じ人の2つの画面が
        # 同時に呼んでも、行のロックの取り合いにしない
        seen = (
            select(literal(user_id), Comment.id)
            .where(
                Comment.assessment_id == assessment_id,
                Comment.id <= up_to_id,
                Comment.author_id != user_id,
            )
            .order_by(Comment.id)
        )
        self.session.execute(
            insert(CommentRead)
            .from_select(["user_id", "comment_id"], seen)
            .on_conflict_do_nothing()
        )

    def unread_counts(self, user_id: int, ecu_ids: Collection[int]) -> dict[int, int]:
        # 最新の承認済みの版の、自分以外が書いたコメントのうち、既読の行がないものを数える
        newest = self._newest(Assessment.status == "approved", Assessment.ecu_id.in_(ecu_ids))
        rows = self.session.execute(
            select(Assessment.ecu_id, func.count(Comment.id))
            .join(newest, self._is_newest(newest))
            .join(Comment, Comment.assessment_id == Assessment.id)
            .outerjoin(
                CommentRead,
                and_(CommentRead.comment_id == Comment.id, CommentRead.user_id == user_id),
            )
            .where(Comment.author_id != user_id, CommentRead.comment_id.is_(None))
            .group_by(Assessment.ecu_id)
        )
        return dict(rows.all())

    # ---- 利用者・会社のロックと登録 ----

    def user_by_id(self, user_id: int) -> User | None:
        return self.session.get(User, user_id)

    def reload_user(self, user: User, *, lock: bool) -> None:
        # 共有のロック（FOR SHARE）：同じ人の操作どうしは待たせず、管理者の変更だけを待たせる
        self.session.refresh(user, with_for_update={"read": True} if lock else None)

    def lock_user_for_update(self, user: User) -> None:
        # FOR NO KEY UPDATE：利用者を参照するだけの書き込み（コメントなど）は待たせない
        self.session.refresh(user, with_for_update={"key_share": True})

    def find_company(self, company_id: int) -> Company | None:
        return self.session.get(Company, company_id)

    def lock_companies(self, company_ids: set[int]) -> list[Company]:
        # FOR NO KEY UPDATE：会社を参照するだけの書き込みは待たせない
        return list(
            self.session.scalars(
                select(Company)
                .where(Company.id.in_(company_ids))
                .order_by(Company.id)
                .with_for_update(key_share=True)
            )
        )

    def _added[T](self, row: T) -> T:
        self.session.add(row)
        self._flush()
        return row

    def add_user(self, *, company_id: int, email: str, password_hash: str, role: str) -> User:
        return self._added(
            User(
                company_id=company_id,
                email=email,
                password_hash=password_hash,
                role=role,
                is_active=True,
            )
        )

    def add_company(self, *, name: str, type: str) -> Company:
        return self._added(Company(name=name, type=type))

    def add_ecu(self, *, supplier_id: int, name: str, part_no: str, vehicle_model: str) -> Ecu:
        return self._added(
            Ecu(supplier_id=supplier_id, name=name, part_no=part_no, vehicle_model=vehicle_model)
        )

    def add_measure_item(
        self, *, code: str, title: str, description: str, sort_order: int
    ) -> MeasureItem:
        return self._added(
            MeasureItem(code=code, title=title, description=description, sort_order=sort_order)
        )

    # ---- 管理の対象を、会社の範囲で絞って読む（範囲の外は None。API が 404 にする） ----

    def user_in_scope(self, user_id: int, *, company_id: int | None) -> User | None:
        query = select(User).where(User.id == user_id)
        if company_id is not None:
            query = query.where(User.company_id == company_id)
        return self.session.scalars(query).one_or_none()

    def ecu_in_scope(self, ecu_id: int, *, company_id: int | None) -> Ecu | None:
        query = select(Ecu).where(Ecu.id == ecu_id)
        if company_id is not None:
            query = query.where(Ecu.supplier_id == company_id)
        return self.session.scalars(query).one_or_none()

    def _flush(self) -> None:
        with _conflict_on_integrity_error():
            self.session.flush()

    def commit(self) -> None:
        with _conflict_on_integrity_error():
            self.session.commit()

    def rollback(self) -> None:
        self.session.rollback()

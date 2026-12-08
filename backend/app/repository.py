"""読み書きの層（SC3-22 の L1）。API はこの関数だけを呼び、DB の種類を知らない。

車載でいえば、アプリから直にレジスタを触っていた所を、ドライバの層に切り出す形。
今は PostgreSQL 用だけで、動きは変えない（docs/test-plans/SC3-22.md の「進める順番」1）。
DynamoDB 用は、あとで同じ関数を足す。会社ごとの絞り込み（守りの決まり1）は、
絞り込みの引数を必ず取る関数にして、呼ぶ側が書き忘れないようにする。
"""

from typing import Protocol

from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session

from app.models import (
    OPEN_STATUSES,
    Assessment,
    AssessmentEntry,
    AuditLog,
    Company,
    Ecu,
    MeasureItem,
    User,
)


class Repository(Protocol):
    def user_by_email(self, email: str) -> User | None:
        """メールアドレスで利用者を探す。大文字・小文字を区別しない"""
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
        """ECU の番号 → 承認済みの版の中でいちばん新しい版（作業中の版は見ない。守りの決まり4）。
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

    def latest_approved(self, ecu_id: int) -> Assessment | None:
        """承認済みの版の中でいちばん新しい版"""
        ...

    def approved_version_numbers(self, ecu_id: int) -> list[int]:
        """承認済みの版の番号（小さい順）"""
        ...

    def approved_version(self, ecu_id: int, version: int) -> Assessment | None:
        """承認済みの版 version（承認済みでない・ない版は None）"""
        ...

    def commit(self) -> None: ...


class SqlRepository:
    """PostgreSQL 用（SQLAlchemy の接続の上に乗せる）"""

    def __init__(self, session: Session) -> None:
        self.session = session

    def user_by_email(self, email: str) -> User | None:
        # users の一意の索引も lower(email)
        return self.session.scalars(
            select(User).where(func.lower(User.email) == func.lower(email))
        ).one_or_none()

    def add_audit_log(
        self, *, user_id: int | None, action: str, target: str, ip: str | None
    ) -> None:
        self.session.add(AuditLog(user_id=user_id, action=action, target=target, ip=ip))

    def audit_logs_before(
        self, *, before_id: int | None, limit: int
    ) -> list[tuple[AuditLog, User | None, Company | None]]:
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
        rows = self.session.execute(query.order_by(User.company_id, User.id)).tuples()
        return [(user, company) for user, company in rows]

    def companies(self, *, company_id: int | None) -> list[Company]:
        query = select(Company).order_by(Company.id)
        if company_id is not None:
            query = query.where(Company.id == company_id)
        return list(self.session.scalars(query))

    def newest_approved_by_ecu(self) -> dict[int, Assessment]:
        newest = (
            select(Assessment.ecu_id, func.max(Assessment.version).label("version"))
            .where(Assessment.status == "approved")
            .group_by(Assessment.ecu_id)
            .subquery()
        )
        rows = self.session.scalars(
            select(Assessment).join(
                newest,
                and_(Assessment.ecu_id == newest.c.ecu_id, Assessment.version == newest.c.version),
            )
        )
        return {a.ecu_id: a for a in rows}

    def entry_statuses(self, assessment_ids: list[int]) -> dict[tuple[int, int], str]:
        rows = self.session.execute(
            select(
                AssessmentEntry.assessment_id, AssessmentEntry.item_id, AssessmentEntry.status
            ).where(AssessmentEntry.assessment_id.in_(assessment_ids))
        ).tuples()
        return {(assessment_id, item_id): status for assessment_id, item_id, status in rows}

    def ecus_with_supplier_by_name(self) -> list[tuple[Ecu, Company]]:
        rows = self.session.execute(
            select(Ecu, Company)
            .join(Company, Company.id == Ecu.supplier_id)
            .order_by(Company.name, Ecu.part_no, Ecu.id)
        ).tuples()
        return [(ecu, company) for ecu, company in rows]

    def open_version(self, ecu_id: int, *, lock: bool = False) -> Assessment | None:
        query = select(Assessment).where(
            Assessment.ecu_id == ecu_id, Assessment.status.in_(OPEN_STATUSES)
        )
        if lock:
            query = query.with_for_update()
        return self.session.scalars(query).one_or_none()

    def latest_approved(self, ecu_id: int) -> Assessment | None:
        return self.session.scalars(
            select(Assessment)
            .where(Assessment.ecu_id == ecu_id, Assessment.status == "approved")
            .order_by(Assessment.version.desc())
            .limit(1)
        ).one_or_none()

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

    def commit(self) -> None:
        self.session.commit()

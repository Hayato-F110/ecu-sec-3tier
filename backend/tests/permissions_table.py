"""全部の API の権限の表（docs/test-plans/SC3-13.md）。API の一覧はここだけに置く。

新しい API を足したら、ここに行を足す。足さないと tests/test_permissions.py の #2 が落ちる。
URL に番号を持つ API は、`foreign` に「他社のデータを読もうとする組み合わせ」を必ず書く
（CLAUDE.md 守りの決まり7：新しい API には、他社のユーザーで呼んで 404 になるテストを入れる）。
例外は `foreign_status=403` だけ：メーカー用（kind=OEM）で、サプライヤを ECU を探す前に断る API
（確認。2026-11-28 にオーナーが決めた。docs/test-plans/SC3-15.md）。サプライヤも呼ぶ API
（コメントなど）は kind を OEM にせず、他社には 404 にする。
test_foreign_status_is_403_only_for_oem_routes が、403 を OEM の行だけに限る。

各行の関数は、テストの DB（ダミーデータ入り）を受け取って、URL の番号や本文を返す。
"""

from collections.abc import Callable
from dataclasses import dataclass, field
from functools import cache

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import Company, Ecu, MeasureItem, User
from app.security import hash_password

SUPPLIER = "supplier"
OEM = "oem"
BOTH = "both"
ADMIN = "admin"  # サプライヤ管理者（自社）とシステム管理者（全社）だけ
SYSADMIN = "sysadmin"  # システム管理者だけ（マスタ管理・監査ログ）
SUPPLIER_ROLES = ("editor", "approver", "supplier_admin")
OEM_ROLES = ("sys_admin", "reviewer")

A_USERS = ("a-editor@example.com", "a-approver@example.com", "a-supplier_admin@example.com")
B_USERS = ("b-editor@example.com", "b-approver@example.com", "b-supplier_admin@example.com")
OEM_USERS = ("oem-sys_admin@example.com", "oem-reviewer@example.com")

# A 社の ECU の形（seed.py）。版なしの ECU は、ダミーデータにないのでテストの中で作る
A_SHAPES = ("DMY-A001", "DMY-A002", "DMY-A003", "DMY-A004")
NO_VERSION_PART_NO = "TEST-A-NOVERSION"
OEM_OWNED_PART_NO = "TEST-OEM-OWNED"

Params = dict[str, int]


def ecu_by_part_no(s: Session, part_no: str) -> Ecu:
    return s.scalars(select(Ecu).where(Ecu.part_no == part_no)).one()


def company_named_like(s: Session, kind: str, letter: str | None = None) -> Company:
    query = select(Company).where(Company.type == kind).order_by(Company.id)
    companies = list(s.scalars(query))
    if letter is None:
        return companies[0]
    found = next((c for c in companies if c.name.endswith(f"{letter.upper()} 社")), None)
    assert found is not None, f"{letter.upper()} 社がない（ダミーデータの会社名の形が変わった？）"
    return found


def make_ecu(s: Session, company: Company, part_no: str) -> Ecu:
    """テストの中で ECU を作る（同じ品番があればそれを返す。持ち主の会社が違えば落とす）。"""
    found = s.scalars(select(Ecu).where(Ecu.part_no == part_no)).one_or_none()
    if found is not None:
        assert found.supplier_id == company.id, f"{part_no} の持ち主が {company.name} ではない"
        return found
    ecu = Ecu(supplier_id=company.id, name=f"テスト {part_no}", part_no=part_no, vehicle_model="X")
    s.add(ecu)
    s.commit()
    return ecu


def missing_ecu_id(s: Session) -> int:
    """存在しない ECU の番号（最大の番号＋1000）。存在しないことを確かめてから返す。"""
    candidate = (s.scalar(select(func.max(Ecu.id))) or 0) + 1000
    assert s.get(Ecu, candidate) is None
    return candidate


def a_ecu_targets(s: Session) -> list[Params]:
    """A 社の ECU の全部の形（版なしを含む）。"""
    a = company_named_like(s, SUPPLIER, "a")
    ecus = [ecu_by_part_no(s, p) for p in A_SHAPES]
    ecus.append(make_ecu(s, a, NO_VERSION_PART_NO))
    return [{"ecu_id": e.id} for e in ecus]


def ecu_foreign(s: Session) -> list[tuple[str, Params]]:
    """B 社の全部の役割 × A 社の ECU の全部の形。"""
    return [(email, target) for email in B_USERS for target in a_ecu_targets(s)]


def ecu_own(s: Session) -> Params:
    # 下書きだけの ECU（承認待ちの版があると保存が 409 になるため）
    return {"ecu_id": ecu_by_part_no(s, "DMY-A004").id}


def ecu_missing(s: Session) -> Params:
    return {"ecu_id": missing_ecu_id(s)}


def ecu_probes(s: Session) -> list[Params]:
    """会社の種類の食い違う利用者で試す番号：A 社の ECU・存在しない番号・持ち主がメーカーの ECU。"""
    oem = company_named_like(s, OEM)
    return [ecu_own(s), ecu_missing(s), {"ecu_id": make_ecu(s, oem, OEM_OWNED_PART_NO).id}]


def ecu_pending(s: Session) -> Params:
    # 入力者が申請した承認待ちの ECU（承認者の承認・差し戻しが 200 になる形）
    return {"ecu_id": ecu_by_part_no(s, "DMY-A002").id}


def with_version(make: Callable[[Session], Params]) -> Callable[[Session], Params]:
    """版の番号を持つ URL 用（SC3-17 B）。v1 は DMY-A001 の承認済みの版"""
    return lambda s: make(s) | {"version": 1}


def ecu_foreign_v1(s: Session) -> list[tuple[str, Params]]:
    return [(email, params | {"version": 1}) for email, params in ecu_foreign(s)]


def ecu_probes_v1(s: Session) -> list[Params]:
    return [params | {"version": 1} for params in ecu_probes(s)]


def approve_body(s: Session) -> dict:
    return {"revision": open_revision(s, ecu_pending(s))}


def reject_body(s: Session) -> dict:
    return approve_body(s) | {"reason": "権限のテスト"}


def ecu_unreviewed(s: Session) -> Params:
    # 承認済み（未確認）だけの ECU（確認者の修正依頼が 200 になる形）
    return {"ecu_id": ecu_by_part_no(s, "DMY-A001").id}


def change_request_body(_s: Session) -> dict:
    # DMY-A001 の承認済みの版は v1 だけ
    return {"result": "change_requested", "reason": "権限のテスト", "version": 1}


def question_body(_s: Session) -> dict:
    return {"kind": "question", "body": "権限のテスト", "version": 1}


def read_body(_s: Session) -> dict:
    return {"up_to_id": 1}


def draft_body(s: Session) -> dict:
    first_item = s.scalars(select(MeasureItem.id).order_by(MeasureItem.sort_order)).first()
    entries = [{"item_id": first_item, "status": "done", "evidence": "権限のテスト"}]
    return {"entries": entries, "revision": open_revision(s, ecu_own(s))}


def open_revision(s: Session, params: Params) -> str:
    """作業中の版の、今の中身の印"""
    from app.api.ecus import revision_of
    from app.repository import SqlRepository

    repo, ecu_id = SqlRepository(s), params["ecu_id"]
    version = repo.open_version(ecu_id)
    assert version is not None
    return revision_of(ecu_id, version, repo.entries(version.id))


def no_params(_s: Session) -> Params:
    return {}


# ---- 利用者の番号（SC3-16） ----

A_ADMIN = "a-supplier_admin@example.com"
B_ADMIN = "b-supplier_admin@example.com"
OEM_ADMIN = "oem-sys_admin@example.com"
# 権限のテストで使う、今のパスワードと新しいパスワード（テスト用の架空の値）
CURRENT_PASSWORD = "permission table current"
NEW_PASSWORD = "permission table new one"


@cache
def current_hash() -> str:
    return hash_password(CURRENT_PASSWORD)  # bcrypt は遅いので1回だけ計算する


def user_by_email(s: Session, email: str) -> User:
    return s.scalars(select(User).where(User.email == email)).one()


def make_inactive_user(s: Session) -> User:
    email = "a-inactive@example.com"
    found = s.scalars(select(User).where(User.email == email)).one_or_none()
    if found is None:
        a = company_named_like(s, SUPPLIER, "a")
        found = User(
            company_id=a.id, email=email, password_hash="!", role="approver", is_active=False
        )
        s.add(found)
        s.commit()
    return found


def user_own(s: Session) -> Params:
    return {"user_id": user_by_email(s, A_USERS[0]).id}


def user_foreign(s: Session) -> list[tuple[str, Params]]:
    """B 社の管理者 × A 社の利用者（3つの役割・無効）とメーカーの利用者。
    管理者でない人は、利用者を探す前に 403（test_api_users.py で確かめる）"""
    ids = [user_by_email(s, e).id for e in A_USERS + OEM_USERS] + [make_inactive_user(s).id]
    return [(B_ADMIN, {"user_id": i}) for i in ids]


def user_missing(s: Session) -> Params:
    candidate = (s.scalar(select(func.max(User.id))) or 0) + 1000
    assert s.get(User, candidate) is None
    return {"user_id": candidate}


def user_probes(s: Session) -> list[Params]:
    return [user_own(s), user_missing(s), {"user_id": user_by_email(s, OEM_ADMIN).id}]


def new_user_body(s: Session) -> dict:
    # システム管理者は会社の番号が必須なので、呼ぶ人ごとに変える（call が company_id を足す）
    return {"email": "new-user@example.com", "password": NEW_PASSWORD, "role": "editor"}


def company_body(_s: Session) -> dict:
    return {"name": "架空新設電装"}


def ecu_master_body(s: Session) -> dict:
    return {
        "supplier_id": company_named_like(s, SUPPLIER, "a").id,
        "name": "新しい ECU",
        "part_no": "DMY-NEW1",
        "vehicle_model": "架空セダン",
    }


def item_body(_s: Session) -> dict:
    return {"code": "NEW_ITEM", "title": "新しい対策", "description": "説明", "sort_order": 500}


def patch_body(_s: Session) -> dict:
    return {"is_active": False}


def with_current_passwords(s: Session) -> Params:
    """全員の今のパスワードを CURRENT_PASSWORD にする（snapshot の前に呼ばれる）"""
    for user in s.scalars(select(User)):
        user.password_hash = current_hash()
    s.commit()
    return {}


def password_body(_s: Session) -> dict:
    return {"current_password": CURRENT_PASSWORD, "new_password": NEW_PASSWORD}


@dataclass(frozen=True)
class Route:
    method: str
    path: str  # 登録されたとおりのパス（例 /api/ecus/{ecu_id}/assessment）
    kind: str  # SUPPLIER（サプライヤの会社だけ）・OEM（メーカーの会社だけ）・BOTH（両方）
    # 自社のデータに対する、役割ごとの期待の状態の番号（会社の種類が合う利用者）
    allowed: dict[str, int]
    own: Callable[[Session], Params] = no_params
    # 他社のデータを読もうとする（呼ぶ人, 番号）の組み合わせ。URL に番号を持つ API では必須
    foreign: Callable[[Session], list[tuple[str, Params]]] | None = None
    # 他社のデータと存在しない番号に返す状態の番号。ふつうは 404。メーカー用の API では、
    # サプライヤは ECU を探す前に 403 になるので 403（どちらでも、他社と存在しない番号で同じ応答）
    foreign_status: int = 404
    missing: Callable[[Session], Params] | None = None
    # 会社の種類が食い違う利用者で試す番号
    probes: Callable[[Session], list[Params]] = field(default=lambda s: [{}])
    body: Callable[[Session], dict] | None = None

    @property
    def writes(self) -> bool:
        return self.method != "GET"

    def url(self, params: Params) -> str:
        return self.path.format(**params)


SUPPLIER_READ = dict.fromkeys(SUPPLIER_ROLES, 200) | dict.fromkeys(OEM_ROLES, 403)

# 管理者の行は、サプライヤ管理者を先頭にする（余計な欄のテストが、先頭の役割で呼ぶ）
ADMIN_ONLY = {"supplier_admin": 200, "sys_admin": 200} | dict.fromkeys(
    ("editor", "approver", "reviewer"), 403
)

SYSADMIN_ONLY = {"sys_admin": 200} | dict.fromkeys(
    ("supplier_admin", "editor", "approver", "reviewer"), 403
)

ROUTES: tuple[Route, ...] = (
    Route("GET", "/api/ecus", SUPPLIER, SUPPLIER_READ),
    Route(
        "GET",
        "/api/ecus/{ecu_id}/assessment",
        SUPPLIER,
        SUPPLIER_READ,
        own=ecu_own,
        foreign=ecu_foreign,
        missing=ecu_missing,
        probes=ecu_probes,
    ),
    Route(
        "PUT",
        "/api/ecus/{ecu_id}/draft",
        SUPPLIER,
        {"editor": 200, "approver": 403, "supplier_admin": 403} | dict.fromkeys(OEM_ROLES, 403),
        own=ecu_own,
        foreign=ecu_foreign,
        missing=ecu_missing,
        probes=ecu_probes,
        body=draft_body,
    ),
    Route(
        "POST",
        "/api/ecus/{ecu_id}/submit",
        SUPPLIER,
        {"editor": 200, "approver": 403, "supplier_admin": 403} | dict.fromkeys(OEM_ROLES, 403),
        own=ecu_own,
        foreign=ecu_foreign,
        missing=ecu_missing,
        probes=ecu_probes,
    ),
    Route(
        "POST",
        "/api/ecus/{ecu_id}/approve",
        SUPPLIER,
        {"editor": 403, "approver": 200, "supplier_admin": 403} | dict.fromkeys(OEM_ROLES, 403),
        own=ecu_pending,
        foreign=ecu_foreign,
        missing=ecu_missing,
        probes=ecu_probes,
        body=approve_body,
    ),
    Route(
        "POST",
        "/api/ecus/{ecu_id}/reject",
        SUPPLIER,
        {"editor": 403, "approver": 200, "supplier_admin": 403} | dict.fromkeys(OEM_ROLES, 403),
        own=ecu_pending,
        foreign=ecu_foreign,
        missing=ecu_missing,
        probes=ecu_probes,
        body=reject_body,
    ),
    Route(
        "GET",
        "/api/matrix",
        OEM,
        dict.fromkeys(OEM_ROLES, 200) | dict.fromkeys(SUPPLIER_ROLES, 403),
    ),
    # CSV の出力（SC3-17 C1）。URL に番号がないので、マトリクスと同じくサプライヤは 403
    Route(
        "GET",
        "/api/matrix.csv",
        OEM,
        dict.fromkeys(OEM_ROLES, 200) | dict.fromkeys(SUPPLIER_ROLES, 403),
    ),
    # メーカー用で URL に番号を持つ。サプライヤは ECU を探す前に 403 なので、他社（B 社）から
    # 呼んでも存在しない番号と同じ 403（存在は漏れない。#5 で確かめる）
    Route(
        "POST",
        "/api/matrix/ecus/{ecu_id}/review",
        OEM,
        {"reviewer": 200, "sys_admin": 403} | dict.fromkeys(SUPPLIER_ROLES, 403),
        own=ecu_unreviewed,
        foreign=ecu_foreign,
        foreign_status=403,
        missing=ecu_missing,
        probes=ecu_probes,
        body=change_request_body,
    ),
    # コメント：サプライヤ（自社の ECU だけ）とメーカー（全社）の両方が呼ぶ。他社には 404
    Route(
        "GET",
        "/api/ecus/{ecu_id}/comments",
        BOTH,
        dict.fromkeys(SUPPLIER_ROLES + OEM_ROLES, 200),
        own=ecu_pending,
        foreign=ecu_foreign,
        missing=ecu_missing,
        probes=ecu_probes,
    ),
    # 前の承認済みの版を読む（SC3-17 B）。コメントを読むのと同じ人が読める。他社には 404
    Route(
        "GET",
        "/api/ecus/{ecu_id}/versions/{version}",
        BOTH,
        dict.fromkeys(SUPPLIER_ROLES + OEM_ROLES, 200),
        own=with_version(ecu_unreviewed),
        foreign=ecu_foreign_v1,
        missing=with_version(ecu_missing),
        probes=ecu_probes_v1,
    ),
    # 質問の行。回答（承認者だけ）は tests/test_api_comments.py で確かめる
    Route(
        "POST",
        "/api/ecus/{ecu_id}/comments",
        BOTH,
        {"reviewer": 200, "sys_admin": 403} | dict.fromkeys(SUPPLIER_ROLES, 403),
        own=ecu_unreviewed,
        foreign=ecu_foreign,
        missing=ecu_missing,
        probes=ecu_probes,
        body=question_body,
    ),
    Route(
        "POST",
        "/api/ecus/{ecu_id}/comments/read",
        BOTH,
        dict.fromkeys(SUPPLIER_ROLES + OEM_ROLES, 200),
        own=ecu_pending,
        foreign=ecu_foreign,
        missing=ecu_missing,
        probes=ecu_probes,
        body=read_body,
    ),
    # ユーザー管理（SC3-16）。サプライヤ管理者は自社だけ、システム管理者は全社
    Route("GET", "/api/users", ADMIN, ADMIN_ONLY),
    Route("POST", "/api/users", ADMIN, ADMIN_ONLY, body=new_user_body),
    Route(
        "PATCH",
        "/api/users/{user_id}",
        ADMIN,
        ADMIN_ONLY,
        own=user_own,
        foreign=user_foreign,
        missing=user_missing,
        probes=user_probes,
        body=patch_body,
    ),
    # ログインの止めを解く（SC3-92）。範囲は利用者の変更と同じ。本文はない
    Route(
        "DELETE",
        "/api/users/{user_id}/login-lock",
        ADMIN,
        ADMIN_ONLY,
        own=user_own,
        foreign=user_foreign,
        missing=user_missing,
        probes=user_probes,
    ),
    Route(
        "PUT",
        "/api/me/password",
        BOTH,
        dict.fromkeys(SUPPLIER_ROLES + OEM_ROLES, 200),
        own=with_current_passwords,
        probes=lambda s: [with_current_passwords(s)],
        body=password_body,
    ),
    # マスタ管理（SC3-16 ②）
    Route("GET", "/api/companies", SYSADMIN, SYSADMIN_ONLY),
    Route("POST", "/api/companies", SYSADMIN, SYSADMIN_ONLY, body=company_body),
    Route("GET", "/api/ecus-master", SYSADMIN, SYSADMIN_ONLY),
    Route("POST", "/api/ecus-master", SYSADMIN, SYSADMIN_ONLY, body=ecu_master_body),
    Route("GET", "/api/measure-items", SYSADMIN, SYSADMIN_ONLY),
    Route("POST", "/api/measure-items", SYSADMIN, SYSADMIN_ONLY, body=item_body),
    # 監査ログ（SC3-16 ③）。読むだけ
    Route("GET", "/api/audit-logs", SYSADMIN, SYSADMIN_ONLY),
)

# だれでも呼べる API（権限の表の対象外。test_api_auth.py で確かめる）
PUBLIC = {
    ("POST", "/api/auth/login"),
    # ALB の死活確認の先。会社のデータを返さないので、他社 404 の対象外
    # （SC3-19。tests/test_health.py）
    ("GET", "/api/health"),
}

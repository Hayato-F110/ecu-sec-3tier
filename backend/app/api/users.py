"""ユーザー管理（サプライヤ管理者は自社、システム管理者は全社）と、自分のパスワードの変更（SC3-16）。

守りの決まり（docs/test-plans/SC3-16.md）：
- 会社ごとの絞り込みは app/deps.py の managed_user（他社の利用者も存在しない番号も同じ 404）
- サプライヤ管理者が作る利用者は、いつも自社（本文で会社を選べない）
- 利用者は消さずに無効にする（監査ログ・申請者の記録が残るように）
- 操作は監査ログに残す。メールアドレス・パスワードは残さない

調べる順番：401 → 役割と会社の種類（403）→ 自社の利用者か（404）→ 本文の形（422）
→ 役割と会社の種類の組（422）→ 自分自身・重複（409）
"""

import re
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import password_policy, security
from app.api.ecus import client_ip
from app.config import Settings
from app.deps import (
    OEM_ROLES,
    SUPPLIER_ROLES,
    AdminUser,
    Db,
    ManagedUser,
    MemberUser,
    current_user_error,
    get_settings_dep,
)
from app.models import AuditLog, Company, User
from app.schemas import (
    CompanyOut,
    PasswordChangedOut,
    PasswordChangeIn,
    UserCreateIn,
    UserOut,
    UserPatchIn,
    UsersView,
)

router = APIRouter(prefix="/api", tags=["users"])

# 見やすい文字だけの、ふつうの形（実在するかは確かめない。メールを送らないため）
EMAIL = re.compile(r"[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")
EMAIL_MAX = 254  # users.email と同じ
AppSettings = Annotated[Settings, Depends(get_settings_dep)]


def unprocessable(detail: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail=detail)


def out_of(user: User, company: Company, me: User) -> UserOut:
    return UserOut(
        id=user.id,
        company_id=company.id,
        company_name=company.name,
        email=user.email,
        role=user.role,
        is_active=user.is_active,
        is_me=user.id == me.id,
    )


def log(db: Session, request: Request, actor: User, action: str, target: str) -> None:
    db.add(AuditLog(user_id=actor.id, action=action, target=target, ip=client_ip(request)))


def lock_company_and_recheck(db: Session, admin: User, company_id: int) -> Company | None:
    """会社の行（呼んだ人の会社と対象の会社）を番号の順にロックし、呼んだ人がまだ有効な管理者かを
    確かめ直す。確かめないと、2人の管理者が同時に互いを無効にして、管理者が0人になる。

    FOR NO KEY UPDATE：会社を参照するだけの書き込み（ECU の登録など）は待たせない。
    """
    companies = db.scalars(
        select(Company)
        .where(Company.id.in_({admin.company_id, company_id}))
        .order_by(Company.id)
        .with_for_update(key_share=True)
    ).all()
    role = admin.role
    db.refresh(admin)  # ロックを待つ間の変更を読み直す
    if not admin.is_active:
        raise current_user_error()
    if admin.role != role:
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="この操作はできません")
    return next((c for c in companies if c.id == company_id), None)


def check_role(role: str, company: Company) -> None:
    allowed = SUPPLIER_ROLES if company.type == "supplier" else OEM_ROLES
    if role not in allowed:
        raise unprocessable("この会社の利用者には、その役割を付けられません")


@router.get("/users", response_model=UsersView)
def list_users(admin: AdminUser, db: Db) -> UsersView:
    users = select(User, Company).join(Company, Company.id == User.company_id)
    companies = select(Company).order_by(Company.id)
    # 全社を見せるのは、システム管理者だと分かったときだけ（分からなければ自社に絞る）
    if admin.role != "sys_admin":
        users = users.where(User.company_id == admin.company_id)
        companies = companies.where(Company.id == admin.company_id)
    rows = db.execute(users.order_by(User.company_id, User.id)).tuples()
    return UsersView(
        users=[out_of(u, c, admin) for u, c in rows],
        companies=[CompanyOut(id=c.id, name=c.name, type=c.type) for c in db.scalars(companies)],
    )


@router.post("/users", response_model=UserOut)
def create_user(
    body: UserCreateIn, admin: AdminUser, db: Db, request: Request, settings: AppSettings
) -> UserOut:
    if admin.role == "sys_admin":
        if body.company_id is None:
            raise unprocessable("会社を選んでください")
        company_id = body.company_id
    else:
        if "company_id" in body.model_fields_set:
            raise unprocessable("会社は選べません（自社の利用者になります）")
        company_id = admin.company_id
    company = lock_company_and_recheck(db, admin, company_id)
    if company is None:
        raise unprocessable("会社がありません")
    check_role(body.role, company)
    if len(body.email) > EMAIL_MAX or not EMAIL.fullmatch(body.email):
        raise unprocessable("メールアドレスの形が正しくありません")
    problem = password_policy.problem_with(
        body.password, settings.password_min_length, body.email, company.name
    )
    if problem:
        raise unprocessable(problem)

    user = User(
        company_id=company.id,
        email=body.email,
        password_hash=security.hash_password(body.password),
        role=body.role,
        is_active=True,
    )
    db.add(user)
    try:
        db.flush()
    except IntegrityError as exc:
        # メールアドレスの重複（大文字・小文字を区別しない索引）。自社でも他社でも同じ応答
        db.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="このメールアドレスは使われています"
        ) from exc
    log(db, request, admin, "user_created", f"user:{user.id}")
    db.commit()
    return out_of(user, company, admin)


@router.patch("/users/{user_id}", response_model=UserOut)
def patch_user(
    target: ManagedUser, body: UserPatchIn, admin: AdminUser, db: Db, request: Request
) -> UserOut:
    """役割と、有効・無効だけを変える。"""
    company = lock_company_and_recheck(db, admin, target.company_id)
    if company is None:  # 外部キーがあるので起きない
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="見つかりません")
    if body.role is not None:
        check_role(body.role, company)
    if target.id == admin.id:
        raise HTTPException(status.HTTP_409_CONFLICT, detail="自分自身は変更できません")
    db.refresh(target)
    if body.role is not None and body.role != target.role:
        change = f"user:{target.id}:{target.role}->{body.role}"
        log(db, request, admin, "user_role_changed", change)
        target.role = body.role
    if body.is_active is not None and body.is_active != target.is_active:
        action = "user_activated" if body.is_active else "user_deactivated"
        log(db, request, admin, action, f"user:{target.id}")
        target.is_active = body.is_active
    db.commit()
    return out_of(target, company, admin)


@router.put("/me/password", response_model=PasswordChangedOut)
def change_password(
    body: PasswordChangeIn, user: MemberUser, db: Db, request: Request, settings: AppSettings
) -> PasswordChangedOut:
    """自分のパスワードを変える。今のパスワードの誤りは 422（403 だと画面が「権限がない」と読み、
    401 だとログアウトになる）。失敗の回数の制限はまだない（SC3-36）"""
    # 同時の変更を1つずつにする（古いパスワードで2回通らないように）
    db.refresh(user, with_for_update={"key_share": True})
    if not user.is_active:  # 待つ間に無効になった
        raise current_user_error()
    if not security.verify_password(body.current_password, user.password_hash):
        log(db, request, user, "password_change_failed", f"user:{user.id}")
        db.commit()
        raise unprocessable("今のパスワードが違います")
    company = db.get_one(Company, user.company_id)
    problem = password_policy.problem_with(
        body.new_password, settings.password_min_length, user.email, company.name
    )
    if problem:
        raise unprocessable(problem)
    user.password_hash = security.hash_password(body.new_password)
    log(db, request, user, "password_changed", f"user:{user.id}")
    db.commit()
    return PasswordChangedOut(changed=True)

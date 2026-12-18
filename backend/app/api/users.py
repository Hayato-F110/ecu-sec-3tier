"""ユーザー管理（サプライヤ管理者は自社、システム管理者は全社）と、自分のパスワードの変更（SC3-16）。

守りの決まり（docs/test-plans/SC3-16.md）：
- 会社ごとの絞り込みは app/deps.py の managed_user（他社の利用者も存在しない番号も同じ 404）
- サプライヤ管理者が作る利用者は、いつも自社（本文で会社を選べない）
- 利用者は消さずに無効にする（監査ログ・申請者の記録が残るように）
- 操作は監査ログに残す。メールアドレス・パスワードは残さない

- ログインの止めは、利用者の変更と同じ範囲の人が解ける（SC3-92。docs/test-plans/SC3-92.md）

調べる順番：401 → 役割と会社の種類（403）→ 自社の利用者か（404）→ 本文の形（422）
→ 役割と会社の種類の組（422）→ 自分自身・重複（409）
"""

import re

from fastapi import APIRouter, HTTPException, Request, status

from app import login_limit, password_policy, security
from app.api.ecus import client_ip
from app.deps import (
    OEM_ROLES,
    SUPPLIER_ROLES,
    AdminUser,
    ManagedUser,
    MemberUser,
    Repo,
    current_user_error,
    recheck_user,
)
from app.models import Company, User
from app.repository import CONFLICT_ERRORS, Overlapped, Repository
from app.schemas import (
    CompanyOut,
    NoFieldsIn,
    PasswordChangedOut,
    PasswordChangeIn,
    UserCreateIn,
    UserOut,
    UserPatchIn,
    UsersView,
)

router = APIRouter(prefix="/api", tags=["users"])

# 見やすい文字だけの、ふつうの形（実在するかは確かめない。メールを送らないため）
# @ の後ろは、ログイン画面の type=email が受け付ける形（HTML の決まり。点で区切った1つは
# 63文字まで、ハイフンで始まらず終わらない）。受け付けない形で作ると、画面からログインできない
LABEL = r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"
EMAIL = re.compile(rf"[A-Za-z0-9._%+'-]+@{LABEL}(?:\.{LABEL})+")
EMAIL_MAX = 254  # users.email と同じ


def unprocessable(detail: str) -> HTTPException:
    return HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail=detail)


def out_of(user: User, company: Company, me: User, *, locked: bool) -> UserOut:
    return UserOut(
        id=user.id,
        company_id=company.id,
        company_name=company.name,
        email=user.email,
        role=user.role,
        is_active=user.is_active,
        is_me=user.id == me.id,
        login_locked=locked,
    )


def log(repo: Repository, request: Request, actor: User, action: str, target: str) -> None:
    repo.add_audit_log(user_id=actor.id, action=action, target=target, ip=client_ip(request))


def lock_company_and_recheck(repo: Repository, admin: User, company_id: int) -> Company | None:
    """会社の行（呼んだ人の会社と対象の会社）を番号の順にロックし、呼んだ人がまだ有効な管理者かを
    確かめ直す。確かめないと、2人の管理者が同時に互いを無効にして、管理者が0人になる。

    FOR NO KEY UPDATE：会社を参照するだけの書き込み（ECU の登録など）は待たせない。
    """
    companies = repo.lock_companies({admin.company_id, company_id})
    # 無効化・役割変更は会社の行を先にロックするので、ここで利用者の行を押さえなくてよい
    recheck_user(repo, admin, lock=False)
    return next((c for c in companies if c.id == company_id), None)


def check_role(role: str, company: Company) -> None:
    allowed = SUPPLIER_ROLES if company.type == "supplier" else OEM_ROLES
    if role not in allowed:
        raise unprocessable("この会社の利用者には、その役割を付けられません")


@router.get("/users", response_model=UsersView)
def list_users(admin: AdminUser, repo: Repo) -> UsersView:
    # 全社を見せるのは、システム管理者だと分かったときだけ（分からなければ自社に絞る）
    scope = None if admin.role == "sys_admin" else admin.company_id
    rows = repo.users_with_company(company_id=scope)
    locks = repo.login_locks([u.id for u, _ in rows], now=login_limit.utcnow())
    return UsersView(
        users=[out_of(u, c, admin, locked=u.id in locks) for u, c in rows],
        companies=[
            CompanyOut(id=c.id, name=c.name, type=c.type) for c in repo.companies(company_id=scope)
        ],
    )


@router.post("/users", response_model=UserOut)
def create_user(body: UserCreateIn, admin: AdminUser, repo: Repo, request: Request) -> UserOut:
    if admin.role == "sys_admin":
        if body.company_id is None:
            raise unprocessable("会社を選んでください")
        company_id = body.company_id
    else:
        if "company_id" in body.model_fields_set:
            raise unprocessable("会社は選べません（自社の利用者になります）")
        company_id = admin.company_id
    company = lock_company_and_recheck(repo, admin, company_id)
    if company is None:
        raise unprocessable("会社がありません")
    check_role(body.role, company)
    if len(body.email) > EMAIL_MAX or not EMAIL.fullmatch(body.email):
        raise unprocessable("メールアドレスの形が正しくありません")
    problem = password_policy.problem_with(body.password, body.email, company.name)
    if problem:
        raise unprocessable(problem)

    try:
        user = repo.add_user(
            company_id=company.id,
            email=body.email,
            password_hash=security.hash_password(body.password),
            role=body.role,
        )
        log(repo, request, admin, "user_created", f"user:{user.id}")
        # DynamoDB では、メールアドレスの重複は確定のとき（一意の印の条件）に分かる（SC3-22）
        repo.commit()
    except Overlapped as exc:
        # DynamoDB で、同じ会社への同時の登録と重なった（重複ではない。SC3-22）
        repo.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="ほかの操作と重なりました。やり直してください"
        ) from exc
    except CONFLICT_ERRORS as exc:
        # メールアドレスの重複（大文字・小文字を区別しない索引）。自社でも他社でも同じ応答
        repo.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="このメールアドレスは使われています"
        ) from exc
    return out_of(user, company, admin, locked=False)


@router.patch("/users/{user_id}", response_model=UserOut)
def patch_user(
    target: ManagedUser, body: UserPatchIn, admin: AdminUser, repo: Repo, request: Request
) -> UserOut:
    """役割と、有効・無効だけを変える。"""
    company = lock_company_and_recheck(repo, admin, target.company_id)
    if company is None:  # 外部キーがあるので起きない
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="見つかりません")
    if body.role is not None:
        check_role(body.role, company)
    if target.id == admin.id:
        raise HTTPException(status.HTTP_409_CONFLICT, detail="自分自身は変更できません")
    repo.reload_user(target, lock=False)
    if body.role is not None and body.role != target.role:
        change = f"user:{target.id}:{target.role}->{body.role}"
        log(repo, request, admin, "user_role_changed", change)
        target.role = body.role
    if body.is_active is not None and body.is_active != target.is_active:
        action = "user_activated" if body.is_active else "user_deactivated"
        log(repo, request, admin, action, f"user:{target.id}")
        target.is_active = body.is_active
    # 確定の前に読む（あとで読んで失敗すると、変わったのに誤りと見せてしまう）
    locked = target.id in repo.login_locks([target.id], now=login_limit.utcnow())
    repo.commit()
    return out_of(target, company, admin, locked=locked)


@router.delete("/users/{user_id}/login-lock", response_model=UserOut)
def unlock_login(
    target: ManagedUser,
    admin: AdminUser,
    repo: Repo,
    request: Request,
    body: NoFieldsIn | None = None,
) -> UserOut:
    """ログインの止めを解き、失敗の数を 0 に戻す（SC3-92）。止まっていない人でも 200。
    自分にも使える（止まる前に受け取ったトークンが有効な間）"""
    recheck_user(repo, admin)
    # PostgreSQL は記録と同じ取引で解く。DynamoDB は取引（管理者の確かめ直し・記録）の確定のあと
    repo.unlock_login(target.id)
    log(repo, request, admin, "login_unlocked", f"user:{target.id}")
    repo.commit()
    return out_of(target, repo.company(target.company_id), admin, locked=False)


@router.put("/me/password", response_model=PasswordChangedOut)
def change_password(
    body: PasswordChangeIn, user: MemberUser, repo: Repo, request: Request
) -> PasswordChangedOut:
    """自分のパスワードを変える。今のパスワードの誤りは 422（403 だと画面が「権限がない」と読み、
    401 だとログアウトになる）。失敗の回数は制限しない
    （ログイン済みの人だけが呼べる。docs/test-plans/SC3-36.md の残るリスク）"""
    # 同時の変更を1つずつにする（古いパスワードで2回通らないように）
    repo.lock_user_for_update(user)
    if not user.is_active:  # 待つ間に無効になった
        raise current_user_error()
    # 長すぎる値も「違う」として記録を残す（本文の検査で断ると、記録を残さずに試せる）
    too_long = len(body.current_password) > password_policy.MAX_INPUT_CHARS
    if too_long or not security.verify_password(body.current_password, user.password_hash):
        log(repo, request, user, "password_change_failed", f"user:{user.id}")
        repo.commit()
        raise unprocessable("今のパスワードが違います")
    company = repo.company(user.company_id)
    problem = password_policy.problem_with(body.new_password, user.email, company.name)
    if problem:
        raise unprocessable(problem)
    # 管理者が決めた初めのパスワードのままで「変えた」ことにしない
    if security.verify_password(body.new_password, user.password_hash):
        raise unprocessable("今と違うパスワードにしてください")
    user.password_hash = security.hash_password(body.new_password)
    log(repo, request, user, "password_changed", f"user:{user.id}")
    repo.commit()
    return PasswordChangedOut(changed=True)

"""ログイン（SC3-12）。メールアドレスとパスワードが合えば、トークン（JWT）を返す。

- 失敗の理由（メールアドレスがない・パスワードが違う・無効な利用者・パスワード未設定の
  「!」・回数の制限で止まっている）は区別せず、同じ 401
- 続けて10回失敗した利用者は10分止める（SC3-36。app/login_limit.py）。照合の前に1つ数えて
  確定し、成功したら 0 に戻す。照合のあとで数えると、同時に送った多数の要求が全部すり抜ける
- どの経路でもパスワードの照合を1回だけ行う（app.security.verify_password）
- 成功も失敗も監査ログに残す。入力されたメールアドレス・パスワード・トークンは残さない
"""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app import login_limit, security
from app.api.ecus import client_ip
from app.config import Settings
from app.deps import Repo, get_settings_dep
from app.schemas import LoginIn, TokenOut

router = APIRouter(prefix="/api/auth", tags=["auth"])

# 止まっているときだけ違う文にすると、そのメールアドレスの利用者がいることが分かる
FAILED = "メールアドレスかパスワードが違います。続けて間違えたときは、10分待ってから試してください"


@router.post("/login")
def login(
    body: LoginIn,
    request: Request,
    repo: Repo,
    settings: Annotated[Settings, Depends(get_settings_dep)],
) -> TokenOut:
    # メールアドレスは大文字・小文字を区別しない
    user = repo.user_by_email(body.email)
    # 何回目か（1〜10）。止めている間は None
    attempt = None
    if user is not None:
        attempt = repo.count_login_attempt(user.id, now=login_limit.utcnow())
        repo.commit()
    # 止めている間も照合はする（飛ばすと、応答の速さで止まっていることが分かる）
    ok = security.verify_password(body.password, user.password_hash if user else None)
    ok = ok and user is not None and user.is_active and attempt is not None

    action = "login_succeeded" if ok else "login_failed"
    user_id = user.id if user else None
    target = f"user:{user_id}" if user_id else "user:unknown"
    ip = client_ip(request)
    repo.add_audit_log(user_id=user_id, action=action, target=target, ip=ip)
    if ok and user is not None and attempt is not None:
        repo.clear_login_attempts(user.id, attempt=attempt)
    elif attempt == login_limit.MAX_FAILURES:
        repo.add_audit_log(user_id=user_id, action="login_locked", target=target, ip=ip)
    repo.commit()

    if not ok or user is None:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, detail=FAILED)
    return TokenOut(
        access_token=security.create_access_token(user.id, settings),
        expires_in=settings.access_token_expire_minutes * 60,
        role=user.role,
    )

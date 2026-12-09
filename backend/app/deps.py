"""API の共通の部品：DB の接続、本人確認、会社ごとの絞り込み。

調べる順番（docs/test-plans/SC3-9.md・SC3-13.md）：ログイン（401）→ 会社の種類と役割が合うか（403）
→ 自社の ECU か（404）→ 操作の役割（403）。
メーカー用で URL に ECU の番号がある API（確認。SC3-15）は：ログイン（401）→ メーカーの会社か（403）
→ ECU があるか（404。メーカーには全社の ECU が見える）→ 確認者か（403）。
サプライヤとメーカーの両方が呼ぶ API（コメント）は：ログイン（401）→ 役割と会社の種類が合うか
（403）→ 見える ECU か（サプライヤは自社だけ、メーカーは全社。404）→ 操作の役割（403）。
FastAPI は依存（Depends）を、本文の形の検査（422）より先に解くので、
本文の形が誤っていても、他社の ECU には 404 が先に返る。
ただし JSON として読めない本文は、依存より前に 422 になる
（どの ECU でも同じ応答なので、存在は漏れない）。
"""

from collections.abc import Iterator
from typing import Annotated

from fastapi import Depends, HTTPException, Path, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.orm import Session

from app.config import Settings
from app.dynamo_repository import DynamoRepository
from app.models import Ecu, User
from app.repository import Repository, SqlRepository
from app.security import user_id_from_token

SUPPLIER_ROLES = ("supplier_admin", "editor", "approver")
# PostgreSQL の BIGINT の上限。これを超える番号を DB に渡すとエラー（500）になるので、入口で止める
BIGINT_MAX = 2**63 - 1


def get_settings_dep(request: Request) -> Settings:
    return request.app.state.settings


def get_db(request: Request) -> Iterator[Session | None]:
    factory = request.app.state.session_factory
    if factory is None:
        # DynamoDB のとき（DB_BACKEND=dynamodb）。PostgreSQL の接続を作らない
        yield None
        return
    with factory() as session:
        yield session


Db = Annotated[Session | None, Depends(get_db)]


def get_repo(request: Request, db: Db) -> Repository:
    """読み書きの層（SC3-22 の L1）。設定の DB_BACKEND で選ぶ。

    PostgreSQL では、同じ要求の中は Db と同じ接続を使う。DynamoDB では要求ごとに1つ作る
    （読んだ項目の覚えを、要求をまたいで持ち越さない）"""
    if db is None:
        client, names = request.app.state.dynamo
        return DynamoRepository(client, names)
    return SqlRepository(db)


Repo = Annotated[Repository, Depends(get_repo)]


# auto_error=False：ヘッダーがないときも FastAPI の既定の応答にせず、下で同じ 401 を返す
bearer = HTTPBearer(auto_error=False)


def current_user_error() -> HTTPException:
    """本人確認に失敗したときの、理由を明かさない 401"""
    return HTTPException(
        status.HTTP_401_UNAUTHORIZED,
        detail="ログインが必要です",
        headers={"WWW-Authenticate": "Bearer"},
    )


def current_user(
    repo: Repo,
    settings: Annotated[Settings, Depends(get_settings_dep)],
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> User:
    """本人確認（Authorization: Bearer のトークン）。どの理由で断っても同じ 401 を返す。

    期限切れ・署名の誤り・利用者がいない・無効な利用者を区別しない（理由を明かさない）。
    """
    unauthorized = current_user_error()
    if credentials is None:
        raise unauthorized
    user_id = user_id_from_token(credentials.credentials, settings)
    if user_id is None:
        raise unauthorized
    user = repo.user_by_id(user_id)
    if user is None or not user.is_active:
        raise unauthorized
    return user


def recheck_user(repo: Repository, user: User, *, lock: bool = True) -> None:
    """行のロックを待つ間に、呼んだ人が無効・別の役割になっていないかを確かめ直す。

    lock（FOR SHARE）：この操作が確定するまで、その人の無効化・役割変更を待たせる。
    確かめた直後に無効になった人の操作が、無効化のあとに確定しないように。
    """
    role = user.role
    repo.reload_user(user, lock=lock)
    if not user.is_active:
        raise current_user_error()
    if user.role != role:
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="この操作はできません")


def supplier_user(user: Annotated[User, Depends(current_user)], repo: Repo) -> User:
    """サプライヤ用の API。サプライヤの会社の、サプライヤの役割の利用者だけ。

    役割に加えて会社の種類も確かめる（SC3-34。役割と会社の種類が合うことは DB の制約で守っていない。
    メーカーの会社に「入力者」ができても、サプライヤ用の API を通さない）。
    それ以外の利用者は ECU を探す前に 403（ECU の有無を明かさない）。
    """
    company = repo.find_company(user.company_id)
    if user.role not in SUPPLIER_ROLES or company is None or company.type != "supplier":
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="この操作はできません")
    return user


SupplierUser = Annotated[User, Depends(supplier_user)]

OEM_ROLES = ("sys_admin", "reviewer")


def oem_user(user: Annotated[User, Depends(current_user)], repo: Repo) -> User:
    """メーカー用の API。メーカーの会社のシステム管理者・確認者だけ。

    役割に加えて会社の種類も確かめる（役割と会社の種類が合うことは DB の制約で守っていない。
    サプライヤの会社に「確認者」ができても、全社のデータを読ませない）。
    メーカー以外は、ECU を探す前に 403（docs/test-plans/SC3-11.md）。URL に ECU の番号がある
    メーカー用の API（確認）でも同じで、他社の ECU でも存在しない番号でも同じ 403 になり、
    存在は漏れない。
    """
    company = repo.find_company(user.company_id)
    if user.role not in OEM_ROLES or company is None or company.type != "oem":
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="この操作はできません")
    return user


OemUser = Annotated[User, Depends(oem_user)]
EcuId = Annotated[int, Path(ge=1, le=BIGINT_MAX)]


def sys_admin_user(user: OemUser) -> User:
    """マスタ管理と監査ログ。メーカーの会社のシステム管理者だけ"""
    if user.role != "sys_admin":
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="この操作はできません")
    return user


SysAdminUser = Annotated[User, Depends(sys_admin_user)]


def member_user(user: Annotated[User, Depends(current_user)], repo: Repo) -> User:
    """サプライヤとメーカーの両方が呼ぶ API（コメント）。役割と会社の種類が合う利用者だけ。"""
    company = repo.find_company(user.company_id)
    kind = company.type if company is not None else None
    if (user.role in SUPPLIER_ROLES and kind == "supplier") or (
        user.role in OEM_ROLES and kind == "oem"
    ):
        return user
    raise HTTPException(status.HTTP_403_FORBIDDEN, detail="この操作はできません")


MemberUser = Annotated[User, Depends(member_user)]


def admin_user(user: MemberUser) -> User:
    """ユーザー管理。サプライヤ管理者とシステム管理者だけ（会社の種類との組は member_user が見る）。
    それ以外の利用者は、対象の利用者を探す前に 403（利用者の有無を明かさない）"""
    if user.role not in ("supplier_admin", "sys_admin"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="この操作はできません")
    return user


AdminUser = Annotated[User, Depends(admin_user)]
UserId = Annotated[int, Path(ge=1, le=BIGINT_MAX)]


def managed_user(user_id: UserId, admin: AdminUser, repo: Repo) -> User:
    """サプライヤ管理者は自社の利用者だけ、システム管理者は全社の利用者。
    他社の利用者も、存在しない番号も、同じ 404（守りの決まり2・7）"""
    # 全社を見せるのは、システム管理者だと分かったときだけ（分からなければ自社に絞る）
    scope = None if admin.role == "sys_admin" else admin.company_id
    found = repo.user_in_scope(user_id, company_id=scope)
    if found is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="見つかりません")
    return found


ManagedUser = Annotated[User, Depends(managed_user)]


def visible_ecu(ecu_id: EcuId, user: MemberUser, repo: Repo) -> Ecu:
    """サプライヤは自社の ECU だけ、メーカーは全社の ECU。
    他社の ECU も、存在しない番号も、同じ 404（守りの決まり2・7）"""
    # 全社を見せるのは、メーカーの役割だと分かったときだけ（分からなければ自社に絞る）
    scope = None if user.role in OEM_ROLES else user.company_id
    ecu = repo.ecu_in_scope(ecu_id, company_id=scope)
    if ecu is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="見つかりません")
    return ecu


VisibleEcu = Annotated[Ecu, Depends(visible_ecu)]


def commenter_of_ecu(ecu: VisibleEcu, user: MemberUser) -> tuple[Ecu, User]:
    """質問できるのは確認者、回答できるのは承認者だけ（どちらの種類かは API の中で調べる）。
    404 → 403 の順"""
    if user.role not in ("reviewer", "approver"):
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="この操作はできません")
    return ecu, user


def own_ecu(ecu_id: EcuId, user: SupplierUser, repo: Repo) -> Ecu:
    """ログインした人の会社の ECU だけを返す。他社の ECU も、存在しない番号も、同じ 404。"""
    ecu = repo.ecu_in_scope(ecu_id, company_id=user.company_id)
    if ecu is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="見つかりません")
    return ecu


OwnEcu = Annotated[Ecu, Depends(own_ecu)]


def any_ecu(ecu_id: EcuId, user: OemUser, repo: Repo) -> Ecu:
    """メーカーには全社の ECU が見える（隠す相手がない）。存在しない番号だけが 404。
    サプライヤは oem_user で ECU を探す前に 403（他社の ECU でも、ない番号でも同じ応答）"""
    ecu = repo.ecu_in_scope(ecu_id, company_id=None)
    if ecu is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="見つかりません")
    return ecu


AnyEcu = Annotated[Ecu, Depends(any_ecu)]


def reviewer_of_ecu(ecu: AnyEcu, user: OemUser) -> tuple[Ecu, User]:
    """確認完了・修正依頼ができるのは確認者だけ（システム管理者は読むだけ）。404 → 403 の順"""
    if user.role != "reviewer":
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="この操作はできません")
    return ecu, user


def editor_of_own_ecu(ecu: OwnEcu, user: SupplierUser) -> tuple[Ecu, User]:
    """下書きを保存できるのは入力者だけ。自社の ECU かを先に調べる（404 → 403 の順）。"""
    if user.role != "editor":
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="この操作はできません")
    return ecu, user


def approver_of_own_ecu(ecu: OwnEcu, user: SupplierUser) -> tuple[Ecu, User]:
    """承認・差し戻しができるのは承認者だけ。自社の ECU かを先に調べる（404 → 403 の順）。
    申請者本人かどうか（職務分離）は、状態を確かめたあとに API の中で調べる"""
    if user.role != "approver":
        raise HTTPException(status.HTTP_403_FORBIDDEN, detail="この操作はできません")
    return ecu, user

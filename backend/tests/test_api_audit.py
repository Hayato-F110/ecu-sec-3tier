"""監査ログを読む API のテスト（docs/test-plans/SC3-16.md の ③ L1〜L6）。

`GET /api/audit-logs?before_id=<番号>`：システム管理者だけ。番号の大きい順に100件と、
続きを読むときの before_id（なければ null）を返す。読むだけで、書き換え・削除の API はない。

権限（L1 の表・食い違う利用者）は tests/test_permissions.py が、権限の表から確かめる。
"""

import json

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from app.models import AuditLog, Company, User
from tests.api_helpers import Api
from tests.permissions_table import (
    A_ADMIN,
    CURRENT_PASSWORD,
    OEM_ADMIN,
    current_hash,
)
from tests.test_api_ecus import A_APPROVER, A_EDITOR, DRAFT, OEM_REVIEWER, draft_url, full_body

LOGS = "/api/audit-logs"
PAGE = 100


def read(api: Api, query: str = "", email: str = OEM_ADMIN):
    res = api.get(f"{LOGS}{query}", email)
    assert res.status_code == 200, res.text
    return res.json()


def all_ids(s: Session) -> list[int]:
    s.expire_all()
    return list(s.scalars(select(AuditLog.id).order_by(AuditLog.id.desc())))


def add_logs(s: Session, n: int, action: str = "test_row") -> None:
    s.add_all(AuditLog(user_id=None, action=action, target=f"test:{i}") for i in range(n))
    s.flush()


def only_logs(s: Session, n: int) -> None:
    """監査ログをちょうど n 件にする（ダミーデータの分を消してから足す）"""
    s.execute(text("DELETE FROM audit_logs"))
    add_logs(s, n)


# ---- L2 中身 ----


def test_each_operation_appears_newest_first(api: Api) -> None:
    """操作を1つずつして、した順の逆に、した人・action・target が出る"""
    s = api.session
    start = max(all_ids(s), default=0)
    editor = api.user(A_EDITOR)
    editor.password_hash = current_hash()
    s.commit()
    ecu = api.ecu(DRAFT)

    login = {"email": A_EDITOR, "password": CURRENT_PASSWORD}
    assert api.client.post("/api/auth/login", json=login).status_code == 200
    wrong = {"email": "nobody@example.com", "password": "x" * 15}
    assert api.client.post("/api/auth/login", json=wrong).status_code == 401
    assert api.put(draft_url(ecu), full_body(s, "done"), A_EDITOR).status_code == 200
    assert api.post(f"/api/ecus/{ecu.id}/submit", None, A_EDITOR).status_code == 200
    reason = {"reason": "監査ログのテスト"}
    assert api.post(f"/api/ecus/{ecu.id}/reject", reason, A_APPROVER).status_code == 200
    company = {"name": "監査ログ電装"}
    assert api.post("/api/companies", company, OEM_ADMIN).status_code == 200

    expected = [
        (OEM_ADMIN, "company_created", "company:"),
        (A_APPROVER, "reject", "assessment:"),
        (A_EDITOR, "submit", "assessment:"),
        (A_EDITOR, "save_draft", "assessment:"),
        (None, "login_failed", "user:unknown"),
        (A_EDITOR, "login_succeeded", f"user:{editor.id}"),
    ]
    rows = [r for r in read(api)["items"] if r["id"] > start]
    got = [(r["user"]["email"] if r["user"] else None, r["action"], r["target"]) for r in rows]
    assert len(got) == len(expected)
    for (email, action, target), (g_email, g_action, g_target) in zip(expected, got, strict=True):
        assert (g_email, g_action) == (email, action)
        assert g_target.startswith(target)
    assert [r["id"] for r in rows] == sorted((r["id"] for r in rows), reverse=True)


def test_row_has_every_field(api: Api) -> None:
    """1件の形：番号・日時（時差つき）・した人（番号・メールアドレス・会社の名前）・action・target・IP"""
    s = api.session
    user = api.user(A_EDITOR)
    row = AuditLog(user_id=user.id, action="save_draft", target="assessment:1", ip="203.0.113.7")
    s.add(row)
    s.flush()
    first = read(api)["items"][0]
    assert set(first) == {"id", "created_at", "user", "action", "target", "ip"}
    assert first["id"] == row.id
    assert first["created_at"].endswith(("+00:00", "Z"))
    assert first["user"] == {
        "id": user.id,
        "email": A_EDITOR,
        "company_name": s.get(Company, user.company_id).name,
    }
    assert (first["action"], first["target"], first["ip"]) == (
        "save_draft",
        "assessment:1",
        "203.0.113.7",
    )


def test_row_without_user_has_null_user(api: Api) -> None:
    """した人がいない行（いない利用者のログインの失敗）も出る"""
    add_logs(api.session, 1, "login_failed")
    first = read(api)["items"][0]
    assert (first["user"], first["action"], first["ip"]) == (None, "login_failed", None)


# ---- L3 区切り ----


@pytest.mark.parametrize(("n", "pages"), [(0, [0]), (PAGE, [PAGE]), (PAGE + 1, [PAGE, 1])])
def test_pages(api: Api, n: int, pages: list[int]) -> None:
    """0件・100件ちょうど・101件で、続きの有無が正しい"""
    only_logs(api.session, n)
    sizes, query = [], ""
    for _ in range(len(pages) + 1):
        page = read(api, query)
        sizes.append(len(page["items"]))
        if page["next_before_id"] is None:
            break
        query = f"?before_id={page['next_before_id']}"
    assert sizes == pages


def test_following_pages_cover_everything_once(api: Api) -> None:
    """before_id をたどると、重複も抜けもなく全件。読んでいる間に、新しい番号の行が先頭に
    足されても変わらない。確かめていないこと：先に小さい番号を取った操作が、読み始めたあとに
    確定した行は、続きのページには出ない（上から読み直すと出る。決めたこと J・残るリスク）"""
    s = api.session
    add_logs(s, 2 * PAGE + 5)
    expected = all_ids(s)
    seen: list[int] = []
    page = read(api)
    while True:
        seen.extend(r["id"] for r in page["items"])
        add_logs(s, 3, "added_while_reading")  # 読む間に増える（新しい番号は先頭に入る）
        if page["next_before_id"] is None:
            break
        assert page["next_before_id"] == page["items"][-1]["id"]
        page = read(api, f"?before_id={page['next_before_id']}")
    assert seen == expected


def test_before_id_returns_older_rows_only(api: Api) -> None:
    ids = all_ids(api.session)
    pivot = ids[len(ids) // 2]
    got = [r["id"] for r in read(api, f"?before_id={pivot}")["items"]]
    assert got == [i for i in ids if i < pivot][:PAGE]


# ---- L4 問い合わせ ----


@pytest.mark.parametrize("value", ["0", "-1", str(2**63), "abc", "1.5", "", "1e3", "true"])
def test_bad_before_id_is_422(api: Api, value: str) -> None:
    res = api.get(f"{LOGS}?before_id={value}", OEM_ADMIN)
    assert res.status_code == 422, res.text


def test_largest_before_id_is_accepted(api: Api) -> None:
    assert len(read(api, f"?before_id={2**63 - 1}")["items"]) == min(
        PAGE, len(all_ids(api.session))
    )


def test_other_query_does_not_narrow(api: Api) -> None:
    """会社・利用者・action などの問い合わせを付けても、結果は変わらない（絞り込みはない）"""
    whole = read(api)
    user = api.user(A_EDITOR)
    for query in (
        f"?user_id={user.id}",
        f"?company_id={user.company_id}",
        "?action=login_failed",
        "?limit=1",
        "?size=1000",
    ):
        got = api.get(f"{LOGS}{query}", OEM_ADMIN)
        assert (got.status_code, got.json()) == (200, whole), query


# ---- L5 読むだけ ----


def test_reading_changes_nothing(api: Api) -> None:
    from tests.test_api_ecus import snapshot

    s = api.session
    before, n = snapshot(s), s.scalar(select(func.count()).select_from(AuditLog))
    read(api)
    read(api, "?before_id=5")
    assert snapshot(s) == before
    assert s.scalar(select(func.count()).select_from(AuditLog)) == n


@pytest.mark.parametrize("method", ["POST", "PUT", "PATCH", "DELETE"])
def test_no_writing_methods(api: Api, method: str) -> None:
    """書き換え・削除の API はない（本文の有無によらず 405 で、何も変わらない）"""
    n = len(all_ids(api.session))
    headers = api.headers(OEM_ADMIN)
    assert api.client.request(method, LOGS, headers=headers, json={}).status_code == 405
    assert api.client.request(method, LOGS, headers=headers).status_code == 405
    assert len(all_ids(api.session)) == n


# ---- L6 出さないもの ----


def test_no_secrets_or_bodies(api: Api) -> None:
    """パスワード・ハッシュ・トークン・コメントや差し戻しの本文が、応答のどこにもない。
    action の名前（password_changed など）に「password」の文字が入るのは正しいので、
    その行があっても落ちないことも確かめる（値と欄の名前で見る）"""
    s = api.session
    add_logs(s, 1, "password_changed")
    ecu = api.ecu(DRAFT)
    reason = "差し戻しの本文はログに出ない"
    assert api.put(draft_url(ecu), full_body(s, "done"), A_EDITOR).status_code == 200
    assert api.post(f"/api/ecus/{ecu.id}/submit", None, A_EDITOR).status_code == 200
    assert api.post(f"/api/ecus/{ecu.id}/reject", {"reason": reason}, A_APPROVER).status_code == 200
    token = api.headers(OEM_ADMIN)["Authorization"].removeprefix("Bearer ")
    hashes = [h for h in s.scalars(select(User.password_hash)) if h and h != "!"]
    whole = json.dumps(read(api), ensure_ascii=False)
    assert "password_changed" in whole
    for secret in (reason, token, *hashes, CURRENT_PASSWORD, '"password_hash"', '"password"'):
        assert secret not in whole, secret
    assert reason not in json.dumps([r["target"] for r in read(api)["items"]], ensure_ascii=False)


def test_inactive_users_rows_still_appear(api: Api) -> None:
    s = api.session
    user = api.user(A_ADMIN)
    s.add(AuditLog(user_id=user.id, action="user_created", target="user:1"))
    user.is_active = False
    s.commit()
    first = read(api)["items"][0]
    assert first["user"]["email"] == A_ADMIN


def test_reviewer_and_supplier_admin_cannot_read(api: Api) -> None:
    """表の行に加えて、本文がないこと（403 の理由だけ）も確かめる"""
    for email in (OEM_REVIEWER, A_ADMIN):
        res = api.get(LOGS, email)
        assert res.status_code == 403
        assert "items" not in res.json()

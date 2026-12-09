"""確定（commit）のときに書き込みが断られたら、どの API でも 409（SC3-22）。

DynamoDB では、一意の決まりや「読んだあとに変わっていないこと」を、確定のときの
条件つきの書き込みで確かめる。断られると読み書きの層は Conflict を出す。
API が個別に 409 にしていない所でも、500 ではなく 409 にする（同時の操作の結果を
「サーバーの誤り」に見せない。spec の「同時の操作は 409」）。
"""

import pytest

from app.repository import Conflict
from tests.api_helpers import Api
from tests.permissions_table import A_ADMIN, A_USERS

A_EDITOR = A_USERS[0]


def test_conflict_on_commit_is_409_not_500(api: Api, monkeypatch: pytest.MonkeyPatch) -> None:
    """利用者の役割の変更（個別に 409 にしていない所）で、確定が断られたとき"""
    target = api.user(A_EDITOR)

    def refuse(_self) -> None:
        raise Conflict("確定のときの条件に合わない（テストで作った重なり）")

    monkeypatch.setattr(type(api.repo()), "commit", refuse)
    res = api.client.patch(
        f"/api/users/{target.id}", json={"role": "approver"}, headers=api.headers(A_ADMIN)
    )
    monkeypatch.undo()
    assert res.status_code == 409, res.text
    # 中の事情（例外の文）は返さない
    assert res.json() == {"detail": "ほかの操作と重なりました。読み直してから、やり直してください"}


@pytest.mark.parametrize(
    ("path", "body"),
    [
        ("/api/companies", {"name": "Kasou Shoji 409"}),
        ("/api/users", {"email": "a-editor@example.com"}),
    ],
)
def test_conflict_on_registration_commit_keeps_its_message(
    api: Api, monkeypatch: pytest.MonkeyPatch, path: str, body: dict
) -> None:
    """登録で確定が断られたとき（DynamoDB の一意の印）も、重複と同じ文言の 409"""
    from tests.test_api_users import NEW

    def refuse(_self) -> None:
        raise Conflict("一意の印がすでにある（テストで作った重なり）")

    if path == "/api/companies":
        email, payload = "oem-sys_admin@example.com", body
        expected = "同じものがすでに登録されています"
    else:
        email, payload = A_ADMIN, NEW | body | {"email": "brand-new@example.com"}
        expected = "このメールアドレスは使われています"
    monkeypatch.setattr(type(api.repo()), "commit", refuse)
    res = api.post(path, payload, email)
    monkeypatch.undo()
    assert (res.status_code, res.json()) == (409, {"detail": expected})


def test_too_large_on_commit_is_422(api: Api, monkeypatch: pytest.MonkeyPatch) -> None:
    """保存先の1項目の上限（DynamoDB は 400KB）を超えたら、500 ではなく 422（レビュー1回目）"""
    from app.repository import TooLarge

    target = api.user(A_EDITOR)

    def refuse(_self) -> None:
        raise TooLarge("1項目の上限を超えた（テストで作った）")

    monkeypatch.setattr(type(api.repo()), "commit", refuse)
    res = api.client.patch(
        f"/api/users/{target.id}", json={"role": "approver"}, headers=api.headers(A_ADMIN)
    )
    monkeypatch.undo()
    assert (res.status_code, res.json()) == (
        422,
        {"detail": "入力が大きすぎて保存できません。根拠などを短くしてください"},
    )

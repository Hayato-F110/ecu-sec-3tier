"""承認者が見ていた中身だけを承認・差し戻しできる（docs/test-plans/SC3-99.md の1〜7）。

取得の応答の「中身の印」（revision）を送り、サーバーの今の印と違えば 409。
"""

import pytest

from app.models import Ecu, User
from tests.api_helpers import Api
from tests.test_api_ecus import (
    A_APPROVER,
    A_EDITOR,
    B_APPROVER,
    NO_SUCH_ECU,
    PENDING,
    draft_url,
    full_body,
    snapshot,
)
from tests.test_api_save_conflict import read
from tests.test_api_workflow import open_of, reject, submit, url

CHANGED = "版の中身が変わりました。今の内容を確かめてから、もう一度操作してください"
ACTIONS = ["approve", "reject"]


def second_approver(api: Api) -> str:
    """A 社の2人目の承認者（ダミーデータでは承認者は1社に1人）"""
    email = "a-approver2@example.com"
    company_id = api.user(A_APPROVER).company_id
    api.session.add(User(company_id=company_id, email=email, password_hash="!", role="approver"))
    api.session.flush()
    return email


def act(api: Api, action: str, ecu: Ecu | int, revision: object, email: str = A_APPROVER):
    body = {"revision": revision} | ({"reason": "古い理由"} if action == "reject" else {})
    return api.post(url(ecu, action), body, email)


def resubmitted(api: Api, evidence: str) -> Ecu:
    """別の承認者が差し戻し、入力者が evidence に書き換えて、もう一度申請した版"""
    ecu = api.ecu(PENDING)
    res = reject(api, ecu, email=second_approver(api))
    assert res.status_code == 200, res.text
    body = full_body(api.session, "done", evidence)
    assert api.put(draft_url(ecu), body, A_EDITOR).status_code == 200
    assert submit(api, ecu).status_code == 200
    return ecu


@pytest.mark.parametrize("action", ACTIONS)
def test_unseen_content_is_409_and_changes_nothing(api: Api, action: str) -> None:
    seen, version = read(api, api.ecu(PENDING), A_APPROVER), open_of(api.session, api.ecu(PENDING))
    number = (version.id, version.version)
    ecu = resubmitted(api, "承認者が読んでいない根拠")
    now = open_of(api.session, ecu)
    # 同じ版のまま、また承認待ち（版の番号や状態を比べるだけでは気づけない）
    assert (now.id, now.version, now.status) == (*number, "pending")
    before = snapshot(api.session)

    res = act(api, action, ecu, seen)
    assert (res.status_code, res.json()) == (409, {"detail": CHANGED})
    assert snapshot(api.session) == before

    # 読み直せば操作できる
    again = act(api, action, ecu, read(api, ecu, A_APPROVER))
    assert again.status_code == 200, again.text


@pytest.mark.parametrize("action", ACTIONS)
def test_seen_content_can_be_reviewed(api: Api, action: str) -> None:
    ecu = api.ecu(PENDING)
    res = act(api, action, ecu, read(api, ecu, A_APPROVER))
    assert res.status_code == 200, res.text


@pytest.mark.parametrize("action", ACTIONS)
@pytest.mark.parametrize("revision", [None, 1, "", "a" * 63, "a" * 65, "A" * 64, "a" * 64 + "\n"])
def test_malformed_revision_is_422(api: Api, action: str, revision: object) -> None:
    before = snapshot(api.session)
    assert act(api, action, api.ecu(PENDING), revision).status_code == 422
    assert snapshot(api.session) == before


@pytest.mark.parametrize("body", [None, {}, {"reason": "理由"}])
@pytest.mark.parametrize("action", ACTIONS)
def test_missing_revision_is_422(api: Api, action: str, body: dict | None) -> None:
    """付け忘れを通すと、見ていない中身を知らせなく承認できる元の動きに戻る"""
    before = snapshot(api.session)
    # 道具（Api.post）は印を足すので、使わずに送る
    path, headers = url(api.ecu(PENDING), action), api.headers(A_APPROVER)
    assert api.client.post(path, json=body, headers=headers).status_code == 422
    assert snapshot(api.session) == before


@pytest.mark.parametrize("action", ACTIONS)
def test_other_company_with_valid_revision_is_404(api: Api, action: str) -> None:
    """他社の承認者は、正しい印を知っていても、ない ECU と同じ 404"""
    ecu = api.ecu(PENDING)
    seen, before = read(api, ecu, A_APPROVER), snapshot(api.session)
    other = act(api, action, ecu, seen, B_APPROVER)
    missing = act(api, action, NO_SUCH_ECU, seen, B_APPROVER)
    assert other.status_code == 404
    assert (other.status_code, other.json()) == (missing.status_code, missing.json())
    assert snapshot(api.session) == before


@pytest.mark.parametrize("action", ACTIONS)
def test_own_work_is_403_before_comparing(api: Api, action: str) -> None:
    """申請した人は、承認者に変わっても、印の合う・合わないに関係なく 403（職務分離が先）"""
    ecu = api.ecu(PENDING)
    api.user(A_EDITOR).role = "approver"
    api.session.flush()
    before = snapshot(api.session)
    for revision in (read(api, ecu), "0" * 64):
        assert act(api, action, ecu, revision, A_EDITOR).status_code == 403
    assert snapshot(api.session) == before

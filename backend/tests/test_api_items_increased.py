"""承認待ちのあいだに対策項目が増えた版（SC3-53）。差し戻せて、承認はできない。

設計：`can_review` を `can_approve`（全項目の入力を含む）と `can_reject`（含まない）に分ける。
"""

import pytest
from sqlalchemy import select

from app.models import AuditLog, Ecu, MeasureItem
from tests.api_helpers import Api
from tests.test_api_ecus import (
    A_ADMIN,
    A_APPROVER,
    A_EDITOR,
    APPROVED_ONLY,
    B_ADMIN,
    B_APPROVER,
    B_EDITOR,
    DRAFT,
    NO_SUCH_ECU,
    PENDING,
    REJECTED,
    assessment_url,
    draft_url,
    full_body,
    snapshot,
)
from tests.test_api_workflow import (
    INCOMPLETE,
    approve,
    make_incomplete,
    new_ecu,
    open_of,
    reject,
    second_editor,
    set_role,
    submit,
)

INCREASED = "対策項目が増えた"


def flags(api: Api, ecu: Ecu, email: str) -> tuple[bool, bool]:
    """（承認できる、差し戻せる）"""
    res = api.get(assessment_url(ecu), email)
    assert res.status_code == 200, res.text
    assert "can_review" not in res.json()
    return res.json()["can_approve"], res.json()["can_reject"]


def test_reject_then_fill_then_approve(api: Api) -> None:
    """増えた → 差し戻し → 入力者が足りない項目を保存 → 再申請 → 承認"""
    ecu = api.ecu(PENDING)
    make_incomplete(api, ecu, INCREASED)
    assert flags(api, ecu, A_APPROVER) == (False, True)

    res = reject(api, ecu)
    assert res.status_code == 200, res.text
    assert flags(api, ecu, A_APPROVER) == (False, False)
    assert api.put(draft_url(ecu), full_body(api.session, "done"), A_EDITOR).status_code == 200
    assert submit(api, ecu).status_code == 200
    assert flags(api, ecu, A_APPROVER) == (True, True)
    assert approve(api, ecu).status_code == 200


def test_approve_is_409_then_can_reject(api: Api) -> None:
    """承認は 409 で何も残らず、直後に差し戻せる（ロックが残らない）"""
    ecu = api.ecu(PENDING)
    make_incomplete(api, ecu, INCREASED)
    before = snapshot(api.session)
    res = approve(api, ecu)
    assert (res.status_code, res.json()["detail"]) == (409, INCOMPLETE)
    assert snapshot(api.session) == before
    assert open_of(api.session, ecu).status == "pending"
    assert reject(api, ecu).status_code == 200
    log = api.session.scalars(select(AuditLog).order_by(AuditLog.id.desc())).first()
    assert log is not None and log.action == "reject"


@pytest.mark.parametrize("email", [B_EDITOR, B_APPROVER, B_ADMIN])
def test_other_company_increased_version_is_404(api: Api, email: str) -> None:
    # 名前を test_permissions.py の全部の API の確かめと分ける（CI の --require は名前で数えるため）
    ecu = api.ecu(PENDING)
    make_incomplete(api, ecu, INCREASED)
    before = snapshot(api.session)
    for call in (
        lambda e: api.get(f"/api/ecus/{e}/assessment", email),
        lambda e: approve(api, e, email),
        lambda e: reject(api, e, email=email),
    ):
        other, missing = call(ecu.id), call(NO_SUCH_ECU)
        assert other.status_code == missing.status_code == 404
        assert other.json() == missing.json() == {"detail": "見つかりません"}
    assert snapshot(api.session) == before


def without_version(api: Api) -> Ecu:
    return new_ecu(api.session, api.ecu(PENDING))


SUBMITTER = "申請者"  # 申請者（ほかの人が保存）が承認者になった
SAVER = "保存した人"  # 保存した人（ほかの人が申請）が承認者になった


def prepare(api: Api, who: str, part_no: str | None, increased: bool) -> tuple[Ecu, str]:
    """対象の ECU と、呼ぶ人"""
    if who in (SUBMITTER, SAVER):
        # 保存は A_EDITOR、申請は2人目。どちらかを承認者にして呼ぶ
        ecu, other = api.ecu(DRAFT), second_editor(api)
        assert api.put(draft_url(ecu), full_body(api.session, "done"), A_EDITOR).status_code == 200
        assert submit(api, ecu, other).status_code == 200
        email = other if who == SUBMITTER else A_EDITOR
        set_role(api.session, email, "approver")
    else:
        ecu = without_version(api) if part_no is None else api.ecu(part_no)
        email = who
    if increased:
        api.session.add(MeasureItem(code="NEW", title="新", description="x", sort_order=999))
        api.session.flush()
    return ecu, email


NOT_PENDING = "承認待ちの版がありません"


def approve_refusal(who: str, part_no: str | None) -> tuple[int, str | None]:
    """承認できないときの（状態コード、理由）。
    200 でなければ何でもよい、にしない（500 を見逃さないため）。
    承認者でない役割・職務分離は 403（理由は見ない）。承認者には、承認待ちでない版は「承認待ちの版が
    ありません」、項目が増えた承認待ちの版は「未入力の項目があります」の 409（レビュー2回目）"""
    if who != A_APPROVER:
        return 403, None
    return 409, INCOMPLETE if part_no == PENDING else NOT_PENDING


CASES = [
    *[
        (email, part_no)
        for email in (A_EDITOR, A_APPROVER, A_ADMIN)
        for part_no in (PENDING, DRAFT, REJECTED, APPROVED_ONLY, None)
    ],
    (SUBMITTER, None),
    (SAVER, None),
]


@pytest.mark.parametrize("increased", [False, True], ids=["そろっている", INCREASED])
@pytest.mark.parametrize(("who", "part_no"), CASES)
def test_flags_agree_with_the_api(api: Api, who: str, part_no: str | None, increased: bool) -> None:
    """画面に返す2つの値と、実際に呼んだ結果が、役割・状態・項目の過不足の全部の組で一致する"""
    ecu, email = prepare(api, who, part_no, increased)
    can_approve, can_reject = flags(api, ecu, email)
    assert not (can_approve and not can_reject)
    ok = (who, part_no) == (A_APPROVER, PENDING)
    assert can_reject is ok
    assert can_approve is (ok and not increased)
    # 承認できないときは何も変わらないので、続けて差し戻しも呼べる
    if not can_approve:
        res = approve(api, ecu, email)
        code, detail = approve_refusal(who, part_no)
        assert res.status_code == code, res.text
        if detail is not None:
            assert res.json()["detail"] == detail
        assert (reject(api, ecu, email=email).status_code == 200) is can_reject
    else:
        assert approve(api, ecu, email).status_code == 200


def test_complete_pending_can_be_rejected(api: Api) -> None:
    """全項目がそろった承認待ちの版も差し戻せる（上の表では承認のほうを呼ぶため）"""
    ecu = api.ecu(PENDING)
    assert flags(api, ecu, A_APPROVER) == (True, True)
    assert reject(api, ecu).status_code == 200


@pytest.mark.parametrize("path", ["draft", "submit", "approve", "reject"])
def test_writing_responses_have_both_flags(api: Api, path: str) -> None:
    """保存・申請・承認・差し戻しの応答でも2つの値を返し、直後に同じ人が読んだ値と一致する。
    書いた人が承認・差し戻しできる版は応答に来ない（入力者は承認者でなく、承認・差し戻しのあとは
    承認待ちでない）ので、値はどれも False。
    True の組は上の表と test_reject_then_fill_then_approve で確かめる（レビュー2回目）"""
    ecu = api.ecu(DRAFT if path in ("draft", "submit") else PENDING)
    caller = A_EDITOR if path in ("draft", "submit") else A_APPROVER
    res = {
        "draft": lambda: api.put(draft_url(ecu), full_body(api.session, "done"), A_EDITOR),
        "submit": lambda: submit(api, ecu),
        "approve": lambda: approve(api, ecu),
        "reject": lambda: reject(api, ecu),
    }[path]()
    assert res.status_code == 200
    assert res.json()["can_approve"] is False and res.json()["can_reject"] is False
    assert "can_review" not in res.json()
    assert flags(api, ecu, caller) == (res.json()["can_approve"], res.json()["can_reject"])

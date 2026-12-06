"""承認済みの版を読む API と、前の版のコメントのテスト（docs/test-plans/SC3-17.md の B1〜B6）。

`GET /api/ecus/{id}/versions/{n}`：承認済みの版 n の中身（読むだけ）。
`GET /api/ecus/{id}/comments?version=<n>`：承認済みの版 n のコメント（読むだけ。未読の印なし）。
承認済みでない版・ない版・他社の ECU は、どれも同じ 404（中身も有無も分からない）。
権限の表の行（B1）は tests/permissions_table.py。

ダミーデータ（app/seed.py）の A 社の ECU：
  DMY-A001：承認済み v1 だけ／DMY-A002：承認済み v1＋承認待ち v2
  DMY-A003：承認済み v1（修正依頼1件）＋差し戻し v2／DMY-A004：下書き v1 だけ
"""

import pytest
from sqlalchemy import func, select

from app.models import Assessment, AssessmentEntry, AuditLog, CommentRead, Ecu
from tests.api_helpers import Api
from tests.test_api_comments import ask, comments_url
from tests.test_api_ecus import (
    A_APPROVER,
    A_EDITOR,
    APPROVED_ONLY,
    B_EDITOR,
    DRAFT,
    OEM_ADMIN,
    OEM_REVIEWER,
    PENDING,
    REJECTED,
    draft_url,
    full_body,
    snapshot,
)
from tests.test_api_workflow import approve, submit

NOT_FOUND = {"detail": "見つかりません"}
READERS = [A_EDITOR, A_APPROVER, OEM_REVIEWER, OEM_ADMIN]


def version_url(ecu: Ecu | int, n: object) -> str:
    return f"/api/ecus/{ecu if isinstance(ecu, int) else ecu.id}/versions/{n}"


def read_version(api: Api, ecu: Ecu, n: int, email: str = A_EDITOR) -> dict:
    res = api.get(version_url(ecu, n), email)
    assert res.status_code == 200, res.text
    return res.json()


def approve_new_version(api: Api, ecu: Ecu) -> None:
    """入力者が新しい版を全部「対応済み」で保存・申請し、承認者が承認する"""
    s = api.session
    assert (
        api.put(draft_url(ecu), full_body(s, "done", "新しい版の根拠"), A_EDITOR).status_code == 200
    )
    assert submit(api, ecu).status_code == 200
    assert approve(api, ecu).status_code == 200


# ---- B3 版の中身 ----


@pytest.mark.parametrize("email", READERS)
def test_approved_version_shows_its_contents(api: Api, email: str) -> None:
    s = api.session
    ecu = api.ecu(APPROVED_ONLY)
    body = read_version(api, ecu, 1, email)
    assert set(body) == {"version", "approved_at", "entries"}
    assert body["version"] == 1
    assert body["approved_at"] is not None
    v1 = s.scalars(
        select(Assessment).where(Assessment.ecu_id == ecu.id, Assessment.version == 1)
    ).one()
    stored = {
        e.item_id: (e.status, e.evidence)
        for e in s.scalars(select(AssessmentEntry).where(AssessmentEntry.assessment_id == v1.id))
    }
    got = {e["item_id"]: (e["status"], e["evidence"]) for e in body["entries"] if e["status"]}
    assert got == stored


def test_old_version_does_not_change_after_new_one_is_approved(api: Api) -> None:
    """守りの決まり4：承認済みの版は上書きしない。新しい版のあとも、前の版はそのまま読める"""
    ecu = api.ecu(PENDING)
    before = read_version(api, ecu, 1)
    assert approve(api, ecu).status_code == 200  # v2 を承認
    assert read_version(api, ecu, 1) == before
    v2 = read_version(api, ecu, 2)
    assert v2["version"] == 2


@pytest.mark.parametrize("email", [A_EDITOR, OEM_REVIEWER])
def test_approved_versions_are_listed(api: Api, email: str) -> None:
    ecu = api.ecu(PENDING)
    view = api.get(draft_url(ecu).replace("/draft", "/assessment"), A_EDITOR).json()
    assert view["approved_versions"] == [1]
    assert api.get(comments_url(ecu), email).json()["approved_versions"] == [1]
    assert approve(api, ecu).status_code == 200
    assert api.get(comments_url(ecu), email).json()["approved_versions"] == [1, 2]


# ---- B2 承認済みでない版は、ない版と同じ ----


@pytest.mark.parametrize(
    ("part_no", "n"),
    [(PENDING, 2), (REJECTED, 2), (DRAFT, 1), (APPROVED_ONLY, 2), (APPROVED_ONLY, 999)],
)
@pytest.mark.parametrize("email", [A_EDITOR, OEM_REVIEWER])
def test_not_approved_version_looks_the_same_as_missing(
    api: Api, part_no: str, n: int, email: str
) -> None:
    ecu = api.ecu(part_no)
    res = api.get(version_url(ecu, n), email)
    assert (res.status_code, res.json()) == (404, NOT_FOUND)
    res = api.get(f"{comments_url(ecu)}?version={n}", email)
    assert (res.status_code, res.json()) == (404, NOT_FOUND)


@pytest.mark.parametrize("value", ["0", "-1", str(2**63), "abc", "1.5", "true"])
def test_bad_version_number_is_422(api: Api, value: str) -> None:
    ecu = api.ecu(APPROVED_ONLY)
    assert api.get(version_url(ecu, value), A_EDITOR).status_code == 422
    assert api.get(f"{comments_url(ecu)}?version={value}", A_EDITOR).status_code == 422


def test_other_company_cannot_read_old_comments(api: Api) -> None:
    """守りの決まり7：他社の ECU の前の版のコメントは、ない ECU と同じ 404"""
    ecu = api.ecu(REJECTED)
    res = api.get(f"{comments_url(ecu)}?version=1", B_EDITOR)
    assert (res.status_code, res.json()) == (404, NOT_FOUND)
    res = api.get(f"{comments_url(999_999)}?version=1", B_EDITOR)
    assert (res.status_code, res.json()) == (404, NOT_FOUND)


# ---- B4 前の版のコメント ----


def test_old_change_request_is_readable_after_new_version(api: Api) -> None:
    """v2 の承認のあとも、v1 の修正依頼の理由を読める。最新（既定）は v2 で空"""
    ecu = api.ecu(REJECTED)
    v1_threads = api.get(comments_url(ecu), A_EDITOR).json()["threads"]
    assert [t["kind"] for t in v1_threads] == ["change_request"]
    approve_new_version(api, ecu)
    latest = api.get(comments_url(ecu), A_EDITOR).json()
    assert (latest["version"], latest["threads"]) == (2, [])
    for email in (A_EDITOR, OEM_REVIEWER):
        old = api.get(f"{comments_url(ecu)}?version=1", email).json()
        assert old["version"] == 1
        assert [(t["kind"], t["body"]) for t in old["threads"]] == [
            (t["kind"], t["body"]) for t in v1_threads
        ]


def test_old_version_comments_are_never_unread_and_reading_marks_nothing(api: Api) -> None:
    """未読は最新の版だけ（決めたこと L）。前の版を読んでも既読は増えない"""
    s = api.session
    ecu = api.ecu(REJECTED)
    approve_new_version(api, ecu)
    reads = s.scalar(select(func.count()).select_from(CommentRead))
    old = api.get(f"{comments_url(ecu)}?version=1", A_APPROVER).json()
    assert old["threads"]
    assert all(not c["unread"] for t in old["threads"] for c in (t, *t["answers"]))
    s.expire_all()
    assert s.scalar(select(func.count()).select_from(CommentRead)) == reads


def test_cannot_ask_about_old_version(api: Api) -> None:
    """B5：書く API は最新の承認済みの版だけ（変えていないことの確かめ）"""
    ecu = api.ecu(PENDING)
    assert approve(api, ecu).status_code == 200
    assert ask(api, ecu, version=1).status_code == 409


# ---- B6 読むだけ ----


def test_reading_versions_changes_nothing(api: Api) -> None:
    s = api.session
    ecu = api.ecu(REJECTED)
    before = snapshot(s), s.scalar(select(func.count()).select_from(AuditLog))
    read_version(api, ecu, 1)
    api.get(f"{comments_url(ecu)}?version=1", OEM_REVIEWER)
    api.get(version_url(ecu, 2), A_EDITOR)
    s.expire_all()
    assert (snapshot(s), s.scalar(select(func.count()).select_from(AuditLog))) == before

"""コメント（質問・回答）と未読の API のテスト（docs/test-plans/SC3-15.md の項目4〜8）。

ダミーデータ（app/seed.py）の A 社の ECU：
  DMY-A001：承認済みだけ（コメントなし）
  DMY-A002：承認済み（質問1件・回答1件。どちらも相手が既読）＋承認待ち
  DMY-A003：承認済み（修正依頼1件。A 社の入力者だけ既読）＋差し戻し
  DMY-A004：下書きだけ
権限の表（tests/permissions_table.py）の行は、実装と同じ PR で足す。
"""

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import Assessment, AuditLog, Comment, CommentRead, Ecu, MeasureItem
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
    OEM_ADMIN,
    OEM_REVIEWER,
    PENDING,
    REJECTED,
    snapshot,
)
from tests.test_api_workflow import approve, matrix_row
from tests.test_constraints import INVISIBLE

TEXT = "試験の結果の資料はどれですか"
NOT_FOUND = {"detail": "見つかりません"}
NO_APPROVED = "承認済みの版がありません"
A_AND_OEM = [A_EDITOR, A_APPROVER, A_ADMIN, OEM_ADMIN, OEM_REVIEWER]


def comments_url(ecu: Ecu | int) -> str:
    return f"/api/ecus/{ecu if isinstance(ecu, int) else ecu.id}/comments"


def ask(api: Api, ecu: Ecu | int, email: str = OEM_REVIEWER, **fields: object):
    return api.post(
        comments_url(ecu), {"kind": "question", "body": TEXT, "version": 1} | fields, email
    )


def answer(api: Api, ecu: Ecu | int, parent_id: int, email: str = A_APPROVER, **fields: object):
    body = {"kind": "answer", "parent_id": parent_id, "body": "設計書の3章です"} | fields
    return api.post(comments_url(ecu), body, email)


def mark_read(api: Api, ecu: Ecu | int, email: str, up_to_id: object = 2**63 - 1):
    return api.post(f"{comments_url(ecu)}/read", {"up_to_id": up_to_id}, email)


def threads(api: Api, ecu: Ecu, email: str) -> list[dict]:
    res = api.get(comments_url(ecu), email)
    assert res.status_code == 200, res.text
    return res.json()["threads"]


def flat(api: Api, ecu: Ecu, email: str) -> list[dict]:
    """スレッドの先頭と回答を、1列に並べる"""
    return [c for t in threads(api, ecu, email) for c in (t, *t["answers"])]


def unread_in_list(api: Api, ecu: Ecu, email: str) -> int:
    rows = api.get("/api/ecus", email).json()
    return next(r for r in rows if r["id"] == ecu.id)["unread_count"]


def seeded(s: Session, ecu: Ecu, kind: str) -> Comment:
    return s.scalars(
        select(Comment).join(Assessment).where(Assessment.ecu_id == ecu.id, Comment.kind == kind)
    ).one()


def seeded_questions(s: Session, ecu: Ecu) -> list[int]:
    return list(
        s.scalars(
            select(Comment.id)
            .join(Assessment)
            .where(Assessment.ecu_id == ecu.id, Comment.kind == "question")
            .order_by(Comment.id)
        )
    )


def approved_id(s: Session, ecu: Ecu) -> int:
    found = s.scalars(
        select(Assessment.id)
        .where(Assessment.ecu_id == ecu.id, Assessment.status == "approved")
        .order_by(Assessment.version.desc())
    ).first()
    assert found is not None
    return found


# ---- 項目4 質問 ----


@pytest.mark.parametrize("per_item", [False, True])
def test_reviewer_can_ask_about_ecu_or_item(api: Api, per_item: bool) -> None:
    ecu = api.ecu(APPROVED_ONLY)
    item = api.session.scalars(select(MeasureItem.id).order_by(MeasureItem.sort_order)).first()
    res = ask(api, ecu, item_id=item) if per_item else ask(api, ecu)
    assert res.status_code == 200, res.text

    api.session.expire_all()
    c = api.session.get(Comment, res.json()["id"])
    assert c is not None
    assert (c.kind, c.body, c.parent_id) == ("question", TEXT, None)
    assert c.item_id == (item if per_item else None)
    assert c.author_id == api.user(OEM_REVIEWER).id
    assert c.assessment_id == approved_id(api.session, ecu)
    # サプライヤの全員から読める
    for email in (A_EDITOR, A_APPROVER, A_ADMIN):
        assert [t["body"] for t in threads(api, ecu, email)] == [TEXT]


@pytest.mark.parametrize("email", [A_EDITOR, A_APPROVER, A_ADMIN, OEM_ADMIN])
def test_only_reviewer_can_ask(api: Api, email: str) -> None:
    before = snapshot(api.session)
    assert ask(api, api.ecu(APPROVED_ONLY), email).status_code == 403
    assert snapshot(api.session) == before


def test_question_does_not_change_review_status(api: Api) -> None:
    ecu = api.ecu(APPROVED_ONLY)
    before = matrix_row(api, ecu)["review_status"]
    assert ask(api, ecu).status_code == 200
    assert matrix_row(api, ecu)["review_status"] == before == "unreviewed"


def test_question_goes_to_approved_version_not_open_one(api: Api) -> None:
    """作業中の版がある ECU でも、質問は承認済みの版に付く（決めたこと1）"""
    ecu = api.ecu(PENDING)
    res = ask(api, ecu)
    assert res.status_code == 200, res.text
    c = api.session.get(Comment, res.json()["id"])
    assert c is not None and c.assessment_id == approved_id(api.session, ecu)


def test_ask_without_approved_version_is_409(api: Api) -> None:
    before = snapshot(api.session)
    res = ask(api, api.ecu(DRAFT))
    assert (res.status_code, res.json()["detail"]) == (409, NO_APPROVED)
    assert snapshot(api.session) == before


BAD_BODIES = {
    "なし": None,
    "空": "",
    "空白だけ": " 　\n",
    "見えない文字だけ": INVISIBLE[0],
    "長すぎる": "あ" * 2001,
    "NUL": "a\x00b",
}


@pytest.mark.parametrize("case", BAD_BODIES)
@pytest.mark.parametrize("kind", ["question", "answer"])
def test_bad_comment_body_is_422(api: Api, case: str, kind: str) -> None:
    ecu = api.ecu(PENDING)
    parent = seeded(api.session, ecu, "question").id
    before = snapshot(api.session)
    if kind == "question":
        res = ask(api, ecu, body=BAD_BODIES[case])
    else:
        res = answer(api, ecu, parent, body=BAD_BODIES[case])
    assert res.status_code == 422, res.text
    assert snapshot(api.session) == before


def test_body_of_exactly_2000_chars_is_ok(api: Api) -> None:
    assert ask(api, api.ecu(APPROVED_ONLY), body="あ" * 2000).status_code == 200


def test_unknown_item_is_422(api: Api) -> None:
    before = snapshot(api.session)
    assert ask(api, api.ecu(APPROVED_ONLY), item_id=999_999).status_code == 422
    assert snapshot(api.session) == before


@pytest.mark.parametrize(
    "extra",
    [{"kind": "change_request"}, {"author_id": 1}, {"assessment_id": 1}, {"parent_id": 1}],
    ids=lambda e: next(iter(e)),
)
def test_question_rejects_other_kinds_and_extra_fields(api: Api, extra: dict) -> None:
    """修正依頼は確認の API だけ。書く人・版は、本文では決められない"""
    before = snapshot(api.session)
    assert ask(api, api.ecu(APPROVED_ONLY), **extra).status_code == 422
    assert snapshot(api.session) == before


@pytest.mark.parametrize(
    ("version", "detail"),
    [(1, "新しい版が承認されました。見直してください"), (3, "その版はまだ承認されていません")],
)
def test_question_about_version_not_seen_is_409(api: Api, version: int, detail: str) -> None:
    """見ている間に新しい版が承認されたら、見ていない版に質問を付けない（確認の API と同じ）"""
    ecu = api.ecu(PENDING)
    assert approve(api, ecu).status_code == 200  # 最新の承認済みは v2
    before = snapshot(api.session)
    res = ask(api, ecu, version=version)
    assert (res.status_code, res.json()["detail"]) == (409, detail)
    assert snapshot(api.session) == before


@pytest.mark.parametrize("field", ["item_id", "parent_id"])
def test_too_big_numbers_are_422(api: Api, field: str) -> None:
    """BIGINT を超える番号で 500 にならない"""
    ecu = api.ecu(PENDING)
    too_big = 2**63
    if field == "item_id":
        assert ask(api, ecu, item_id=too_big).status_code == 422
    else:
        assert answer(api, ecu, too_big).status_code == 422
    assert mark_read(api, ecu, A_EDITOR, too_big).status_code == 422


@pytest.mark.parametrize("step", ["flush", "commit"])
@pytest.mark.postgres_only(reason="PostgreSQL の session の flush・commit を差し替える")
def test_db_constraint_error_is_409_and_changes_nothing(
    api: Api, monkeypatch: pytest.MonkeyPatch, step: str
) -> None:
    from sqlalchemy.exc import IntegrityError

    s = api.session
    original_flush = s.flush

    def flush(*args, **kwargs):
        if any(isinstance(o, Comment) for o in s.new):
            raise IntegrityError("INSERT", {}, Exception("conflict"))
        return original_flush(*args, **kwargs)

    def commit() -> None:
        raise IntegrityError("COMMIT", {}, Exception("conflict"))

    before = snapshot(s)
    monkeypatch.setattr(s, step, flush if step == "flush" else commit)
    res = ask(api, api.ecu(APPROVED_ONLY))
    monkeypatch.undo()
    assert res.status_code == 409, res.text
    assert snapshot(s) == before


# ---- 項目5 回答 ----


def test_approver_can_answer_question(api: Api) -> None:
    ecu = api.ecu(PENDING)
    question = seeded(api.session, ecu, "question")
    question_id, item_id = question.id, question.item_id
    res = answer(api, ecu, question_id)
    assert res.status_code == 200, res.text
    api.session.expire_all()
    c = api.session.get(Comment, res.json()["id"])
    assert c is not None
    assert (c.kind, c.parent_id, c.item_id) == ("answer", question_id, item_id)
    assert c.author_id == api.user(A_APPROVER).id
    # メーカーからは、質問のスレッドの下に見える
    thread = next(t for t in threads(api, ecu, OEM_REVIEWER) if t["id"] == question_id)
    assert c.id in [a["id"] for a in thread["answers"]]


@pytest.mark.parametrize("email", [A_EDITOR, A_ADMIN, OEM_ADMIN, OEM_REVIEWER])
def test_only_approver_can_answer(api: Api, email: str) -> None:
    ecu = api.ecu(PENDING)
    parent = seeded(api.session, ecu, "question").id
    before = snapshot(api.session)
    assert answer(api, ecu, parent, email).status_code == 403
    assert snapshot(api.session) == before


def bad_parent(api: Api, case: str) -> tuple[Ecu, int]:
    s = api.session
    pending, rejected = api.ecu(PENDING), api.ecu(REJECTED)
    if case == "回答":
        return pending, seeded(s, pending, "answer").id
    if case == "修正依頼":
        return rejected, seeded(s, rejected, "change_request").id
    if case == "同じ会社の別の ECU の質問":
        return rejected, seeded(s, pending, "question").id
    if case == "他社の ECU の質問":
        return pending, seeded(s, api.ecu("DMY-B002"), "question").id
    assert case == "存在しない番号"
    return pending, (s.scalar(select(func.max(Comment.id))) or 0) + 1000


BAD_PARENTS = [
    "回答",
    "修正依頼",
    "同じ会社の別の ECU の質問",
    "他社の ECU の質問",
    "存在しない番号",
]


@pytest.mark.parametrize("case", BAD_PARENTS)
def test_answer_needs_question_of_same_version(api: Api, case: str) -> None:
    ecu, parent = bad_parent(api, case)
    before = snapshot(api.session)
    res = answer(api, ecu, parent)
    assert res.status_code == 422, res.text
    assert snapshot(api.session) == before


def test_answer_to_question_of_old_version_is_409(api: Api) -> None:
    """回答を書いている間に新しい版が承認されたら、質問のときと同じ理由を返す"""
    ecu = api.ecu(PENDING)
    parent = seeded(api.session, ecu, "question").id
    assert approve(api, ecu).status_code == 200  # v2 が承認され、v1 は前の版になる
    before = snapshot(api.session)
    res = answer(api, ecu, parent)
    assert (res.status_code, res.json()["detail"]) == (
        409,
        "新しい版が承認されました。見直してください",
    )
    assert snapshot(api.session) == before


def test_foreign_parent_looks_the_same_as_missing(api: Api) -> None:
    """他社のコメントの番号を親に指定しても、存在しない番号と同じ応答（存在が漏れない）"""
    ecu, foreign = bad_parent(api, "他社の ECU の質問")
    _, missing = bad_parent(api, "存在しない番号")
    other, none = answer(api, ecu, foreign), answer(api, ecu, missing)
    assert other.status_code == none.status_code == 422
    assert other.content == none.content


@pytest.mark.parametrize(
    "field", ["item_id", "author_id", "assessment_id", "version", "company_id"]
)
def test_extra_field_in_answer_is_422(api: Api, field: str) -> None:
    """回答の書く人・版・対策項目は、本文では決められない"""
    ecu = api.ecu(PENDING)
    parent = seeded(api.session, ecu, "question").id
    before = snapshot(api.session)
    assert answer(api, ecu, parent, **{field: 1}).status_code == 422
    assert snapshot(api.session) == before


@pytest.mark.parametrize("path", ["comments", "review"])
def test_unknown_kind_is_not_echoed(api: Api, path: str) -> None:
    """送られた種類の値を、422 の応答に返さない"""
    ecu = api.ecu(APPROVED_ONLY)
    marker = "evil<script>"
    if path == "comments":
        res = ask(api, ecu, kind=marker)
    else:
        res = api.post(
            f"/api/matrix/ecus/{ecu.id}/review", {"result": marker, "version": 1}, OEM_REVIEWER
        )
    assert res.status_code == 422
    assert "evil" not in res.text


# ---- 項目6 他社のコメントは読めない ----


@pytest.mark.parametrize("email", [B_EDITOR, B_APPROVER, B_ADMIN])
@pytest.mark.parametrize("part_no", [APPROVED_ONLY, PENDING, REJECTED, DRAFT])
def test_other_company_cannot_reach_comments(api: Api, email: str, part_no: str) -> None:
    ecu = api.ecu(part_no)
    # 前提：承認済みの版がある ECU では本当に質問ができている（下書きだけの ECU では 409）
    asked = ask(api, ecu, body="A社だけの質問")
    assert asked.status_code == (409 if part_no == DRAFT else 200)
    before = snapshot(api.session)
    for target in (ecu.id, NO_SUCH_ECU):
        for res in (
            api.get(comments_url(target), email),
            ask(api, target, email),
            answer(api, target, 1, email),
            mark_read(api, target, email),
        ):
            assert (res.status_code, res.json()) == (404, NOT_FOUND)
            assert "A社だけの質問" not in res.text
    assert snapshot(api.session) == before


def test_bad_body_from_other_company_is_404_not_422(api: Api) -> None:
    res = ask(api, api.ecu(PENDING), B_APPROVER, body="")
    assert (res.status_code, res.json()) == (404, NOT_FOUND)


@pytest.mark.parametrize("email", [A_EDITOR, A_ADMIN, OEM_ADMIN])
def test_wrong_role_with_bad_body_is_403_before_422(api: Api, email: str) -> None:
    """質問も回答もできない役割には、本文の形を調べる前に 403"""
    assert ask(api, api.ecu(APPROVED_ONLY), email, body="").status_code == 403


def test_missing_ecu_is_404_for_oem(api: Api) -> None:
    for res in (
        api.get(comments_url(NO_SUCH_ECU), OEM_REVIEWER),
        ask(api, NO_SUCH_ECU),
        mark_read(api, NO_SUCH_ECU, OEM_REVIEWER),
    ):
        assert (res.status_code, res.json()) == (404, NOT_FOUND)


@pytest.mark.parametrize("email", [A_EDITOR, B_EDITOR])
def test_comments_of_own_ecu_never_include_other_ecus(api: Api, email: str) -> None:
    """自社の各 ECU の応答に、ほかの ECU のコメントが1件も混ざらない"""
    s = api.session
    company = api.user(email).company_id
    total = 0
    for ecu in s.scalars(select(Ecu).where(Ecu.supplier_id == company)).all():
        for c in flat(api, ecu, email):
            row = s.get(Comment, c["id"])
            assert row is not None
            owner = s.get(Assessment, row.assessment_id)
            assert owner is not None and owner.ecu_id == ecu.id
            total += 1
    assert total > 0


def test_comments_do_not_expose_personal_data(api: Api) -> None:
    """書いた人は会社の名前だけ。メールアドレス・利用者の番号は返さない"""
    ecu = api.ecu(PENDING)
    res = api.get(comments_url(ecu), A_EDITOR)
    assert "@" not in res.text
    expected = {
        "id",
        "kind",
        "item_id",
        "body",
        "company_name",
        "created_at",
        "unread",
    }
    for t in res.json()["threads"]:
        assert set(t) == expected | {"answers"}
        for a in t["answers"]:
            assert set(a) == expected


@pytest.mark.parametrize("email", A_AND_OEM)
def test_no_approved_version_has_no_threads(api: Api, email: str) -> None:
    ecu = api.ecu(DRAFT)
    res = api.get(comments_url(ecu), email)
    assert res.status_code == 200
    assert res.json() == {
        "ecu_name": ecu.name,
        "part_no": ecu.part_no,
        "version": None,
        "items": [],
        "threads": [],
        "approved_versions": [],
    }


@pytest.mark.parametrize("email", A_AND_OEM)
def test_comments_tell_which_ecu(api: Api, email: str) -> None:
    """別の ECU を開いたまま質問しないように、どの ECU かを返す。欄はこれだけ
    （approved_versions は SC3-17 B で足した、承認済みの版の番号だけ）"""
    ecu = api.ecu(APPROVED_ONLY)
    body = api.get(comments_url(ecu), email).json()
    assert set(body) == {
        "ecu_name",
        "part_no",
        "version",
        "items",
        "threads",
        "approved_versions",
    }
    assert body["approved_versions"] == [1]
    assert (body["ecu_name"], body["part_no"]) == (ecu.name, ecu.part_no)


@pytest.mark.parametrize("email", A_AND_OEM)
def test_comments_come_with_items_in_order(api: Api, email: str) -> None:
    """質問の対象を選び、名前を出すための対策項目。番号・コード・名前だけを、並び順で返す"""
    res = api.get(comments_url(api.ecu(APPROVED_ONLY)), email)
    items = api.session.scalars(
        select(MeasureItem).order_by(MeasureItem.sort_order, MeasureItem.id)
    ).all()
    assert len(items) > 1
    assert res.json()["items"] == [{"id": m.id, "code": m.code, "title": m.title} for m in items]


def test_comments_stay_with_their_version(api: Api) -> None:
    """新しい版が承認されたら、その版のコメントだけを見せる（前の版のコメントは DB に残る）"""
    ecu = api.ecu(PENDING)
    old = seeded(api.session, ecu, "question").id
    assert approve(api, ecu).status_code == 200
    res = api.get(comments_url(ecu), OEM_REVIEWER)
    assert (res.json()["version"], res.json()["threads"]) == (2, [])
    assert api.session.get(Comment, old) is not None


# ---- 項目7 未読 ----


def test_unread_counts_only_latest_approved_version(api: Api) -> None:
    """前の版のコメントは、読めないので未読にも数えない（読めないまま件数だけ残らない）"""
    ecu = api.ecu(PENDING)
    assert ask(api, ecu).status_code == 200
    assert unread_in_list(api, ecu, A_EDITOR) >= 1
    question = seeded_questions(api.session, ecu)[0]
    assert answer(api, ecu, question).status_code == 200
    assert matrix_row(api, ecu)["unread_count"] == 1
    assert approve(api, ecu).status_code == 200  # 最新の承認済みは v2（コメントなし）
    assert unread_in_list(api, ecu, A_EDITOR) == 0
    assert matrix_row(api, ecu)["unread_count"] == 0
    assert mark_read(api, ecu, A_EDITOR).json() == {"unread_count": 0}


@pytest.mark.postgres_only(reason="PostgreSQL に送った SQL 文の数と大きさを数える")
def test_mark_read_is_one_statement_for_many_comments(api: Api) -> None:
    """件数に比例して大きくなる文を作らない（1文の値の上限に当たって 500 にならない）"""
    from sqlalchemy import event

    ecu = api.ecu(APPROVED_ONLY)
    for _ in range(30):
        assert ask(api, ecu).status_code == 200
    sizes: list[int] = []

    def record(_conn, _cursor, statement, parameters, _context, many):  # noqa: ANN001, ANN202
        if "INSERT INTO comment_reads" in statement:
            sizes.append(len(parameters) * (len(parameters[0]) if many else 1))

    connection = api.session.connection()
    event.listen(connection, "before_cursor_execute", record)
    try:
        res = mark_read(api, ecu, A_EDITOR)
    finally:
        event.remove(connection, "before_cursor_execute", record)
    assert res.json() == {"unread_count": 0}
    assert len(sizes) == 1 and sizes[0] < 10


@pytest.mark.parametrize("where", ["kind", "field_name", "body"])
def test_lone_surrogate_is_422_not_500(api: Api, where: str) -> None:
    """UTF-8 にできない文字が、値・欄の名前のどこにあっても 500 にならない"""
    raw = {
        "kind": '{"kind":"\\ud800","body":"x","version":1}',
        "field_name": '{"kind":"question","body":"x","version":1,"\\ud800":1}',
        "body": '{"kind":"question","body":"a\\ud800","version":1}',
    }[where]
    res = api.client.post(
        comments_url(api.ecu(APPROVED_ONLY)),
        content=raw,
        headers=api.headers(OEM_REVIEWER) | {"Content-Type": "application/json"},
    )
    assert res.status_code == 422, res.text


def test_own_comment_is_read_and_others_is_unread(api: Api) -> None:
    ecu = api.ecu(APPROVED_ONLY)
    assert ask(api, ecu).status_code == 200
    assert [t["unread"] for t in threads(api, ecu, OEM_REVIEWER)] == [False]
    for email in (A_EDITOR, A_APPROVER, A_ADMIN):
        assert [t["unread"] for t in threads(api, ecu, email)] == [True]
        assert unread_in_list(api, ecu, email) == 1
    assert matrix_row(api, ecu)["unread_count"] == 0


def test_colleague_comment_is_unread_too(api: Api) -> None:
    """未読は「自分以外が書いたもの」。同じ会社の承認者の回答も、入力者には未読で届く"""
    ecu = api.ecu(PENDING)
    before = unread_in_list(api, ecu, A_EDITOR)
    assert answer(api, ecu, seeded(api.session, ecu, "question").id).status_code == 200
    assert unread_in_list(api, ecu, A_EDITOR) == before + 1
    assert unread_in_list(api, ecu, A_APPROVER) == 0


def test_read_is_per_person(api: Api) -> None:
    ecu = api.ecu(APPROVED_ONLY)
    assert ask(api, ecu).status_code == 200
    assert mark_read(api, ecu, A_EDITOR).status_code == 200
    assert unread_in_list(api, ecu, A_EDITOR) == 0
    assert unread_in_list(api, ecu, A_APPROVER) == 1


def test_mark_read_twice_is_ok_and_keeps_one_row(api: Api) -> None:
    ecu = api.ecu(APPROVED_ONLY)
    cid = ask(api, ecu).json()["id"]
    for _ in range(2):
        assert mark_read(api, ecu, A_EDITOR).status_code == 200
    api.session.expire_all()
    rows = api.session.scalar(
        select(func.count()).select_from(CommentRead).where(CommentRead.comment_id == cid)
    )
    assert rows == 1


def test_getting_comments_does_not_mark_read(api: Api) -> None:
    """読むだけの API（GET）は DB を変えない。既読にするのは read の API だけ"""
    ecu = api.ecu(REJECTED)
    before = snapshot(api.session)
    threads(api, ecu, A_APPROVER)
    assert snapshot(api.session) == before


def test_mark_read_covers_only_this_ecu(api: Api) -> None:
    one, other = api.ecu(APPROVED_ONLY), api.ecu(REJECTED)
    assert ask(api, one).status_code == 200
    assert unread_in_list(api, other, A_APPROVER) == 1
    assert mark_read(api, one, A_APPROVER).status_code == 200
    assert unread_in_list(api, other, A_APPROVER) == 1


def test_comment_after_seen_one_stays_unread(api: Api) -> None:
    """画面で見た番号までだけを既読にする（見たあとに届いた質問を、読んだことにしない）"""
    ecu = api.ecu(APPROVED_ONLY)
    seen = ask(api, ecu).json()["id"]
    later = ask(api, ecu, body="あとから届いた質問").json()["id"]
    res = mark_read(api, ecu, A_EDITOR, seen)
    assert (res.status_code, res.json()) == (200, {"unread_count": 1})
    assert {t["id"]: t["unread"] for t in threads(api, ecu, A_EDITOR)} == {
        seen: False,
        later: True,
    }


def test_list_shows_review_status_of_approved_version(api: Api) -> None:
    """自社 ECU 一覧に、承認済みの版の確認状況（修正依頼中など）を出す"""
    rows = {r["part_no"]: r["review_status"] for r in api.get("/api/ecus", A_EDITOR).json()}
    assert rows[APPROVED_ONLY] == "unreviewed"
    assert rows[PENDING] == "confirmed"
    assert rows[REJECTED] == "change_requested"
    assert rows[DRAFT] is None


def test_answer_is_unread_for_oem_in_matrix(api: Api) -> None:
    ecu = api.ecu(PENDING)
    question = seeded(api.session, ecu, "question").id
    assert matrix_row(api, ecu)["unread_count"] == 0
    assert answer(api, ecu, question).status_code == 200
    assert matrix_row(api, ecu)["unread_count"] == 1
    assert mark_read(api, ecu, OEM_REVIEWER).status_code == 200
    assert matrix_row(api, ecu)["unread_count"] == 0


# ---- 項目8 監査ログ ----


def last_log(s: Session) -> AuditLog:
    s.expire_all()
    return s.scalars(select(AuditLog).order_by(AuditLog.id.desc()).limit(1)).one()


def test_comment_audit_log_without_body(api: Api) -> None:
    """質問・回答は、コメントの番号で残る（ダミーデータと同じ名前）。本文は入れない"""
    ecu = api.ecu(PENDING)
    question = ask(api, ecu).json()["id"]
    log = last_log(api.session)
    assert (log.action, log.target) == ("comment_question", f"comment:{question}")
    assert log.user_id == api.user(OEM_REVIEWER).id
    reply = answer(api, ecu, question).json()["id"]
    log = last_log(api.session)
    assert (log.action, log.target) == ("comment_answer", f"comment:{reply}")
    assert log.user_id == api.user(A_APPROVER).id
    for row in api.session.scalars(select(AuditLog)):
        assert TEXT not in row.target and TEXT not in row.action

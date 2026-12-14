"""承認・差し戻し・メーカーの確認を同時に送っても、1つだけが通る（SC3-55）。

- PostgreSQL：ECU と版の行を先に押さえ、2つの要求がどちらも待つ形になってから放す。ロックを
  外した実装でも、書き込みの所で待つので、「2つとも通る」という本当の壊れ方で落ちる
- DynamoDB：1つ目の要求が確定する直前に、2つ目の要求を最後まで進める
テストの一覧：docs/test-plans/SC3-55.md
"""

import threading
from collections.abc import Callable
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import HTTPException
from sqlalchemy import Engine, func, select, text
from sqlalchemy.orm import Session, sessionmaker

from app.api import ecus, matrix
from app.dynamo_repository import DynamoRepository
from app.models import Assessment, AuditLog, Comment, User
from app.schemas import ChangeRequestIn, ConfirmIn, RejectIn
from tests.api_helpers import sql_api
from tests.test_api_users import client_on, concurrent_engine, wait_for_lock_waiters  # noqa: F401

REASONS = ["1人目の理由", "2人目の理由"]


def second_user(s: Session, like: User) -> User:
    """同じ会社・同じ役割の2人目"""
    email = f"second-{like.role}-{like.company_id}@example.com"
    found = s.scalars(select(User).where(User.email == email)).one_or_none()
    if found is None:
        found = User(company_id=like.company_id, email=email, password_hash="!", role=like.role)
        s.add(found)
        s.flush()
    return found


def counts(s: Session, version: int) -> dict[str, int]:
    """版の監査ログ（操作ごと）と、修正依頼のコメントの数"""
    rows = s.execute(
        select(AuditLog.action, func.count())
        .where(AuditLog.target == f"assessment:{version}")
        .group_by(AuditLog.action)
    )
    comments = select(func.count()).select_from(Comment)
    comments = comments.where(Comment.assessment_id == version, Comment.kind == "change_request")
    return {action: n for action, n in rows} | {"comments": s.scalar(comments) or 0}


def send_both(
    eng: Engine, ecu_id: int, version: int, users: list[int], requests: list[tuple[str, Any]]
) -> int:
    """2人が同時に送る。片方が 200、もう片方が 409 になることを確かめ、通った方の番号を返す"""
    client, maker = client_on(eng), sessionmaker(eng)
    with maker() as s:
        api = sql_api(client, s)
        headers = [api.headers_for(s.get(User, u)) for u in users]  # type: ignore[arg-type]
    results: dict[int, int] = {}

    def run(n: int) -> None:
        path, body = requests[n]
        results[n] = client.post(path, json=body, headers=headers[n]).status_code

    threads = [threading.Thread(target=run, args=(n,)) for n in (0, 1)]
    with eng.connect() as holder:
        holder.execute(text("SELECT 1 FROM ecus WHERE id = :i FOR UPDATE"), {"i": ecu_id})
        holder.execute(text("SELECT 1 FROM assessments WHERE id = :i FOR UPDATE"), {"i": version})
        for t in threads:
            t.start()
        wait_for_lock_waiters(eng, 2)
        holder.rollback()
    for t in threads:
        t.join(timeout=30)
    assert sorted(results.values()) == [200, 409], results
    return next(n for n, status in results.items() if status == 200)


@pytest.mark.parametrize(
    "actions", [("approve", "approve"), ("reject", "reject"), ("approve", "reject")]
)
def test_承認と差し戻しは1つだけが通る(
    concurrent_engine: Engine,  # noqa: F811
    actions: tuple[str, str],
) -> None:
    maker = sessionmaker(concurrent_engine)
    with maker() as s:
        # 承認待ちの版を1つ使う（ダミーデータの中に3つ以上ある。1回の確かめで1つ使い切る）
        version = s.scalars(
            select(Assessment).where(Assessment.status == "pending").order_by(Assessment.id)
        ).first()
        assert version is not None
        submitter = s.get(User, version.submitted_by)
        assert submitter is not None
        approver = s.scalars(
            select(User).where(User.company_id == submitter.company_id, User.role == "approver")
        ).first()
        assert approver is not None
        users = [approver.id, second_user(s, approver).id]
        s.commit()
        version_id, ecu_id = version.id, version.ecu_id
        before = counts(s, version_id)

    bodies = {"approve": lambda n: None, "reject": lambda n: {"reason": REASONS[n]}}
    requests = [(f"/api/ecus/{ecu_id}/{a}", bodies[a](n)) for n, a in enumerate(actions)]
    won = send_both(concurrent_engine, ecu_id, version_id, users, requests)

    with maker() as s:
        after = s.get(Assessment, version_id)
        assert after is not None
        if actions[won] == "approve":
            assert (after.status, after.approved_by) == ("approved", users[won])
        else:
            assert (after.status, after.reject_reason) == ("rejected", REASONS[won])
        # 監査ログは、通った操作の1行だけが増える
        expected = before | {actions[won]: before.get(actions[won], 0) + 1}
        assert counts(s, version_id) == expected


CONFIRM, CHANGE = "confirmed", "change_requested"


@pytest.mark.parametrize("results", [(CONFIRM, CONFIRM), (CHANGE, CHANGE), (CONFIRM, CHANGE)])
def test_メーカーの確認は1つだけが通る(
    concurrent_engine: Engine,  # noqa: F811
    results: tuple[str, str],
) -> None:
    maker = sessionmaker(concurrent_engine)
    with maker() as s:
        # 最新の承認済みの版を、未確認に戻して使う
        version = s.scalars(
            select(Assessment)
            .where(Assessment.status == "approved")
            .order_by(Assessment.ecu_id, Assessment.version.desc())
        ).first()
        assert version is not None
        version.review_status, version.reviewed_by, version.reviewed_at = "unreviewed", None, None
        reviewer = s.scalars(select(User).where(User.role == "reviewer")).first()
        assert reviewer is not None
        users = [reviewer.id, second_user(s, reviewer).id]
        s.commit()
        version_id, ecu_id, number = version.id, version.ecu_id, version.version
        before = counts(s, version_id)

    requests = [
        (
            f"/api/matrix/ecus/{ecu_id}/review",
            {"result": r, "version": number} | ({"reason": REASONS[n]} if r == CHANGE else {}),
        )
        for n, r in enumerate(results)
    ]
    won = send_both(concurrent_engine, ecu_id, version_id, users, requests)

    with maker() as s:
        after = s.get(Assessment, version_id)
        assert after is not None
        assert (after.review_status, after.reviewed_by) == (results[won], users[won])
        action = {CONFIRM: "confirm", CHANGE: "request_change"}[results[won]]
        expected = before | {action: before.get(action, 0) + 1}
        if results[won] == CHANGE:  # 修正依頼のコメントは、通った人の理由の1件だけ
            expected["comments"] += 1
            newest = s.scalars(
                select(Comment.body)
                .where(Comment.assessment_id == version_id, Comment.kind == "change_request")
                .order_by(Comment.id.desc())
            ).first()
            assert newest == REASONS[won]
        assert counts(s, version_id) == expected


# ---- DynamoDB ----


class Overtaken(DynamoRepository):
    """確定する直前に、ほかの要求（overtake）を最後まで進める"""

    overtake: Callable[[], None] | None = None

    def commit(self) -> None:
        run, self.overtake = self.overtake, None
        if run is not None:
            run()
        super().commit()


def dynamo_version(dynamo_tables, status: str) -> tuple[int, int, list[int]]:
    """ECU 1件と、承認待ち（または承認済み）の版。戻り値は ECU・版・操作する2人の番号"""
    repo = DynamoRepository(*dynamo_tables)
    oem = repo.add_company(name="架空メーカー", type="oem")
    supplier = repo.add_company(name="架空サプライヤA", type="supplier")
    company, role = (supplier, "approver") if status == "pending" else (oem, "reviewer")
    users = [
        repo.add_user(company_id=company.id, email=f"{n}@example.com", password_hash="!", role=role)
        for n in (1, 2)
    ]
    editor = repo.add_user(
        company_id=supplier.id, email="editor@example.com", password_hash="!", role="editor"
    )
    item = repo.add_measure_item(code="SECURE_BOOT", title="対策", description="", sort_order=1)
    ecu = repo.add_ecu(supplier_id=supplier.id, name="ECU", part_no="P-1", vehicle_model="架空車")
    repo.commit()
    version = repo.create_version(ecu.id, 1)
    repo.put_entries(version.id, [(item.id, "done", "根拠", None)])
    version.submitted_by, version.submitted_at = editor.id, repo.db_now()
    version.status = status
    if status == "approved":
        version.review_status = "unreviewed"
    repo.commit()
    return ecu.id, version.id, [u.id for u in users]


def dynamo_both(dynamo_tables, ecu_id: int, users: list[int], calls: list[Callable]) -> None:
    """1人目の確定の直前に、2人目が先に通る。1人目は 409"""

    def call(n: int, repo: DynamoRepository) -> None:
        # API の関数を、入口の本人確認と同じ順（利用者 → ECU）で読んでから呼ぶ
        user, ecu = repo.user_by_id(users[n]), repo.ecu_in_scope(ecu_id, company_id=None)
        calls[n](target=(ecu, user), repo=repo, request=SimpleNamespace(client=None))

    first = Overtaken(*dynamo_tables)
    first.overtake = lambda: call(1, DynamoRepository(*dynamo_tables))
    with pytest.raises(HTTPException) as info:
        call(0, first)
    assert info.value.status_code == 409
    assert first.overtake is None  # 2人目が間に入った


def dynamo_actions(repo: DynamoRepository) -> list[str]:
    return [log.action for log, _, _ in repo.audit_logs_before(before_id=None, limit=10)]


def test_DynamoDB_でも承認は1つだけが通る(dynamo_tables) -> None:
    ecu_id, _, users = dynamo_version(dynamo_tables, "pending")
    dynamo_both(dynamo_tables, ecu_id, users, [ecus.approve, ecus.approve])
    repo = DynamoRepository(*dynamo_tables)
    after = repo.latest_approved(ecu_id)
    assert after is not None and after.approved_by == users[1]
    assert dynamo_actions(repo) == ["approve"]


def test_DynamoDB_でも承認と差し戻しは1つだけが通る(dynamo_tables) -> None:
    ecu_id, _, users = dynamo_version(dynamo_tables, "pending")

    def reject(**kwargs) -> None:
        ecus.reject(body=RejectIn(reason=REASONS[1]), **kwargs)

    dynamo_both(dynamo_tables, ecu_id, users, [ecus.approve, reject])
    repo = DynamoRepository(*dynamo_tables)
    after = repo.open_version(ecu_id)
    assert after is not None and (after.status, after.reject_reason) == ("rejected", REASONS[1])
    assert repo.latest_approved(ecu_id) is None
    assert dynamo_actions(repo) == ["reject"]


def test_DynamoDB_でもメーカーの確認は1つだけが通る(dynamo_tables) -> None:
    ecu_id, version_id, users = dynamo_version(dynamo_tables, "approved")

    def change(**kwargs) -> None:
        matrix.review(
            body=ChangeRequestIn(result="change_requested", version=1, reason=REASONS[0]), **kwargs
        )

    def confirm(**kwargs) -> None:
        matrix.review(body=ConfirmIn(result="confirmed", version=1), **kwargs)

    dynamo_both(dynamo_tables, ecu_id, users, [change, confirm])
    repo = DynamoRepository(*dynamo_tables)
    after = repo.latest_approved(ecu_id)
    assert after is not None
    assert (after.review_status, after.reviewed_by) == ("confirmed", users[1])
    # 断られた修正依頼のコメントも監査ログも残らない
    assert repo.comments_of_version(version_id, users[0]) == []
    assert dynamo_actions(repo) == ["confirm"]

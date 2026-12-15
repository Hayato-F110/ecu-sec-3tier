"""同じ下書きを2人が直したとき、先の人の値を知らずに上書きしない（docs/test-plans/SC3-51.md）。

取得の応答の「中身の印」（revision）を保存のときに送り、サーバーの今の印と違えば 409。
"""

import threading

import pytest
from sqlalchemy import Engine, select
from sqlalchemy.orm import sessionmaker

from app.api import ecus
from app.models import Ecu
from tests.api_helpers import Api, sql_api
from tests.test_api_ecus import (
    A_APPROVER,
    A_EDITOR,
    APPROVED_ONLY,
    B_EDITOR,
    DRAFT,
    NO_SUCH_ECU,
    PENDING,
    REJECTED,
    assessment_url,
    draft_url,
    full_body,
    snapshot,
    versions,
)
from tests.test_api_users import (  # noqa: F401
    client_on,
    concurrent_engine,
    second_editor,
    wait_for_lock_waiters,
)

NEVER_SAVED = "never"
CONFLICT = "ほかの人が先に保存しました。今の内容を確かめてから、もう一度保存してください"


def target(api: Api, part_no: str) -> Ecu:
    """ダミーデータの ECU か、版がまだない新しい ECU"""
    if part_no != NEVER_SAVED:
        return api.ecu(part_no)
    ecu = Ecu(
        supplier_id=api.ecu(DRAFT).supplier_id,
        name="新しい ECU",
        part_no="DMY-A998",
        vehicle_model="架空セダン",
    )
    api.session.add(ecu)
    api.session.flush()
    return ecu


def read(api: Api, ecu: Ecu | int, email: str = A_EDITOR) -> str:
    res = api.get(assessment_url(ecu), email)
    assert res.status_code == 200, res.text
    return res.json()["revision"]


def save(api: Api, ecu: Ecu | int, revision: object, email: str = A_EDITOR, **body):
    return api.put(
        draft_url(ecu), (body or full_body(api.session, "done")) | {"revision": revision}, email
    )


@pytest.mark.parametrize("part_no", [DRAFT, REJECTED, APPROVED_ONLY, NEVER_SAVED])
def test_second_save_is_409_and_changes_nothing(api: Api, part_no: str) -> None:
    """2人が同じ中身を読み、1人が保存したあと、もう1人の保存は断られる"""
    ecu, other = target(api, part_no), second_editor(api)
    seen = read(api, ecu)
    assert read(api, ecu, other) == seen
    first = save(api, ecu, seen, other, **full_body(api.session, "done", "先の人の値"))
    assert first.status_code == 200, first.text
    before, count = snapshot(api.session), len(versions(api.session, ecu))

    second = save(api, ecu, seen, A_EDITOR, **full_body(api.session, "done", "あとの人の値"))
    assert (second.status_code, second.json()) == (409, {"detail": CONFLICT})
    assert snapshot(api.session) == before
    assert len(versions(api.session, ecu)) == count

    # 読み直せば保存できる
    again = save(api, ecu, read(api, ecu), A_EDITOR)
    assert again.status_code == 200, again.text


def test_revision_in_response_is_enough_to_save_again(api: Api) -> None:
    ecu = target(api, APPROVED_ONLY)
    res = save(api, ecu, read(api, ecu))
    for evidence in ("2回目", "3回目"):
        assert res.status_code == 200, res.text
        assert res.json()["revision"] == read(api, ecu)
        body = full_body(api.session, "done", evidence)
        res = save(api, ecu, res.json()["revision"], **body)
    assert res.status_code == 200, res.text


def test_save_after_submit_or_approval_is_409(api: Api) -> None:
    ecu = target(api, DRAFT)
    url = f"/api/ecus/{ecu.id}"
    assert save(api, ecu, read(api, ecu)).status_code == 200
    seen = read(api, ecu)
    assert api.post(f"{url}/submit", None, A_EDITOR).status_code == 200
    before = snapshot(api.session)
    assert save(api, ecu, seen).json() == {"detail": "承認待ちの版は編集できません"}
    # 承認待ちの今の印を送っても、保存はできない
    assert save(api, ecu, read(api, ecu)).status_code == 409
    assert snapshot(api.session) == before
    assert api.post(f"{url}/approve", None, A_APPROVER).status_code == 200
    before = snapshot(api.session)
    assert save(api, ecu, seen).json() == {"detail": CONFLICT}
    assert snapshot(api.session) == before


def test_revision_changes_with_any_single_value(api: Api) -> None:
    ecu = target(api, DRAFT)
    body = full_body(api.session, "in_progress", "根拠")
    assert save(api, ecu, read(api, ecu), **body).status_code == 200
    seen = [read(api, ecu)]
    for change in (
        {"status": "not_done"},
        {"evidence": "別の根拠"},
        {"planned_date": "2027-04-01"},
    ):
        last = body["entries"][-1] | change
        res = save(api, ecu, seen[-1], entries=[last])
        assert res.status_code == 200, res.text
        body["entries"][-1] = last
        seen.append(res.json()["revision"])
    assert len(set(seen)) == len(seen)
    # 中身が同じなら同じ印（同じ値の保存では、ほかの人を断らない）
    same = save(api, ecu, seen[-1], entries=[body["entries"][-1]])
    assert same.json()["revision"] == seen[-1]


def test_revision_differs_between_ecus(api: Api) -> None:
    """版がない ECU どうしでも、別の ECU の印は使えない"""
    a = target(api, NEVER_SAVED)
    b = Ecu(supplier_id=a.supplier_id, name="2つ目", part_no="DMY-A997", vehicle_model="架空セダン")
    api.session.add(b)
    api.session.flush()
    assert read(api, a) != read(api, b)
    assert save(api, b, read(api, a)).status_code == 409


@pytest.mark.parametrize(
    "revision", [None, 1, "", "a" * 63, "a" * 65, "A" * 64, "g" * 64, "a" * 64 + "\n"]
)
def test_malformed_revision_is_422(api: Api, revision: object) -> None:
    before = snapshot(api.session)
    assert save(api, target(api, DRAFT), revision).status_code == 422
    assert snapshot(api.session) == before


def test_missing_revision_is_422(api: Api) -> None:
    """付け忘れを通すと、知らせなく上書きする元の動きに戻る"""
    url, body = draft_url(target(api, DRAFT)), full_body(api.session, "done")
    before = snapshot(api.session)
    # 道具（Api.put）は印を足すので、使わずに送る
    res = api.client.put(url, json=body, headers=api.headers(A_EDITOR))
    assert res.status_code == 422, res.text
    assert snapshot(api.session) == before


def test_other_company_with_valid_revision_is_404(api: Api) -> None:
    """他社の人は、正しい印を知っていても、ない ECU と同じ 404"""
    ecu = target(api, DRAFT)
    seen, before = read(api, ecu), snapshot(api.session)
    other, missing = save(api, ecu, seen, B_EDITOR), save(api, NO_SUCH_ECU, seen, B_EDITOR)
    assert (other.status_code, other.json()) == (missing.status_code, missing.json())
    assert other.status_code == 404
    assert api.get(assessment_url(ecu), B_EDITOR).status_code == 404
    assert snapshot(api.session) == before


def test_approver_sees_the_same_revision_but_cannot_save(api: Api) -> None:
    ecu = target(api, PENDING)
    assert read(api, ecu, A_APPROVER) == read(api, ecu)
    assert save(api, ecu, read(api, ecu), A_APPROVER).status_code == 403


def test_save_between_two_reads_of_one_response_is_not_hidden(
    api: Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    """取得が入力を読んだ直後に、ほかの人が保存した形。応答の印は、応答の入力と合う
    （読み直した新しい中身の印を返すと、古い入力を見たままの保存が通ってしまう）"""
    ecu, other = target(api, DRAFT), second_editor(api)
    real, done = ecus.entries_of, []

    def read_then_saved(repo, assessment):
        out = real(repo, assessment)
        if not done:
            done.append(True)
            body = full_body(api.session, "done", "間に入った保存")
            assert save(api, ecu, before, other, **body).status_code == 200
        return out

    before = read(api, ecu)
    monkeypatch.setattr(ecus, "entries_of", read_then_saved)
    seen = read(api, ecu)
    assert seen == before
    assert save(api, ecu, seen).status_code == 409


# 承認済みだけの ECU（どちらの保存も新しい版を作る。版の番号の一意の制約も2つ目を断る）と、
# 下書きのある ECU（どちらの保存も同じ下書きを上書きする。印を比べる前のロックだけが守る）。
# 下書きの場合は 2026-12-15 に足した：ECU と版の行のロックを両方外しても、
# 承認済みだけの ECU では落ちなかったため
@pytest.mark.parametrize("part_no", [APPROVED_ONLY, DRAFT])
def test_two_saves_at_the_same_time(concurrent_engine: Engine, part_no: str) -> None:  # noqa: F811
    """同じ印の2つの保存が同時に来ても、通るのは1つだけ（印は、ECU をロックしたあとに比べる）"""
    client, maker = client_on(concurrent_engine), sessionmaker(concurrent_engine)
    with maker() as s:
        api = sql_api(client, s)
        ecu_id = s.scalars(select(Ecu.id).where(Ecu.part_no == part_no)).one()
        headers, seen = api.headers(A_EDITOR), read(api, ecu_id)
        bodies = [full_body(s, "done", f"{n}人目") | {"revision": seen} for n in (1, 2)]
    results: dict[int, int] = {}

    def run(n: int) -> None:
        results[n] = client.put(draft_url(ecu_id), json=bodies[n], headers=headers).status_code

    threads = [threading.Thread(target=run, args=(n,)) for n in (0, 1)]
    with maker() as holder:
        holder.execute(select(Ecu.id).where(Ecu.id == ecu_id).with_for_update())
        for t in threads:
            t.start()
        try:
            wait_for_lock_waiters(concurrent_engine, 2)
        finally:
            holder.rollback()
            for t in threads:
                t.join(timeout=30)
    assert sorted(results.values()) == [200, 409]
    won = next(n for n, code in results.items() if code == 200)
    with maker() as s:
        view = client.get(assessment_url(ecu_id), headers=headers).json()
    assert {e["evidence"] for e in view["entries"]} == {f"{won + 1}人目"}

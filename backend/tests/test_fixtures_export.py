"""画面のテストの見本（frontend/src/fixtures/）が、API の実際の応答と同じことを確かめる（SC3-30）。

見本を手で書くと、API と食い違ったままテストが不具合を隠す（スプリント1のふりかえり）。
API を変えて落ちたら、`UPDATE_FIXTURES=1` を付けて流して書き直し、画面のテスト（npm test）と
型の検査（npm run build）も流す。
番号（id）は流すたびに変わるので、出てきた順の番号に置きかえて比べる。
"""

import json
import os
import re
from datetime import UTC, datetime
from pathlib import Path

import pytest
from sqlalchemy import text

from app.models import AuditLog, Ecu
from tests.api_helpers import Api
from tests.test_api_ecus import (
    A_ADMIN,
    A_APPROVER,
    A_EDITOR,
    APPROVED_ONLY,
    DRAFT,
    OEM_ADMIN,
    OEM_REVIEWER,
    PENDING,
    REJECTED,
)

FIXTURES = Path(__file__).resolve().parents[2] / "frontend" / "src" / "fixtures"
UPDATE = "UPDATE_FIXTURES"

# 番号の種類 → 最初の番号。種類ごとに離し、別の種類の番号と取り違えたら分かるようにする
FIRST = {
    "item": 101,
    "ecu": 201,
    "supplier": 301,
    "version": 401,
    "comment": 501,
    "user": 601,
    "log": 701,
}
# 欄の名前 → 番号の種類
# 会社の番号は、マトリクスの supplier_id と同じ種類
ID_KINDS = {
    "item_id": "item",
    "ecu_id": "ecu",
    "supplier_id": "supplier",
    "company_id": "supplier",
    "next_before_id": "log",
}
# 親の欄の名前 → その中の「id」の種類
PARENT_KINDS = {
    "items": "item",
    "assessment": "version",
    "threads": "comment",
    "answers": "comment",
    "users": "user",
    "companies": "supplier",
    "user": "user",
}


def stable_ids(value: object, seen: dict[tuple[str, int], int], kind: str = "") -> object:
    """番号を、種類ごとに出てきた順に置きかえる。kind は「id」の欄の種類"""
    if isinstance(value, list):
        return [stable_ids(v, seen, kind) for v in value]
    if not isinstance(value, dict):
        return value
    out: dict[str, object] = {}
    for key, v in value.items():
        if key == "revision":
            # 中身の印（SC3-51）は番号からも計算するので、流すたびに変わる。形を確かめて置きかえる
            assert isinstance(v, str) and re.fullmatch("[0-9a-f]{64}", v), v
            out[key] = "0" * 64
            continue
        if key != "id" and not key.endswith("_id"):
            out[key] = stable_ids(v, seen, PARENT_KINDS.get(key, ""))
            continue
        id_kind = kind if key == "id" else ID_KINDS.get(key, "")
        if id_kind not in FIRST:
            raise ValueError(f"番号の種類が分からない欄：{key}")
        if v is None:
            out[key] = None
            continue
        same = sum(1 for k, _ in seen if k == id_kind)
        out[key] = seen.setdefault((id_kind, v), FIRST[id_kind] + same)
    return out


def new_ecu(api: Api) -> Ecu:
    """版がまだない ECU（ダミーデータにはないので、ここで足す）"""
    supplier_id = api.ecu(DRAFT).supplier_id
    ecu = Ecu(
        supplier_id=supplier_id, name="新しい ECU", part_no="DMY-A999", vehicle_model="架空セダン"
    )
    api.session.add(ecu)
    api.session.flush()
    return ecu


# 見本の名前 → （ECU の品番（None は版がまだない ECU）、API の末尾、だれの応答か）
BY_ECU: dict[str, tuple[str | None, str, str]] = {
    "assessment-none": (None, "assessment", A_EDITOR),
    "assessment-draft": (DRAFT, "assessment", A_EDITOR),
    "assessment-rejected": (REJECTED, "assessment", A_EDITOR),
    "assessment-approved": (APPROVED_ONLY, "assessment", A_EDITOR),
    "assessment-pending": (PENDING, "assessment", A_APPROVER),
    "comments-none": (DRAFT, "comments", A_EDITOR),
    "comments-editor": (PENDING, "comments", A_EDITOR),
    "comments-approver": (PENDING, "comments", A_APPROVER),
    "comments-change-request": (REJECTED, "comments", A_APPROVER),
}
# 見本の名前 → （API、だれの応答か）
LISTS = {
    "ecus": ("/api/ecus", A_EDITOR),
    "matrix": ("/api/matrix", OEM_REVIEWER),
    "users-supplier-admin": ("/api/users", A_ADMIN),
    "users-sys-admin": ("/api/users", OEM_ADMIN),
    # マスタ管理（SC3-16 ②。システム管理者だけ）
    "companies": ("/api/companies", OEM_ADMIN),
    "ecus-master": ("/api/ecus-master", OEM_ADMIN),
    "measure-items": ("/api/measure-items", OEM_ADMIN),
    # 監査ログ（SC3-16 ③。システム管理者だけ）。中身は audit_rows で決まった行だけにする
    "audit-logs": ("/api/audit-logs", OEM_ADMIN),
}
# 見本の名前 → 一覧の1件の「id」の種類
ROOT_KINDS = {
    "ecus": "ecu",
    "companies": "supplier",
    "ecus-master": "ecu",
    "measure-items": "item",
}
NAMES = [*BY_ECU, *LISTS]


def audit_rows(api: Api) -> None:
    """監査ログを決まった3行にする（日時は流すたびに変わるので決めて入れる）。
    した人がいる行・いない行・画面が知らない action の行"""
    s = api.session
    s.execute(text("DELETE FROM audit_logs"))
    editor = api.user(A_EDITOR)
    at = datetime(2026, 12, 2, 1, 2, 3, tzinfo=UTC)
    s.add_all(
        [
            AuditLog(user_id=None, action="login_failed", target="user:unknown", created_at=at),
            AuditLog(
                user_id=editor.id,
                action="save_draft",
                target="assessment:1",
                ip="203.0.113.7",
                created_at=at,
            ),
            AuditLog(user_id=editor.id, action="future_action", target="x:1", created_at=at),
        ]
    )
    s.flush()


def audit_page(body: dict) -> object:
    """監査ログの1ページ。「items」は対策項目の欄と同じ名前なので、行ごとに置きかえる。
    API は番号の大きい順に返すので、下の行から番号を振り、見本でも番号が下がる並びを保つ"""
    seen: dict[tuple[str, int], int] = {}
    items = [stable_ids(row, seen, "log") for row in reversed(body["items"])][::-1]
    before = stable_ids({"next_before_id": body["next_before_id"]}, seen)
    assert isinstance(before, dict)
    return {"items": items, **before}


def response_of(api: Api, name: str) -> object:
    ecu = new_ecu(api)
    if name == "audit-logs":
        audit_rows(api)
        res = api.get(LISTS[name][0], LISTS[name][1])
        assert res.status_code == 200, res.text
        return audit_page(res.json())
    if name in BY_ECU:
        part_no, tail, email = BY_ECU[name]
        target = ecu if part_no is None else api.ecu(part_no)
        res = api.get(f"/api/ecus/{target.id}/{tail}", email)
    else:
        path, email = LISTS[name]
        res = api.get(path, email)
    assert res.status_code == 200, res.text
    return stable_ids(res.json(), {}, ROOT_KINDS.get(name, ""))


def check(path: Path, real: object, update: str | None) -> None:
    """見本のファイルと実際の応答を比べる。update が "1" のときだけ、先に書き直す"""
    if update == "1":
        path.parent.mkdir(parents=True, exist_ok=True)
        text = json.dumps(real, ensure_ascii=False, indent=2) + "\n"
        path.write_text(text, encoding="utf-8", newline="\n")
    assert path.is_file(), f"見本がない：{path.name}（{UPDATE}=1 を付けて流すと書き出す）"
    kept = json.loads(path.read_text(encoding="utf-8"))
    assert kept == real, f"見本が API の応答と違う：{path.name}（{UPDATE}=1 で書き直す）"


@pytest.mark.parametrize("name", NAMES)
def test_fixture_is_the_real_response(api: Api, name: str) -> None:
    check(FIXTURES / f"{name}.json", response_of(api, name), os.environ.get(UPDATE))


def test_no_leftover_fixtures() -> None:
    """API と比べていない見本を置かない（手で書いた見本を紛れ込ませない）"""
    found = {p.relative_to(FIXTURES).as_posix() for p in FIXTURES.rglob("*")}
    assert found == {f"{n}.json" for n in NAMES}


@pytest.mark.parametrize("update", [None, "", "0"])
def test_difference_fails_and_keeps_file_without_update(tmp_path: Path, update: str | None) -> None:
    """ずれは落とし、付けて流したときのほかは書き直さない（いつも書き直すと、ずれを見つけられない）"""
    path = tmp_path / "a.json"
    path.write_text('{"a": 1}\n', encoding="utf-8")
    with pytest.raises(AssertionError, match="見本が API の応答と違う"):
        check(path, {"a": 2}, update)
    assert path.read_text(encoding="utf-8") == '{"a": 1}\n'


def test_update_rewrites_file(tmp_path: Path) -> None:
    path = tmp_path / "a.json"
    path.write_text('{"a": 1}\n', encoding="utf-8")
    check(path, {"a": 2}, "1")
    assert json.loads(path.read_text(encoding="utf-8")) == {"a": 2}


def test_ids_are_replaced_per_kind() -> None:
    body = {
        "items": [{"id": 70}, {"id": 71}],
        "rows": [{"ecu_id": 70, "cells": [{"item_id": 71}, {"item_id": None}]}],
    }
    assert stable_ids(body, {}) == {
        "items": [{"id": 101}, {"id": 102}],
        "rows": [{"ecu_id": 201, "cells": [{"item_id": 102}, {"item_id": None}]}],
    }


@pytest.mark.parametrize("body", [{"parent_id": 3}, {"rows": [{"id": 3}]}])
def test_unknown_id_fails(body: dict) -> None:
    """知らない番号の欄は、流すたびに変わる番号のまま見本に残さない"""
    with pytest.raises(ValueError, match="番号の種類が分からない"):
        stable_ids(body, {})

"""画面のテストの見本（frontend/src/fixtures/）が、API の実際の応答と同じことを確かめる（SC3-30）。

見本を手で書くと、API と食い違ったままテストが不具合を隠す（スプリント1のふりかえり）。
API を変えて落ちたら、`UPDATE_FIXTURES=1` を付けて流して書き直し、画面のテスト（npm test）も流す。
番号（id）は流すたびに変わるので、出てきた順の番号に置きかえて比べる。
"""

import json
import os
from pathlib import Path

import pytest
from sqlalchemy import select

from app.models import Ecu
from tests.api_helpers import Api
from tests.test_api_ecus import A_APPROVER, A_EDITOR, DRAFT, OEM_REVIEWER, PENDING, REJECTED

FIXTURES = Path(__file__).resolve().parents[2] / "frontend" / "src" / "fixtures"
UPDATE = "UPDATE_FIXTURES"

# 欄の名前 → 番号の種類。同じ種類の同じ番号は、同じ番号に置きかえる
ID_KINDS = {"item_id": "item", "ecu_id": "ecu", "supplier_id": "supplier"}

# 親の欄の名前 → その中の「id」の種類
PARENT_KINDS = {
    "items": "item",
    "assessment": "version",
    "threads": "comment",
    "answers": "comment",
}


def stable_ids(value: object, seen: dict[tuple[str, int], int], kind: str = "") -> object:
    """番号を、種類ごとに出てきた順（1、2、…）に置きかえる。kind は「id」の欄の種類"""
    if isinstance(value, list):
        return [stable_ids(v, seen, kind) for v in value]
    if not isinstance(value, dict):
        return value
    out: dict[str, object] = {}
    for key, v in value.items():
        id_kind = ID_KINDS.get(key) or (kind if key == "id" else None)
        if id_kind is not None and isinstance(v, int):
            same = [n for (k, _), n in seen.items() if k == id_kind]
            out[key] = seen.setdefault((id_kind, v), len(same) + 1)
        else:
            out[key] = stable_ids(v, seen, PARENT_KINDS.get(key, key))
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


def assessment(api: Api, ecu: Ecu, email: str) -> object:
    res = api.get(f"/api/ecus/{ecu.id}/assessment", email)
    assert res.status_code == 200, res.text
    return res.json()


def response_of(api: Api, name: str) -> object:
    if name == "assessment-none":
        return assessment(api, new_ecu(api), A_EDITOR)
    if name == "assessment-draft":
        return assessment(api, api.ecu(DRAFT), A_EDITOR)
    if name == "assessment-rejected":
        return assessment(api, api.ecu(REJECTED), A_EDITOR)
    if name == "assessment-pending":
        return assessment(api, api.ecu(PENDING), A_APPROVER)
    new_ecu(api)
    if name == "comments":
        res = api.get(f"/api/ecus/{api.ecu(PENDING).id}/comments", A_EDITOR)
    elif name == "ecus":
        res = api.get("/api/ecus", A_EDITOR)
    else:
        res = api.get("/api/matrix", OEM_REVIEWER)
    assert res.status_code == 200, res.text
    return res.json()


NAMES = [
    "assessment-none",
    "assessment-draft",
    "assessment-rejected",
    "assessment-pending",
    "ecus",
    "matrix",
    "comments",
]


@pytest.mark.parametrize("name", NAMES)
def test_fixture_is_the_real_response(api: Api, name: str) -> None:
    kind = "ecu" if name == "ecus" else ""
    real = stable_ids(response_of(api, name), {}, kind)
    path = FIXTURES / f"{name}.json"
    if os.environ.get(UPDATE) == "1":
        path.parent.mkdir(parents=True, exist_ok=True)
        text = json.dumps(real, ensure_ascii=False, indent=2) + "\n"
        path.write_text(text, encoding="utf-8", newline="\n")
    assert path.is_file(), f"見本がない：{path.name}（{UPDATE}=1 を付けて流すと書き出す）"
    kept = json.loads(path.read_text(encoding="utf-8"))
    assert kept == real, (
        f"見本が API の応答と違う：{path.name}（{UPDATE}=1 を付けて流すと書き直す）"
    )


def test_no_leftover_fixtures() -> None:
    """API と比べていない見本を置かない（手で書いた見本を紛れ込ませない）"""
    assert {p.stem for p in FIXTURES.glob("*")} == set(NAMES)


def test_update_is_off_by_default() -> None:
    """書き直しは、付けて流したときだけ（いつも書き直すと、ずれを見つけられない）"""
    if os.environ.get(UPDATE) == "1":
        pytest.skip("見本を書き直している")
    assert os.environ.get(UPDATE) is None


def test_ids_are_replaced_per_kind() -> None:
    seen: dict[tuple[str, int], int] = {}
    body = {"items": [{"id": 70}, {"id": 71}], "rows": [{"ecu_id": 70, "cells": [{"item_id": 71}]}]}
    assert stable_ids(body, seen) == {
        "items": [{"id": 1}, {"id": 2}],
        "rows": [{"ecu_id": 1, "cells": [{"item_id": 2}]}],
    }


def test_new_ecu_has_no_version(api: Api) -> None:
    """前提：足した ECU には版がない"""
    ecu = new_ecu(api)
    assert api.session.scalars(select(Ecu.id).where(Ecu.part_no == "DMY-A999")).one() == ecu.id
    body = assessment(api, ecu, A_EDITOR)
    assert isinstance(body, dict)
    assert body["assessment"] is None

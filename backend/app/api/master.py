"""マスタ管理：会社・ECU・対策項目の一覧と登録（システム管理者だけ）。

守りの決まり：
- 登録できる会社はサプライヤだけ（メーカーの会社を増やすと、全社を見られる人が増えるため）
- 重複の決まりは DB の一意の索引の1つだけ。API は NFC にして保存し、索引の違反を 409 にする
- 変更・取り消しは作らない。登録は監査ログに残す（名前・品番は残さない）

調べる順番：401 → 役割と会社の種類（403）→ 本文の形（422）→ 待つ間に管理者でなくなったか
（401・403）→ 会社があるか・種類（422）→ 文字の値（422）→ 重複（409）
"""

import unicodedata
from collections.abc import Callable

from fastapi import APIRouter, HTTPException, Request, status

from app.api.users import lock_company_and_recheck, log, unprocessable
from app.deps import Repo, SysAdminUser
from app.models import Company, Ecu, MeasureItem, User
from app.repository import CONFLICT_ERRORS, Overlapped, Repository
from app.schemas import (
    CompanyCreateIn,
    CompanyOut,
    EcuCreateIn,
    EcuMasterOut,
    MeasureItemCreateIn,
    MeasureItemOut,
    has_visible,
)
from app.security import normalize

router = APIRouter(prefix="/api", tags=["master"])

# 制御文字・見えない書式の文字・片割れのサロゲート・行と段落の区切り
FORBIDDEN = {"Cc", "Cf", "Cs", "Zl", "Zp"}


def clean(value: str, label: str, limit: int, *, lines: bool = False) -> str:
    """NFC にした値。断るときは、項目の名前を入れた日本語の理由（送られた値は入れない）。

    前後の空白・連続した空白・半角以外の空白を断るのは、同じに見える名前の重複を防ぐため。
    lines（説明の欄）では改行だけを許す。
    """
    # NFC の計算の前に大きさを止める（1文字が NFC で減っても4文字ぶんまで）
    if len(value) > limit * 4:
        raise unprocessable(f"{label}は{limit}文字までです")
    value = normalize(value)
    if not has_visible(value):
        raise unprocessable(f"{label}を入れてください")
    if len(value) > limit:
        raise unprocessable(f"{label}は{limit}文字までです")
    for line in value.split("\n") if lines else [value]:
        if any(
            unicodedata.category(c) in FORBIDDEN or (unicodedata.category(c) == "Zs" and c != " ")
            for c in line
        ):
            raise unprocessable(f"{label}に使えない文字が含まれています")
        if line != line.strip(" ") or "  " in line:
            raise unprocessable(f"{label}の前後の空白と、連続した空白は使えません")
    return value


def save[Row: (Company, Ecu, MeasureItem)](
    repo: Repository, request: Request, admin: User, add: Callable[[Repository], Row], kind: str
) -> Row:
    """登録して監査ログを残す。一意の索引の違反は 409 にし、何も残さない。
    PostgreSQL は登録したとき（flush）、DynamoDB は確定のとき（一意の印の条件つきの書き込み）に
    重複が分かるので、確定も同じ try の中で行う"""
    try:
        row = add(repo)
        log(repo, request, admin, f"{kind}_created", f"{kind}:{row.id}")
        repo.commit()
    except Overlapped as exc:
        # DynamoDB で、同じ会社への同時の登録と重なった（重複ではない）
        repo.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="ほかの操作と重なりました。やり直してください"
        ) from exc
    except CONFLICT_ERRORS as exc:
        repo.rollback()
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="同じものがすでに登録されています"
        ) from exc
    return row


@router.get("/companies", response_model=list[CompanyOut])
def list_companies(_admin: SysAdminUser, repo: Repo) -> list[CompanyOut]:
    return [CompanyOut(id=c.id, name=c.name, type=c.type) for c in repo.all_companies()]


@router.post("/companies", response_model=CompanyOut)
def create_company(
    body: CompanyCreateIn, admin: SysAdminUser, repo: Repo, request: Request
) -> CompanyOut:
    lock_company_and_recheck(repo, admin, admin.company_id)
    name = clean(body.name, "会社の名前", 100)
    company = save(
        repo, request, admin, lambda r: r.add_company(name=name, type="supplier"), "company"
    )
    return CompanyOut(id=company.id, name=company.name, type=company.type)


@router.get("/ecus-master", response_model=list[EcuMasterOut])
def list_ecus(_admin: SysAdminUser, repo: Repo) -> list[EcuMasterOut]:
    return [ecu_out(ecu, company) for ecu, company in repo.all_ecus_with_supplier()]


def ecu_out(ecu: Ecu, company: Company) -> EcuMasterOut:
    return EcuMasterOut(
        id=ecu.id,
        supplier_id=company.id,
        supplier_name=company.name,
        name=ecu.name,
        part_no=ecu.part_no,
        vehicle_model=ecu.vehicle_model,
    )


@router.post("/ecus-master", response_model=EcuMasterOut)
def create_ecu(
    body: EcuCreateIn, admin: SysAdminUser, repo: Repo, request: Request
) -> EcuMasterOut:
    # 会社をロックしてから確かめる（確かめたあとに変わらないようにする）
    company = lock_company_and_recheck(repo, admin, body.supplier_id)
    if company is None:
        raise unprocessable("会社がありません")
    if company.type != "supplier":
        raise unprocessable("ECU を登録できるのは、サプライヤの会社だけです")
    fields = {
        "supplier_id": company.id,
        "name": clean(body.name, "ECU の名前", 100),
        "part_no": clean(body.part_no, "品番", 50),
        "vehicle_model": clean(body.vehicle_model, "車種", 100),
    }
    ecu = save(repo, request, admin, lambda r: r.add_ecu(**fields), "ecu")
    return ecu_out(ecu, company)


@router.get("/measure-items", response_model=list[MeasureItemOut])
def list_items(_admin: SysAdminUser, repo: Repo) -> list[MeasureItemOut]:
    return [item_out(i) for i in repo.all_measure_items()]


def item_out(item: MeasureItem) -> MeasureItemOut:
    return MeasureItemOut(
        id=item.id,
        code=item.code,
        title=item.title,
        description=item.description,
        sort_order=item.sort_order,
    )


@router.post("/measure-items", response_model=MeasureItemOut)
def create_item(
    body: MeasureItemCreateIn, admin: SysAdminUser, repo: Repo, request: Request
) -> MeasureItemOut:
    lock_company_and_recheck(repo, admin, admin.company_id)
    code = clean(body.code, "番号", 30)
    title = clean(body.title, "名前", 100)
    # 説明だけは改行を許す
    description = clean(body.description, "説明", 4000, lines=True)
    item = save(
        repo,
        request,
        admin,
        lambda r: r.add_measure_item(
            code=code, title=title, description=description, sort_order=body.sort_order
        ),
        "measure_item",
    )
    return item_out(item)

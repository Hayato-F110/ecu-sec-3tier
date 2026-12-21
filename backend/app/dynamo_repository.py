"""DynamoDB 用の読み書きの層。キー設計と、文の中の K1〜K7 は docs/dynamodb-design.md。

PostgreSQL 用（app/repository.py の SqlRepository）と同じ関数を持ち、同じ入れ物（app/models.py の
User・Ecu など）を返す。API は入れ物の欄を書き換えて commit を呼ぶので、この層は次のように動く。

- 読んだ項目は、読んだ時の中身と版（rev）を覚える。commit で、変わった項目だけを
  「版が読んだ時のままなら書き、版を1つ上げる」条件で書く（PostgreSQL の行のロックの代わり。
  ほかの人が先に書いていれば、書き込みは全部取り消され、Conflict になる）
- 新しい項目・一意の予約（メールアドレスなど）・監査ログは、commit で1つの取引
  （TransactWriteItems。全部書くか、何も書かないか）にまとめる
- 番号（会社・利用者などの id）は、種類ごとの数え上げの項目を1つずつ増やして決める（K7）。
  取り消すと番号が飛ぶが、害はない
- 「ロック」（lock_ecu など）は、その項目の版を commit で1つ上げる印にする。同じ項目を
  同時に「ロック」した2つの操作は、あとの方が Conflict になる（1つずつにする）

車載でいえば、RAM のミラーを書き換えておき、最後に「書いた時のカウンタが読んだ時と同じなら
まとめて不揮発メモリーに書く」形。途中で他から書かれていたら、全部書かずにやり直してもらう。
"""

import logging
import time
from collections.abc import Collection
from dataclasses import dataclass
from datetime import UTC, date, datetime
from ipaddress import IPv4Address, IPv6Address
from typing import Any

from boto3.dynamodb.types import TypeDeserializer, TypeSerializer
from botocore.exceptions import BotoCoreError, ClientError
from sqlalchemy import inspect

from app.dynamo_tables import TableNames
from app.login_limit import LOCK_TIME, MAX_FAILURES
from app.models import (
    OPEN_STATUSES,
    Assessment,
    AssessmentEntry,
    AuditLog,
    Comment,
    Company,
    Ecu,
    MeasureItem,
    User,
)
from app.repository import Conflict, EntryValues, Overlapped, TooLarge

logger = logging.getLogger(__name__)
_ser = TypeSerializer()
_de = TypeDeserializer()

# 取引に入れられる件数の上限（出典：https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis.html）
MAX_TRANSACTION_ITEMS = 100
# ログインの失敗を数えるとき、同時の要求と重なってやり直す回数の上限
COUNT_RETRIES = 20
# まとめ読み（BatchGetItem）は1回に100件まで。混雑で残りが返ったら、間隔を倍にしながら読み直す
# 出典：https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_BatchGetItem.html
BATCH_GET = 100
BATCH_GET_WAITS = (0.05, 0.1, 0.2, 0.4)


def pad(n: int) -> str:
    """番号を並びのキーに使えるように、0 で埋めた12桁にする（文字の順＝数の順）"""
    return f"{n:012d}"


# ---- 入れ物（SQLAlchemy の型）と、DynamoDB の項目の変換 ----


def _columns(model: type) -> dict[str, type]:
    return {c.key: c.type.python_type for c in inspect(model).columns}


def _to_attr(value: Any) -> Any:
    if isinstance(value, datetime):
        # UTC にそろえる（同じ時刻が、時差の書き方の違いで別の文字にならないように）
        return value.astimezone(UTC).isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, IPv4Address | IPv6Address):
        # PostgreSQL の INET は IP アドレスの型で返る。DynamoDB には文字で置く
        return str(value)
    return value


def _from_attr(value: Any, kind: type) -> Any:
    if value is None:
        return None
    if kind is datetime:
        return datetime.fromisoformat(value)
    if kind is date:
        return date.fromisoformat(value)
    if kind is int:
        return int(value)
    if kind is bool:
        return bool(value)
    return value


def to_fields(row: object) -> dict[str, Any]:
    """入れ物の欄（値が None の欄は入れない。DynamoDB では欄がないことで表す）"""
    out = {}
    for key in _columns(type(row)):
        value = getattr(row, key, None)
        if value is not None:
            out[key] = _to_attr(value)
    return out


def from_item(model: type, item: dict[str, Any]) -> Any:
    cols = _columns(model)
    return model(**{k: _from_attr(item.get(k), kind) for k, kind in cols.items()})


def serialize(item: dict[str, Any]) -> dict[str, Any]:
    return {k: _ser.serialize(v) for k, v in item.items()}


def deserialize(item: dict[str, Any]) -> dict[str, Any]:
    return {k: _de.deserialize(v) for k, v in item.items()}


# ---- キーの組み立て（会社の番号を必ず入れる種類は、会社の番号を引数で取る。K2） ----


def company_key(company_id: int) -> tuple[str, str]:
    return f"CO#{company_id}", "META"


def user_key(user_id: int) -> tuple[str, str]:
    return f"USER#{user_id}", "META"


def login_key(user_id: int) -> tuple[str, str]:
    """ログインの失敗の数。利用者の本体（META）とは別の項目にする"""
    return f"USER#{user_id}", "LOGIN"


def uniq_key(kind: str, value: str) -> tuple[str, str]:
    return f"UNIQ#{kind}#{value.lower()}", "UNIQ"


def _canceled(exc: ClientError, ops: list[dict]) -> Exception:
    """取引の取り消し（TransactionCanceledException）を、API が扱う例外に置き換える。
    取り消しの理由（CancellationReasons）は、書き込みと同じ並びで返る。出典：
    https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_TransactWriteItems.html
    - 項目が 400KB を超えた（ValidationError）→ TooLarge（API が 422 にする）
    - ほかの検証の誤り（型の誤りなど）→ そのまま（こちらの作りの誤り。やり直しても通らない）
    - 一意の印（UNIQ#）の条件で断られた → Conflict（重複）
    - それ以外（版の条件・ほかの取引と重なった・読み書きの枠を超えた）→ Overlapped（やり直し）
    """
    reasons = exc.response.get("CancellationReasons") or []
    for reason in reasons:
        if reason.get("Code") == "ValidationError":
            if "size" in (reason.get("Message") or ""):
                return TooLarge("1項目の上限を超えた")
            return exc
    for reason, op in zip(reasons, ops, strict=False):
        pk = op.get("Put", {}).get("Item", {}).get("PK", {}).get("S", "")
        if reason.get("Code") == "ConditionalCheckFailed" and pk.startswith("UNIQ#"):
            return Conflict("一意の決まりに反した書き込み")
    return Overlapped("同時の操作と重なった書き込み")


def ecu_key(company_id: int, ecu_id: int) -> tuple[str, str]:
    return ecu_pk(company_id, ecu_id), "META"


def ecu_pk(company_id: int, ecu_id: int) -> str:
    return f"CO#{company_id}#ECU#{ecu_id}"


def version_sk(version: int) -> str:
    return f"V#{pad(version)}"


def comment_sk(version: int, comment_id: int) -> str:
    return f"{version_sk(version)}#C#{pad(comment_id)}"


@dataclass
class _Loaded:
    row: object
    fields: dict[str, Any]  # 読んだ時（または最後に書いた時）の欄
    rev: int
    index_keys: dict[str, str]
    # 入れ物の欄のほかに、項目に入れて持つもの（版の入力・保存した人。K4）
    extra: dict[str, Any] | None = None
    extra_saved: dict[str, Any] | None = None


# まだ書いていない新しい項目の印（版の番号の代わり）
NEW = -1


def _copy_extra(extra: dict[str, Any] | None) -> dict[str, Any] | None:
    if extra is None:
        return None
    return {
        "entries": {k: dict(v) for k, v in extra["entries"].items()},
        "editors": set(extra["editors"]),
    }


def _extra_attrs(extra: dict[str, Any]) -> dict[str, Any]:
    """版の入力（対策項目の番号ごと）と保存した人を、項目の欄にする"""
    if not extra:
        return {}
    entries = []
    for item_id, e in sorted(extra["entries"].items()):
        entry = {"item_id": item_id, "status": e["status"], "evidence": e["evidence"]}
        if e.get("planned_date") is not None:
            entry["planned_date"] = e["planned_date"].isoformat()
        entries.append(entry)
    return {"entries": entries, "editors": sorted(extra["editors"])}


def _extra_from(item: dict[str, Any]) -> dict[str, Any]:
    entries = {}
    for e in item.get("entries", []):
        planned = e.get("planned_date")
        entries[int(e["item_id"])] = {
            "status": e["status"],
            "evidence": e["evidence"],
            "planned_date": None if planned is None else date.fromisoformat(planned),
        }
    return {"entries": entries, "editors": {int(u) for u in item.get("editors", [])}}


class DynamoRepository:
    """DynamoDB 用。1つの要求（API の呼び出し）ごとに1つ作る"""

    def __init__(self, client, names: TableNames) -> None:
        self.client = client
        self.names = names
        self._reset()

    def _reset(self) -> None:
        # (PK, SK) → 読んだ項目
        self._loaded: dict[tuple[str, str], _Loaded] = {}
        # commit で書く新しい項目・予約・監査ログ（取引の1件ずつ）
        self._pending: list[dict] = []
        # commit で版を1つ上げる「ロック」の印：(PK, SK) → 読んだ時の版
        self._touched: dict[tuple[str, str], int] = {}
        # 「共有のロック」の印：(PK, SK) → 読んだ時の版。commit で、書かずに「版が読んだ時のまま」
        # かだけを確かめる（ConditionCheck）。PostgreSQL の FOR SHARE と同じく、同じ人の操作
        # どうしは重ならず、その人の無効化・役割の変更（版を上げる書き込み）とは重なる
        self._checked: dict[tuple[str, str], int] = {}
        # commit のあとに書く既読（何度書いても同じ。取引の件数の上限に入れない）
        self._reads: list[dict] = []
        # commit のあとに、ログインの失敗の数を 0 に戻す利用者と、その人が何回目か
        self._logins_to_clear: list[tuple[int, int]] = []
        # commit のあとに、ログインの止めを解く利用者（取引が確定したときだけ解く）
        self._logins_to_unlock: list[int] = []
        # 番号 → キー（版・ECU。読んだものだけ）
        self._version_keys: dict[int, tuple[str, str]] = {}
        self._ecu_companies: dict[int, int] = {}
        self._forget_reads()
        # この取引の時刻（最初に使ったときに決める）。PostgreSQL の now() が取引の始まりの時刻で、
        # 1回の操作の中の確認の日時・コメント・監査ログが同じ時刻になるのに合わせる
        self._now: datetime | None = None

    def _forget_reads(self) -> None:
        """同じ要求の中で使い回すために覚えた読み取りを捨てる。確定・取り消しで全部、
        ECU のロックでその ECU の分を捨てる（ロックの間に増えた版を見落とさないため）。
        すでに読んだ版の中身は、読み直しても最初に読んだもののまま（_remember）。その間にほかの
        要求が変えていれば、書き込みのときに版の番号（rev）の条件で断られる"""
        # ECU の番号 → 版とコメントの項目
        self._ecu_items: dict[int, list[dict]] = {}
        # 全社の ECU の一覧
        self._ecu_list: list[Ecu] | None = None

    # ---- 低い層の道具 ----

    def _get(self, key: tuple[str, str], *, table: str | None = None) -> dict | None:
        res = self.client.get_item(
            TableName=table or self.names.main,
            Key=serialize({"PK": key[0], "SK": key[1]}),
            ConsistentRead=True,
        )
        return deserialize(res["Item"]) if "Item" in res else None

    def _query(self, **kwargs) -> list[dict]:
        items: list[dict] = []
        kwargs.setdefault("TableName", self.names.main)
        while True:
            res = self.client.query(**kwargs)
            items.extend(deserialize(i) for i in res["Items"])
            if "LastEvaluatedKey" not in res:
                return items
            kwargs["ExclusiveStartKey"] = res["LastEvaluatedKey"]

    def _query_index(self, index: str, pk: str, *, sk_prefix: str | None = None) -> list[dict]:
        condition = f"{index}PK = :pk"
        values: dict[str, Any] = {":pk": pk}
        if sk_prefix is not None:
            condition += f" AND begins_with({index}SK, :sk)"
            values[":sk"] = sk_prefix
        return self._query(
            IndexName=index,
            KeyConditionExpression=condition,
            ExpressionAttributeValues=serialize(values),
        )

    def _next_id(self, kind: str) -> int:
        """種類ごとの数え上げを1つ増やし、新しい番号を返す（取引の外ですぐ書く。K7）"""
        res = self.client.update_item(
            TableName=self.names.main,
            Key=serialize({"PK": f"COUNTER#{kind}", "SK": "COUNTER"}),
            UpdateExpression="ADD last_id :one",
            ExpressionAttributeValues=serialize({":one": 1}),
            ReturnValues="UPDATED_NEW",
        )
        return int(_de.deserialize(res["Attributes"]["last_id"]))

    def _remember(
        self, model: type, item: dict, index_keys: dict[str, str], *, with_extra: bool = False
    ) -> Any:
        """読んだ項目を入れ物にし、読んだ時の中身を覚える（同じ項目は同じ入れ物を返す）"""
        key = (item["PK"], item["SK"])
        if key in self._loaded:
            return self._loaded[key].row
        row = from_item(model, item)
        extra = _extra_from(item) if with_extra else None
        self._loaded[key] = _Loaded(
            row=row,
            fields=to_fields(row),
            rev=int(item.get("rev", 0)),
            index_keys=index_keys,
            extra=extra,
            extra_saved=_copy_extra(extra),
        )
        return row

    def _put_new(
        self,
        key: tuple[str, str],
        row: object,
        index_keys: dict[str, str],
        *,
        extra: dict[str, Any] | None = None,
    ) -> None:
        """新しい項目を commit で書く（同じキーがすでにあれば Conflict）。
        中身は commit の時点のものを書く（作ったあとに同じ要求の中で足した入力も入る）"""
        self._loaded[key] = _Loaded(
            row=row, fields={}, rev=NEW, index_keys=index_keys, extra=extra, extra_saved=None
        )

    def _append_audit(self, log: AuditLog) -> None:
        """監査ログは別の表に、追加だけ（書き換えない）"""
        item = {"PK": "AUDIT", "SK": pad(log.id), **to_fields(log)}
        self._pending.append(
            {
                "Put": {
                    "TableName": self.names.audit,
                    "Item": serialize(item),
                    "ConditionExpression": "attribute_not_exists(PK)",
                }
            }
        )

    def _reserve(self, kind: str, value: str, owner_id: int) -> None:
        """一意の予約（まだないときだけ書く。K5）"""
        pk, sk = uniq_key(kind, value)
        self._pending.append(
            {
                "Put": {
                    "TableName": self.names.main,
                    "Item": serialize({"PK": pk, "SK": sk, "owner_id": owner_id}),
                    "ConditionExpression": "attribute_not_exists(PK)",
                }
            }
        )

    def _changes(self) -> list[tuple[tuple[str, str], dict]]:
        """新しい項目と、読んだ項目のうち変わったもの・「ロック」したものの書き込み。
        新しい項目はまだないときだけ、読んだ項目は読んだ時の版のままのときだけ書く"""
        ops = []
        for key, loaded in self._loaded.items():
            now = to_fields(loaded.row)
            extra = loaded.extra or {}
            changed = now != loaded.fields or extra != (loaded.extra_saved or {})
            if loaded.rev != NEW and not changed and key not in self._touched:
                if key in self._checked:
                    ops.append((key, self._condition_check(key, self._checked[key])))
                continue
            item = {
                "PK": key[0],
                "SK": key[1],
                "rev": 1 if loaded.rev == NEW else loaded.rev + 1,
                **loaded.index_keys,
                **now,
                **_extra_attrs(extra),
            }
            put: dict[str, Any] = {"TableName": self.names.main, "Item": serialize(item)}
            if loaded.rev == NEW:
                put["ConditionExpression"] = "attribute_not_exists(PK)"
            else:
                put["ConditionExpression"] = "rev = :rev"
                put["ExpressionAttributeValues"] = serialize({":rev": loaded.rev})
            ops.append((key, {"Put": put}))
        return ops

    def _condition_check(self, key: tuple[str, str], rev: int) -> dict:
        """書かずに、版が読んだ時のままかだけを確かめる（取引の中の ConditionCheck。
        出典：
        https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_ConditionCheck.html
        """
        return {
            "ConditionCheck": {
                "TableName": self.names.main,
                "Key": serialize({"PK": key[0], "SK": key[1]}),
                "ConditionExpression": "rev = :rev",
                "ExpressionAttributeValues": serialize({":rev": rev}),
            }
        }

    def _touch(self, key: tuple[str, str], model: type, index_keys_of) -> object | None:
        """「ロック」：読んで、commit で版を上げる印を付ける（同時の操作は、あとの方が Conflict）"""
        item = self._get(key)
        if item is None:
            return None
        row = self._remember(model, item, index_keys_of(item))
        self._touched[key] = self._loaded[key].rev
        return row

    # ---- 確定と取り消し ----

    def commit(self) -> None:
        self._forget_reads()
        changes = self._changes()
        ops = [op for _, op in changes] + self._pending
        if ops:
            self._write_in_one_transaction(ops)
        # 書いた項目だけ、書いた中身と版を「読んだ時」にする（同じ要求の中で続けて書くとき）。
        # 確かめただけ（ConditionCheck）の項目は書いていないので、版を上げない
        for key, op in changes:
            if "Put" not in op:
                continue
            loaded = self._loaded[key]
            loaded.fields = to_fields(loaded.row)
            loaded.extra_saved = _copy_extra(loaded.extra)
            loaded.rev = 1 if loaded.rev == NEW else loaded.rev + 1
        if self._reads:
            self._write_reads()
        # ログインの失敗の数は、別の項目なので取引のあとに書く
        for user_id, attempt in self._logins_to_clear:
            self._clear_login(user_id, attempt)
        self._logins_to_clear = []
        unlocks, self._logins_to_unlock = self._logins_to_unlock, []
        for user_id in unlocks:
            self._unlock_now(user_id)
        self._pending = []
        self._touched = {}
        self._checked = {}
        # 次の取引は、次に使ったときの時刻（PostgreSQL の now() と同じ）
        self._now = None

    def _write_in_one_transaction(self, ops: list[dict]) -> None:
        """全部書けるか、1つも書かないか。失敗は、API が応答を決められる例外にして投げる"""
        if len(ops) > MAX_TRANSACTION_ITEMS:
            raise RuntimeError(f"1回の取引に入れられる件数を超えた（{len(ops)} 件）")
        try:
            self.client.transact_write_items(TransactItems=ops)
        except ClientError as exc:
            error = exc.response["Error"]
            # 1項目の上限（400KB）を超えた：入力が大きすぎる（500 にせず、API が 422 にする）
            if error["Code"] == "ValidationException" and "size" in error.get("Message", ""):
                raise TooLarge("1項目の上限を超えた") from exc
            if error["Code"] == "TransactionCanceledException":
                raise _canceled(exc, ops) from exc
            raise

    def rollback(self) -> None:
        self._reset()

    # ---- 会社 ----

    @staticmethod
    def _company_index(company_id: int) -> dict[str, str]:
        return {"GSI1PK": "COMPANIES", "GSI1SK": pad(company_id)}

    def _company_from(self, item: dict) -> Company:
        return self._remember(Company, item, self._company_index(int(item["id"])))

    def find_company(self, company_id: int) -> Company | None:
        item = self._get(company_key(company_id))
        return None if item is None else self._company_from(item)

    def company(self, company_id: int) -> Company:
        found = self.find_company(company_id)
        if found is None:
            raise LookupError(f"会社がない：{company_id}")
        return found

    def all_companies(self) -> list[Company]:
        items = self._query_index("GSI1", "COMPANIES")
        return [self._company_from(i) for i in sorted(items, key=lambda i: int(i["id"]))]

    def companies(self, *, company_id: int | None) -> list[Company]:
        if company_id is None:
            return self.all_companies()
        found = self.find_company(company_id)
        return [] if found is None else [found]

    def add_company(self, *, name: str, type: str) -> Company:
        company = Company(id=self._next_id("company"), name=name, type=type)
        self._put_new(company_key(company.id), company, self._company_index(company.id))
        self._reserve("COMPANY", name, company.id)
        return company

    def lock_companies(self, company_ids: set[int]) -> list[Company]:
        found = []
        for company_id in sorted(company_ids):
            row = self._touch(
                company_key(company_id), Company, lambda i: self._company_index(int(i["id"]))
            )
            if row is not None:
                found.append(row)
        return found

    # ---- 利用者 ----

    @staticmethod
    def _user_index(company_id: int, user_id: int) -> dict[str, str]:
        return {"GSI1PK": "USERS", "GSI1SK": f"CO#{pad(company_id)}#USER#{pad(user_id)}"}

    def _user_from(self, item: dict) -> User:
        return self._remember(
            User, item, self._user_index(int(item["company_id"]), int(item["id"]))
        )

    def user_by_id(self, user_id: int) -> User | None:
        item = self._get(user_key(user_id))
        return None if item is None else self._user_from(item)

    def user_by_email(self, email: str) -> User | None:
        found = self._get(uniq_key("EMAIL", email))
        return None if found is None else self.user_by_id(int(found["owner_id"]))

    def reload_user(self, user: User, *, lock: bool) -> None:
        """読み直して、入れ物の欄を今の値にする。lock：共有のロック（commit で、版が読んだ時の
        ままかを確かめる。その人の無効化・役割の変更とは重ねるが、同じ人の操作どうしは重ねない）"""
        key = user_key(user.id)
        item = self._get(key)
        if item is None:
            raise LookupError(f"利用者がない：{user.id}")
        fresh = from_item(User, item)
        for col in _columns(User):
            setattr(user, col, getattr(fresh, col))
        self._loaded[key] = _Loaded(
            row=user,
            fields=to_fields(user),
            rev=int(item.get("rev", 0)),
            index_keys=self._user_index(user.company_id, user.id),
        )
        if lock:
            self._checked[key] = self._loaded[key].rev

    def lock_user_for_update(self, user: User) -> None:
        # 排他のロック（FOR UPDATE）：commit で版を上げる
        # （同じ人のパスワードの同時の変更を1つずつにする）
        self.reload_user(user, lock=False)
        key = user_key(user.id)
        self._touched[key] = self._loaded[key].rev

    def add_user(self, *, company_id: int, email: str, password_hash: str, role: str) -> User:
        user = User(
            id=self._next_id("user"),
            company_id=company_id,
            email=email,
            password_hash=password_hash,
            role=role,
            is_active=True,
        )
        self._put_new(user_key(user.id), user, self._user_index(company_id, user.id))
        self._reserve("EMAIL", email, user.id)
        return user

    def users_with_company(self, *, company_id: int | None) -> list[tuple[User, Company]]:
        prefix = None if company_id is None else f"CO#{pad(company_id)}#"
        items = self._query_index("GSI1", "USERS", sk_prefix=prefix)
        out = []
        for item in sorted(items, key=lambda i: i["GSI1SK"]):
            user = self._user_from(item)
            out.append((user, self.company(user.company_id)))
        return out

    def user_in_scope(self, user_id: int, *, company_id: int | None) -> User | None:
        user = self.user_by_id(user_id)
        if user is None or (company_id is not None and user.company_id != company_id):
            return None
        return user

    # ---- ログインの失敗の数 ----

    def _update_login(
        self, user_id: int, update: str, values: dict[str, Any], condition: str | None = None
    ) -> bool:
        """失敗の数の項目を、条件に合うときだけ書き換える（取引の外ですぐ書く）。書いたら True"""
        pk, sk = login_key(user_id)
        # 項目がないときに作る形でも、PostgreSQL の行と同じ欄（user_id）を持たせる
        kwargs: dict[str, Any] = {
            "TableName": self.names.main,
            "Key": serialize({"PK": pk, "SK": sk}),
            "UpdateExpression": update.replace("SET ", "SET user_id = :user, ", 1),
            "ExpressionAttributeValues": serialize({":user": user_id, **values}),
        }
        if condition is not None:
            kwargs["ConditionExpression"] = condition
        try:
            self.client.update_item(**kwargs)
        except ClientError as exc:
            if exc.response["Error"]["Code"] != "ConditionalCheckFailedException":
                raise
            return False
        return True

    def count_login_attempt(self, user_id: int, *, now: datetime) -> int | None:
        """読んだ時の数と期限のままなら書く。ほかの要求が先に書いていれば、読み直してやり直す
        （PostgreSQL の行のロックの代わり。DynamoDB の更新の式には場合分けがないため）"""
        for _ in range(COUNT_RETRIES):
            item = self._get(login_key(user_id)) or {}
            before = int(item.get("failures", 0))
            locked_until = item.get("locked_until")
            if locked_until is not None and now < datetime.fromisoformat(locked_until):
                return None
            # 期限が過ぎていれば、1回目から数え直す
            count = 1 if locked_until is not None else before + 1
            values: dict[str, Any] = {":count": count}
            if not item:
                condition = "attribute_not_exists(PK)"
            else:
                condition = "failures = :before AND "
                values[":before"] = before
                if locked_until is None:
                    condition += "attribute_not_exists(locked_until)"
                else:
                    condition += "locked_until = :old"
                    values[":old"] = locked_until
            if count >= MAX_FAILURES:
                update = "SET failures = :count, locked_until = :until"
                values[":until"] = _to_attr(now + LOCK_TIME)
            else:
                update = "SET failures = :count REMOVE locked_until"
            if self._update_login(user_id, update, values, condition):
                return count
        # 同時の要求が多すぎて数えられない：数えずに照合へ進ませない（止めているときと同じ扱い）
        return None

    def _clear_login(self, user_id: int, attempt: int) -> None:
        """失敗の数を 0 に戻す。成功の記録はもう書いたので、ここの失敗でログインを断らない
        （数か停止が残るだけ。停止が残っても LOCK_TIME で戻る）"""
        # ほかの要求が数えた失敗・付けた停止は消さない（app/repository.py の説明と同じ）
        try:
            self._update_login(
                user_id,
                "SET failures = :zero REMOVE locked_until",
                {":zero": 0, ":attempt": attempt},
                "failures = :attempt",
            )
        except (ClientError, BotoCoreError) as exc:
            logger.warning("ログインの失敗の数を 0 に戻せなかった：%s", type(exc).__name__)

    def clear_login_attempts(self, user_id: int, *, attempt: int) -> None:
        # 監査ログの取引には入れない（同じ人の同時のログインが数を書いていると、取引ごと断られて
        # 正しいログインが失敗するため）。取引のあと・この書き込みの前に止まっても、数が残るだけ
        self._logins_to_clear.append((user_id, attempt))

    def unlock_login(self, user_id: int) -> None:
        # 取引（呼んだ人の確かめ直し・監査ログ）が確定したあとに解く。先に解くと、取引が断られても
        # 解けたまま記録が残らない。取引に入れないのは、攻撃者が数え続けている間に取引ごと断られ、
        # 解けなくなるため。確定のあとに解けなかったときは、記録だけ残り、誤り（500）を返す
        # （管理者がもう一度押せば解ける）
        self._logins_to_unlock.append(user_id)

    def _unlock_now(self, user_id: int) -> None:
        # 数えている最中の要求は、読んだ数と違うので書けず、読み直して1から数える。
        # 条件：数えたことのない人の項目を作らない（PostgreSQL で行がないときと同じ）
        self._update_login(
            user_id,
            "SET failures = :zero REMOVE locked_until",
            {":zero": 0},
            "attribute_exists(PK)",
        )

    def login_locks(self, user_ids: list[int], *, now: datetime) -> set[int]:
        # 同じキーを2回書くと断られるので、重なりを除く
        keys = [
            serialize({"PK": pk, "SK": sk})
            for pk, sk in (login_key(i) for i in sorted(set(user_ids)))
        ]
        items: list[dict[str, Any]] = []
        for start in range(0, len(keys), BATCH_GET):
            items += self._batch_get(keys[start : start + BATCH_GET], "user_id, locked_until")
        return {
            int(i["user_id"])
            for i in items
            if i.get("locked_until") and now < datetime.fromisoformat(i["locked_until"])
        }

    def _batch_get(self, keys: list[dict[str, Any]], fields: str) -> list[dict[str, Any]]:
        table = self.names.main
        pending: dict[str, Any] = {
            table: {"Keys": keys, "ProjectionExpression": fields, "ConsistentRead": True}
        }
        items: list[dict[str, Any]] = []
        for wait in (*BATCH_GET_WAITS, None):
            res = self.client.batch_get_item(RequestItems=pending)
            items += [deserialize(i) for i in res["Responses"].get(table, [])]
            pending = res.get("UnprocessedKeys") or {}
            if not pending:
                return items
            if wait is not None:
                time.sleep(wait)
        # 読めなかった人を「止まっていない」と見せない
        raise RuntimeError("DynamoDB の混雑で、まとめ読みが終わらなかった")

    # ---- 監査ログ（別の表） ----

    def add_audit_log(
        self, *, user_id: int | None, action: str, target: str, ip: str | None
    ) -> None:
        log = AuditLog(
            id=self._next_id("audit"),
            user_id=user_id,
            action=action,
            target=target,
            ip=ip,
            created_at=self.db_now(),
        )
        self._append_audit(log)

    def audit_logs_before(
        self, *, before_id: int | None, limit: int
    ) -> list[tuple[AuditLog, User | None, Company | None]]:
        condition = "PK = :pk"
        values: dict[str, Any] = {":pk": "AUDIT"}
        if before_id is not None:
            condition += " AND SK < :before"
            values[":before"] = pad(before_id)
        res = self.client.query(
            TableName=self.names.audit,
            KeyConditionExpression=condition,
            ExpressionAttributeValues=serialize(values),
            ScanIndexForward=False,
            Limit=limit,
        )
        out = []
        for raw in res["Items"]:
            log = from_item(AuditLog, deserialize(raw))
            user = None if log.user_id is None else self.user_by_id(log.user_id)
            company = None if user is None else self.find_company(user.company_id)
            out.append((log, user, company))
        return out

    # ---- 対策項目（全社共通のマスタ。会社のデータではない） ----

    def all_measure_items(self) -> list[MeasureItem]:
        # 最新を読む。登録した直後の項目が抜けると、全部の項目の入力がない版を承認できてしまう
        items = self._query(
            KeyConditionExpression="PK = :pk",
            ExpressionAttributeValues=serialize({":pk": "ITEMS"}),
            ConsistentRead=True,
        )
        rows = [self._remember(MeasureItem, i, {}) for i in items]
        return sorted(rows, key=lambda m: (m.sort_order, m.id))

    def measure_item_ids(self) -> set[int]:
        return {m.id for m in self.all_measure_items()}

    def measure_item_exists(self, item_id: int) -> bool:
        return item_id in self.measure_item_ids()

    def add_measure_item(
        self, *, code: str, title: str, description: str, sort_order: int
    ) -> MeasureItem:
        item = MeasureItem(
            id=self._next_id("measure_item"),
            code=code,
            title=title,
            description=description,
            sort_order=sort_order,
        )
        # 並びのキーは番号で一意にする（並び順はアプリで並べ直す。負の並び順もあるため）
        self._put_new(("ITEMS", pad(item.id)), item, {})
        self._reserve("ITEMCODE", code, item.id)
        return item

    # ---- ECU（PK に会社の番号を入れる。K2） ----

    @staticmethod
    def _ecu_index(ecu: Ecu) -> dict[str, str]:
        return {
            "GSI1PK": "ECUS",
            "GSI1SK": f"{pad(ecu.supplier_id)}#{ecu.part_no}#{pad(ecu.id)}",
            "GSI2PK": f"CO#{ecu.supplier_id}#ECUS",
            "GSI2SK": f"{ecu.part_no.lower()}#{pad(ecu.id)}",
        }

    def _ecu_from(self, item: dict) -> Ecu:
        ecu = from_item(Ecu, item)
        self._ecu_companies[ecu.id] = ecu.supplier_id
        return self._remember(Ecu, item, self._ecu_index(ecu))

    def _ecu_company(self, ecu_id: int) -> int | None:
        """ECU の番号から会社の番号を引く（メーカーの API と、番号だけで呼ぶ内部の道具が使う）"""
        if ecu_id not in self._ecu_companies:
            ref = self._get((f"ECUREF#{ecu_id}", "META"))
            if ref is None:
                return None
            self._ecu_companies[ecu_id] = int(ref["company_id"])
        return self._ecu_companies[ecu_id]

    def ecu_in_scope(self, ecu_id: int, *, company_id: int | None) -> Ecu | None:
        if company_id is None:
            company_id = self._ecu_company(ecu_id)
            if company_id is None:
                return None
        # 会社の番号からキーを組み立てるので、他社の ECU には届かない（キーが存在しない＝404）
        item = self._get(ecu_key(company_id, ecu_id))
        return None if item is None else self._ecu_from(item)

    def _all_ecus(self) -> list[Ecu]:
        if self._ecu_list is None:
            self._ecu_list = [self._ecu_from(i) for i in self._query_index("GSI1", "ECUS")]
        return self._ecu_list

    def _all_ecus_with_supplier(self) -> list[tuple[Ecu, Company]]:
        ecus = self._all_ecus()
        companies = {
            company_id: self.company(company_id) for company_id in {e.supplier_id for e in ecus}
        }
        return [(e, companies[e.supplier_id]) for e in ecus]

    def ecus_of_company(self, company_id: int) -> list[Ecu]:
        rows = [self._ecu_from(i) for i in self._query_index("GSI2", f"CO#{company_id}#ECUS")]
        return sorted(rows, key=lambda e: (e.part_no, e.id))

    def all_ecus_with_supplier(self) -> list[tuple[Ecu, Company]]:
        rows = self._all_ecus_with_supplier()
        return sorted(rows, key=lambda r: (r[1].id, r[0].part_no, r[0].id))

    def ecus_with_supplier_by_name(self) -> list[tuple[Ecu, Company]]:
        rows = self._all_ecus_with_supplier()
        return sorted(rows, key=lambda r: (r[1].name, r[0].part_no, r[0].id))

    def add_ecu(self, *, supplier_id: int, name: str, part_no: str, vehicle_model: str) -> Ecu:
        ecu = Ecu(
            id=self._next_id("ecu"),
            supplier_id=supplier_id,
            name=name,
            part_no=part_no,
            vehicle_model=vehicle_model,
        )
        self._put_new(ecu_key(supplier_id, ecu.id), ecu, self._ecu_index(ecu))
        self._ecu_companies[ecu.id] = supplier_id
        # ECU の番号だけから会社の番号を引くための項目（本体のキーには会社の番号が要る）
        self._pending.append(
            {
                "Put": {
                    "TableName": self.names.main,
                    "Item": serialize(
                        {"PK": f"ECUREF#{ecu.id}", "SK": "META", "company_id": supplier_id}
                    ),
                    "ConditionExpression": "attribute_not_exists(PK)",
                }
            }
        )
        self._reserve("PART", f"{supplier_id}#{part_no}", ecu.id)
        return ecu

    def lock_ecu(self, ecu_id: int) -> None:
        company_id = self._ecu_company(ecu_id)
        if company_id is None:
            return
        # ロックの前に読んだ中身は使わない。この取引ですでにロックしていれば、そのあとに読んだ
        # 中身なので捨てない（間にほかの要求が変えれば、確定がロックの条件で断られる）
        if ecu_key(company_id, ecu_id) not in self._touched:
            self._ecu_items.pop(ecu_id, None)
        self._touch(ecu_key(company_id, ecu_id), Ecu, lambda i: self._ecu_index(from_item(Ecu, i)))

    # ---- 版（ECU の区切りの中。入力と保存した人は版の項目の中。K4） ----

    def _versions(self, ecu_id: int) -> list[Assessment]:
        company_id = self._ecu_company(ecu_id)
        if company_id is None:
            return []
        if ecu_id not in self._ecu_items:
            # 版とコメントは同じ並びに入っているので、1回で両方を読む（コメントは _comments が使う）
            self._ecu_items[ecu_id] = self._query(
                KeyConditionExpression="PK = :pk AND begins_with(SK, :v)",
                ExpressionAttributeValues=serialize(
                    {":pk": ecu_pk(company_id, ecu_id), ":v": "V#"}
                ),
                ConsistentRead=True,
            )
        items = self._ecu_items[ecu_id]
        rows = []
        for item in items:
            if "#C#" in item["SK"]:
                continue  # コメント
            row = self._remember(Assessment, item, {}, with_extra=True)
            self._version_keys[row.id] = (item["PK"], item["SK"])
            rows.append(row)
        # 同じ要求の中で作った、まだ書いていない版も入れる
        known = {r.id for r in rows}
        for key, loaded in self._loaded.items():
            row = loaded.row
            if (
                loaded.rev == NEW
                and isinstance(row, Assessment)
                and row.ecu_id == ecu_id
                and row.id not in known
            ):
                rows.append(row)
                self._version_keys[row.id] = key
        return sorted(rows, key=lambda a: a.version)

    # 承認済み・最新などの絞り込みは、読んだ版の一覧から選ぶ（索引を増やさない）
    def _approved(self, ecu_id: int) -> list[Assessment]:
        return [a for a in self._versions(ecu_id) if a.status == "approved"]

    def open_version(self, ecu_id: int, *, lock: bool = False) -> Assessment | None:
        # lock は、PostgreSQL の行のロックの代わりに、ECU の印を確定のときの条件に入れる（lock_ecu）
        found = [a for a in self._versions(ecu_id) if a.status in OPEN_STATUSES]
        if lock:
            self.lock_ecu(ecu_id)
        return found[0] if found else None

    def latest_approved(self, ecu_id: int, *, lock: bool = False) -> Assessment | None:
        approved = self._approved(ecu_id)
        if lock:
            self.lock_ecu(ecu_id)
        return approved[-1] if approved else None

    def approved_version_numbers(self, ecu_id: int) -> list[int]:
        return [a.version for a in self._approved(ecu_id)]

    def approved_version(self, ecu_id: int, version: int) -> Assessment | None:
        return next((a for a in self._approved(ecu_id) if a.version == version), None)

    def max_version(self, ecu_id: int) -> int | None:
        versions = self._versions(ecu_id)
        return versions[-1].version if versions else None

    # 一覧の画面用：ECU ごとに版を読む（DynamoDB には複数の ECU をまとめて絞る問い合わせがないため）
    def newest_version_by_ecu(self, ecu_ids: list[int]) -> dict[int, Assessment]:
        out = {}
        for ecu_id in ecu_ids:
            versions = self._versions(ecu_id)
            if versions:
                out[ecu_id] = versions[-1]
        return out

    def newest_approved_review_status(self, ecu_ids: list[int]) -> dict[int, str | None]:
        out = {}
        for ecu_id in ecu_ids:
            approved = self._approved(ecu_id)
            if approved:
                out[ecu_id] = approved[-1].review_status
        return out

    def newest_approved_by_ecu(self) -> dict[int, Assessment]:
        out = {}
        for ecu in self._all_ecus():
            approved = self._approved(ecu.id)
            if approved:
                out[ecu.id] = approved[-1]
        return out

    def create_version(self, ecu_id: int, version: int) -> Assessment:
        company_id = self._ecu_company(ecu_id)
        if company_id is None:
            raise LookupError(f"ECU がない：{ecu_id}")
        draft = Assessment(
            id=self._next_id("assessment"),
            ecu_id=ecu_id,
            version=version,
            status="draft",
            created_at=self.db_now(),
        )
        key = (ecu_pk(company_id, ecu_id), version_sk(version))
        # 同じ番号の版が同時に作られたら、あとの方は「まだないときだけ書く」で断られる
        self._put_new(key, draft, {}, extra={"entries": {}, "editors": set()})
        self._version_keys[draft.id] = key
        return draft

    # 版の入力と保存した人は、版の項目の中に持つ。ここで書き換えると、commit が版ごと書く
    def _extra(self, assessment_id: int) -> dict[str, Any]:
        key = self._version_keys.get(assessment_id)
        if key is None:
            raise LookupError(f"読んでいない版：{assessment_id}")
        extra = self._loaded[key].extra
        if extra is None:
            raise LookupError(f"版ではない項目：{assessment_id}")
        return extra

    def entries(self, assessment_id: int) -> list[AssessmentEntry]:
        return [
            AssessmentEntry(
                assessment_id=assessment_id,
                item_id=item_id,
                status=e["status"],
                evidence=e["evidence"],
                planned_date=e["planned_date"],
            )
            for item_id, e in sorted(self._extra(assessment_id)["entries"].items())
        ]

    def entry_statuses(self, assessment_ids: list[int]) -> dict[tuple[int, int], str]:
        return {
            (aid, item_id): e["status"]
            for aid in assessment_ids
            for item_id, e in self._extra(aid)["entries"].items()
        }

    def items_with_entries(
        self, assessment_id: int | None
    ) -> list[tuple[MeasureItem, AssessmentEntry | None]]:
        found = {} if assessment_id is None else {e.item_id: e for e in self.entries(assessment_id)}
        return [(m, found.get(m.id)) for m in self.all_measure_items()]

    def put_entries(self, assessment_id: int, entries: list[EntryValues]) -> None:
        stored = self._extra(assessment_id)["entries"]
        for item_id, status, evidence, planned_date in entries:
            stored[item_id] = {"status": status, "evidence": evidence, "planned_date": planned_date}

    def is_editor(self, assessment_id: int, user_id: int) -> bool:
        return user_id in self._extra(assessment_id)["editors"]

    def add_editor(self, assessment_id: int, user_id: int) -> None:
        self._extra(assessment_id)["editors"].add(user_id)

    def db_now(self) -> datetime:
        # DynamoDB には DB の時計がないので、アプリの時計（UTC）。コメント・監査ログも同じ時計。
        # 取引の中では同じ時刻（PostgreSQL の now() と同じ。確定・取り消しで次の取引になる）
        if self._now is None:
            self._now = datetime.now(UTC)
        return self._now

    # ---- コメントと既読 ----

    def _version_of(self, assessment_id: int) -> Assessment:
        key = self._version_keys.get(assessment_id)
        if key is None:
            raise LookupError(f"読んでいない版：{assessment_id}")
        return self._loaded[key].row

    def _comments(self, assessment_id: int) -> list[Comment]:
        pk, _ = self._version_keys[assessment_id]
        found = self._version_of(assessment_id)
        prefix = f"{version_sk(found.version)}#C#"
        # 版を読んだときに一緒に読んだ分があれば、DB を読み直さない
        known_items = self._ecu_items.get(found.ecu_id)
        if known_items is not None:
            items = [i for i in known_items if i["SK"].startswith(prefix)]
        else:
            items = self._query(
                KeyConditionExpression="PK = :pk AND begins_with(SK, :c)",
                ExpressionAttributeValues=serialize({":pk": pk, ":c": prefix}),
                ConsistentRead=True,
            )
        rows = [self._remember(Comment, i, {}) for i in items]
        # 同じ要求の中で足した、まだ書いていないコメントも入れる
        known = {c.id for c in rows}
        rows += [
            loaded.row
            for loaded in self._loaded.values()
            if loaded.rev == NEW
            and isinstance(loaded.row, Comment)
            and loaded.row.assessment_id == assessment_id
            and loaded.row.id not in known
        ]
        return sorted(rows, key=lambda c: c.id)

    def _read_ids(self, user_id: int, assessment_id: int | None) -> set[int]:
        """その人が読んだコメントの番号。版を指定しなければ、全部の版の分を1回で読む"""
        of_version = "" if assessment_id is None else f"{pad(assessment_id)}#"
        items = self._query(
            KeyConditionExpression="PK = :pk AND begins_with(SK, :r)",
            ExpressionAttributeValues=serialize(
                {":pk": f"USER#{user_id}", ":r": f"READ#{of_version}"}
            ),
            ConsistentRead=True,
        )
        return {int(i["comment_id"]) for i in items}

    def comments_of_version(
        self, assessment_id: int, reader_id: int
    ) -> list[tuple[Comment, str, int | None]]:
        """版のコメントと、書いた人の会社名・既読か。既読はコメントごとでなく、版の分を1回の問い合わせで読む"""
        read = self._read_ids(reader_id, assessment_id)
        out = []
        for comment in self._comments(assessment_id):
            author = self.user_by_id(comment.author_id)
            name = self.company(author.company_id).name if author else ""
            out.append((comment, name, reader_id if comment.id in read else None))
        return out

    def question_in_version(self, assessment_id: int, comment_id: int) -> Comment | None:
        """回答の親にできる質問か。同じ版の中だけを探す
        （他社・ほかの ECU の番号は、存在しない番号と同じ扱い）"""
        return next(
            (
                c
                for c in self._comments(assessment_id)
                if c.id == comment_id and c.kind == "question"
            ),
            None,
        )

    def question_of_ecu_exists(self, ecu_id: int, comment_id: int) -> bool:
        return any(
            self.question_in_version(a.id, comment_id) is not None for a in self._versions(ecu_id)
        )

    def add_comment(
        self,
        *,
        assessment_id: int,
        item_id: int | None,
        parent_id: int | None,
        author_id: int,
        kind: str,
        body: str,
        created_at: datetime | None = None,
    ) -> Comment:
        # 版の項目と同じ区画（PK）に置き、版を読むときにコメントもまとめて読めるようにする
        pk, _ = self._version_keys[assessment_id]
        version = self._version_of(assessment_id).version
        comment = Comment(
            id=self._next_id("comment"),
            assessment_id=assessment_id,
            item_id=item_id,
            parent_id=parent_id,
            author_id=author_id,
            kind=kind,
            body=body,
            created_at=created_at or self.db_now(),
        )
        self._put_new((pk, comment_sk(version, comment.id)), comment, {})
        return comment

    def mark_read(self, *, user_id: int, assessment_id: int, up_to_id: int) -> None:
        now = self.db_now().isoformat()
        for c in self._comments(assessment_id):
            if c.id <= up_to_id and c.author_id != user_id:
                self._reads.append(
                    {
                        "PK": f"USER#{user_id}",
                        "SK": f"READ#{pad(assessment_id)}#{pad(c.id)}",
                        "comment_id": c.id,
                        "read_at": now,
                    }
                )

    def _write_reads(self) -> None:
        # 既読は、すでにあれば書かない（最初に読んだ時刻を残す。
        # PostgreSQL の ON CONFLICT DO NOTHING と同じ）
        for item in self._reads:
            try:
                self.client.put_item(
                    TableName=self.names.main,
                    Item=serialize(item),
                    ConditionExpression="attribute_not_exists(PK)",
                )
            except ClientError as exc:
                if exc.response["Error"]["Code"] != "ConditionalCheckFailedException":
                    raise
        self._reads = []

    def unread_counts(self, user_id: int, ecu_ids: Collection[int]) -> dict[int, int]:
        out = {}
        newest = {e: approved[-1] for e in ecu_ids if (approved := self._approved(e))}
        if not newest:
            return out
        # 1つの ECU ならその版の既読だけ、2つ以上なら全部の版の既読を1回で読む
        # （コメントの番号は全体で1つの連番なので、ほかの版の既読が混ざっても取り違えない）
        only = next(iter(newest.values())).id if len(newest) == 1 else None
        read = self._read_ids(user_id, only)
        for ecu_id, latest in newest.items():
            count = sum(
                1 for c in self._comments(latest.id) if c.author_id != user_id and c.id not in read
            )
            if count:
                out[ecu_id] = count
        return out

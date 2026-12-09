"""DynamoDB 用の読み書きの層（SC3-22 の L1。キー設計は docs/dynamodb-design.md）。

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

from dataclasses import dataclass
from datetime import UTC, date, datetime
from typing import Any

from boto3.dynamodb.types import TypeDeserializer, TypeSerializer
from botocore.exceptions import ClientError
from sqlalchemy import inspect

from app.dynamo_tables import TableNames
from app.models import AuditLog, Company, User
from app.repository import Conflict

_ser = TypeSerializer()
_de = TypeDeserializer()

# 取引に入れられる件数の上限（出典：https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis.html）
MAX_TRANSACTION_ITEMS = 100


def pad(n: int) -> str:
    """番号を並びのキーに使えるように、0 で埋めた12桁にする（文字の順＝数の順）"""
    return f"{n:012d}"


# ---- 入れ物（SQLAlchemy の型）と、DynamoDB の項目の変換 ----


def _columns(model: type) -> dict[str, type]:
    return {c.key: c.type.python_type for c in inspect(model).columns}


def _to_attr(value: Any) -> Any:
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, date):
        return value.isoformat()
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


def uniq_key(kind: str, value: str) -> tuple[str, str]:
    return f"UNIQ#{kind}#{value.lower()}", "UNIQ"


@dataclass
class _Loaded:
    row: object
    fields: dict[str, Any]  # 読んだ時（または最後に書いた時）の欄
    rev: int
    index_keys: dict[str, str]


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

    def _remember(self, model: type, item: dict, index_keys: dict[str, str]) -> Any:
        """読んだ項目を入れ物にし、読んだ時の中身を覚える（同じ項目は同じ入れ物を返す）"""
        key = (item["PK"], item["SK"])
        if key in self._loaded:
            return self._loaded[key].row
        row = from_item(model, item)
        self._loaded[key] = _Loaded(
            row=row, fields=to_fields(row), rev=int(item.get("rev", 0)), index_keys=index_keys
        )
        return row

    def _put_new(
        self, key: tuple[str, str], row: object, index_keys: dict[str, str], *, table=None
    ) -> None:
        """新しい項目を commit で書く（同じキーがすでにあれば Conflict）"""
        item = {"PK": key[0], "SK": key[1], "rev": 1, **index_keys, **to_fields(row)}
        self._pending.append(
            {
                "Put": {
                    "TableName": table or self.names.main,
                    "Item": serialize(item),
                    "ConditionExpression": "attribute_not_exists(PK)",
                }
            }
        )
        if table is None or table == self.names.main:
            self._loaded[key] = _Loaded(
                row=row, fields=to_fields(row), rev=0, index_keys=index_keys
            )
            # 新しい項目は上の Put で書くので、変更の書き込みの対象にしない
            self._loaded[key].rev = -1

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

    def _changes(self) -> list[dict]:
        """読んだ項目のうち、変わったものの書き込み（読んだ時の版のままなら書く）"""
        ops = []
        for key, loaded in self._loaded.items():
            if loaded.rev < 0:
                continue
            now = to_fields(loaded.row)
            if now == loaded.fields and key not in self._touched:
                continue
            item = {"PK": key[0], "SK": key[1], "rev": loaded.rev + 1, **loaded.index_keys, **now}
            ops.append(
                {
                    "Put": {
                        "TableName": self.names.main,
                        "Item": serialize(item),
                        "ConditionExpression": "rev = :rev",
                        "ExpressionAttributeValues": serialize({":rev": loaded.rev}),
                    }
                }
            )
        return ops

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
        ops = self._changes() + self._pending
        if len(ops) > MAX_TRANSACTION_ITEMS:
            raise RuntimeError(f"1回の取引に入れられる件数を超えた（{len(ops)} 件）")
        if ops:
            try:
                self.client.transact_write_items(TransactItems=ops)
            except ClientError as exc:
                if exc.response["Error"]["Code"] == "TransactionCanceledException":
                    raise Conflict(
                        "条件つきの書き込みが断られた（同時の操作・一意の決まり）"
                    ) from exc
                raise
        # 書いた中身を「読んだ時の中身」にする（同じ要求の中で続けて書くとき）
        for loaded in self._loaded.values():
            loaded.fields = to_fields(loaded.row)
            loaded.rev = loaded.rev + 1 if loaded.rev >= 0 else 1
        self._pending = []
        self._touched = {}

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
        """読み直して、入れ物の欄を今の値にする。lock：commit で版を上げ、同時の変更と重ねない"""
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
            self._touched[key] = self._loaded[key].rev

    def lock_user_for_update(self, user: User) -> None:
        self.reload_user(user, lock=True)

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

    # ---- 監査ログ（別の表。L4） ----

    def add_audit_log(
        self, *, user_id: int | None, action: str, target: str, ip: str | None
    ) -> None:
        log = AuditLog(
            id=self._next_id("audit"),
            user_id=user_id,
            action=action,
            target=target,
            ip=ip,
            created_at=datetime.now(UTC),
        )
        self._put_new(("AUDIT", pad(log.id)), log, {}, table=self.names.audit)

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

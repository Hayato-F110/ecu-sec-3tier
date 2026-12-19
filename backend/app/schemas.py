"""API の入力と出力の形（Pydantic）。形の誤りは 422 になる。"""

import re
from datetime import date, datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator

from app.models import INVISIBLE_SPACES

EntryStatus = Literal["done", "in_progress", "not_done", "not_applicable"]
EVIDENCE_MAX = 2000


def storable_text(value: str) -> str:
    """DB に保存でき、応答で返せる文字だけを許す。

    PostgreSQL の text は NUL 文字を保存できず、片割れのサロゲートは UTF-8 にできない。
    どちらも入口で断る（断らないと DB や応答の作成で 500 になる）。
    """
    if "\x00" in value or any(0xD800 <= ord(c) <= 0xDFFF for c in value):
        raise ValueError("使えない文字が含まれています")
    return value


StorableText = Annotated[str, Field(max_length=EVIDENCE_MAX), AfterValidator(storable_text)]

# 空白（半角・全角・改行など）と見えない文字以外が1つ以上あるか。DB の制約（models.NOT_BLANK）の
# 見えない文字の集まりを使い、API で先に断る（DB の制約に当たって 500 にしない）。Python の \s は
# PostgreSQL の [:space:] より少し広い（U+001C〜U+001F・U+0085 も空白と数える）ので、
# API のほうが厳しい
VISIBLE = re.compile(f"[^\\s{INVISIBLE_SPACES}]")


def has_visible(value: str | None) -> bool:
    return value is not None and VISIBLE.search(value) is not None


def not_blank(value: str) -> str:
    if not has_visible(value):
        raise ValueError("空白だけにはできません")
    return value


ReasonText = Annotated[StorableText, AfterValidator(not_blank)]


class EcuSummary(BaseModel):
    id: int
    name: str
    part_no: str
    vehicle_model: str
    latest_version: int | None
    latest_status: str | None
    # 最新の承認済みの版の、メーカーの確認状況（修正依頼中を一覧に出す）。未読の件数は見る人ごと
    review_status: str | None
    unread_count: int


class EntryIn(BaseModel):
    # 決められていない項目は受け付けない（打ち間違いを黙って捨てない）
    model_config = ConfigDict(extra="forbid")

    item_id: int
    status: EntryStatus
    evidence: StorableText
    planned_date: date | None = None

    @model_validator(mode="after")
    def planned_date_only_when_open(self) -> EntryIn:
        if self.planned_date is not None and self.status not in ("in_progress", "not_done"):
            raise ValueError("対応予定日は、対応中・未対応のときだけ入力できます")
        return self


# 読んだ時の応答の「中身の印」（ecus.revision_of）。必須（付け忘れを通すと、知らせなく
# 上書きしたり、見ていない中身を承認したりするため）
Revision = Annotated[str, Field(pattern="^[0-9a-f]{64}$")]


class DraftIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    entries: Annotated[list[EntryIn], Field(min_length=1)]
    revision: Revision

    @model_validator(mode="after")
    def no_duplicate_items(self) -> DraftIn:
        ids = [e.item_id for e in self.entries]
        if len(ids) != len(set(ids)):
            raise ValueError("同じ対策項目が2回あります")
        return self


class NoFieldsIn(BaseModel):
    """申請の本文。なくても {} でもよいが、余計な欄（submitted_by など）は 422。
    記録する人は、本文ではなくログインした本人に決める"""

    model_config = ConfigDict(extra="forbid")


class ApproveIn(BaseModel):
    """承認の本文。承認する人は、本文ではなくログインした本人に決める"""

    model_config = ConfigDict(extra="forbid")

    revision: Revision


class RejectIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reason: ReasonText
    revision: Revision


# 確認者が画面で見ていた版の番号。記録する版は API が決める（最新の承認済みの版）。
# 番号が違えば、見ていない版に記録しないよう 409（見ている間に新しい版が承認されたとき）
SeenVersion = Annotated[int, Field(strict=True, ge=1)]


class ConfirmIn(BaseModel):
    """メーカーの確認完了。理由の欄はない"""

    model_config = ConfigDict(extra="forbid")

    result: Literal["confirmed"]
    version: SeenVersion


class ChangeRequestIn(BaseModel):
    """メーカーの修正依頼。理由が必須（空白だけ・長すぎるのは 422）"""

    model_config = ConfigDict(extra="forbid")

    result: Literal["change_requested"]
    version: SeenVersion
    reason: ReasonText


# ---- コメント（SC3-15） ----

# 本文の番号。PostgreSQL の BIGINT を超えると DB で 500 になるので、入口で止める
RowId = Annotated[int, Field(strict=True, ge=1, le=2**63 - 1)]


class QuestionIn(BaseModel):
    """メーカーの質問。item_id がなければ ECU 全体への質問"""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["question"]
    version: SeenVersion
    item_id: RowId | None = None
    body: ReasonText


class AnswerIn(BaseModel):
    """サプライヤの回答。対策項目は質問と同じにする（本文では決められない）"""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["answer"]
    parent_id: RowId
    body: ReasonText


class ReadIn(BaseModel):
    """画面で見た、いちばん大きいコメントの番号"""

    model_config = ConfigDict(extra="forbid")

    up_to_id: RowId


class UnreadOut(BaseModel):
    unread_count: int


class CommentOut(BaseModel):
    id: int
    kind: str
    item_id: int | None
    body: str
    # 書いた人は会社の名前だけ（メールアドレス・利用者の番号は返さない）
    company_name: str
    created_at: datetime
    unread: bool


class ThreadOut(CommentOut):
    answers: list[CommentOut]


class MatrixItem(BaseModel):
    id: int
    code: str
    title: str


class CommentsView(BaseModel):
    # どの ECU のコメントか（別の ECU を開いたまま質問しないように）
    ecu_name: str
    part_no: str
    version: int | None
    # 質問の対象に選べる対策項目（全社共通のマスタ）。承認済みの版がなければ空
    items: list[MatrixItem]
    threads: list[ThreadOut]
    # この ECU の承認済みの版の番号（小さい順）。前の版のコメントを選ぶのに使う（SC3-57）
    approved_versions: list[int] = []


class ReviewOut(BaseModel):
    ecu_id: int
    version: int
    review_status: str


class AssessmentOut(BaseModel):
    id: int
    version: int
    status: str
    # 状態が差し戻しのときだけ入る。差し戻しのあと保存しても DB には前の理由が残るので、
    # 古い理由を今の差し戻しと読み違えないように、API が返すかを決める
    reject_reason: str | None = None


class EntryOut(BaseModel):
    """対策項目ごとの入力。まだ入力のない項目は status・evidence が空（null）。"""

    item_id: int
    code: str
    title: str
    status: str | None
    evidence: str | None
    planned_date: date | None


class AssessmentView(BaseModel):
    assessment: AssessmentOut | None
    entries: list[EntryOut]
    # 中身の印（SC3-51）。画面は値の意味を読まず、保存のときにそのまま送り返す
    revision: str
    # ログインした人がこの版を差し戻せるか（承認者で、申請者・保存した人でなく、承認待ち）と、
    # 承認できるか（それに加えて全項目が入力済み。SC3-53）。
    # 画面はこの欄でボタンを出し分ける（決まりを API の1か所に置く）
    can_approve: bool = False
    can_reject: bool = False
    # この ECU の承認済みの版の番号（小さい順）。画面が前の承認済みの版を読むのに使う（SC3-17 B）
    approved_versions: list[int] = []


class VersionView(BaseModel):
    """承認済みの版の中身（読むだけ。SC3-17 B）。その版のあとに登録した対策項目は空（null）"""

    version: int
    # 承認済みの版では必ず入っている（DB の制約 approved_fields）。型の上だけ空を許す
    approved_at: datetime | None
    entries: list[EntryOut]


# ---- 一括確認マトリクス（メーカー用）。返す欄はここで決めたものだけ ----
# 根拠の説明・対応予定日・差し戻しの理由・申請者・承認者は、承認済みの版でも返さない
# （docs/test-plans/SC3-11.md）。欄を足すときは、テストの決めた集合も直す


class MatrixCell(BaseModel):
    item_id: int
    status: str | None


class MatrixRow(BaseModel):
    """1つの ECU。版・確認状況・セルは、最新の承認済みの版から取る。なければすべて空。"""

    ecu_id: int
    supplier_id: int
    supplier_name: str
    ecu_name: str
    part_no: str
    vehicle_model: str
    version: int | None
    review_status: str | None
    unread_count: int
    cells: list[MatrixCell]


class MatrixView(BaseModel):
    items: list[MatrixItem]
    rows: list[MatrixRow]


# ---- ログイン（SC3-12） ----


class LoginIn(BaseModel):
    # 知らない項目（role など）は 422。送られた値は応答に返さない（app.main の validation_error）
    model_config = ConfigDict(extra="forbid")

    # 長さの上限：メールアドレスは users.email と同じ 254。パスワードは大きな本文で遅くしないため
    email: Annotated[str, Field(max_length=254), AfterValidator(storable_text)]
    password: Annotated[str, Field(max_length=1024), AfterValidator(storable_text)]


# ---- ユーザー管理（SC3-16） ----

Role = Literal["sys_admin", "reviewer", "supplier_admin", "editor", "approver"]


class UserCreateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # 形と中身は API の中で調べる（理由を日本語の文で返すため）
    email: str
    password: str
    role: Role
    company_id: RowId | None = None


class UserPatchIn(BaseModel):
    """役割と有効・無効だけ。null は「変えない」と読み違えないよう断る"""

    model_config = ConfigDict(extra="forbid")

    role: Role | None = None
    is_active: Annotated[bool, Field(strict=True)] | None = None

    @model_validator(mode="after")
    def has_values(self) -> UserPatchIn:
        if not self.model_fields_set or any(
            getattr(self, name) is None for name in self.model_fields_set
        ):
            raise ValueError("役割か、有効・無効を指定してください")
        return self


class UserOut(BaseModel):
    id: int
    company_id: int
    company_name: str
    email: str
    role: str
    is_active: bool
    is_me: bool
    # 続けての失敗で、今ログインを止められているか（SC3-92）。期限と失敗の数は出さない
    login_locked: bool


class CompanyOut(BaseModel):
    id: int
    name: str
    type: str


# ---- マスタ管理（SC3-16 ②）。文字の値は、理由を日本語の文で返すため API の中で調べる ----


class CompanyCreateIn(BaseModel):
    """種類は選べない（いつもサプライヤ。メーカーの会社を増やすと、全社を見られる人が増えるため）"""

    model_config = ConfigDict(extra="forbid")

    name: str


class EcuCreateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    supplier_id: RowId
    name: str
    part_no: str
    vehicle_model: str


class MeasureItemCreateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str
    title: str
    description: str
    sort_order: Annotated[int, Field(strict=True, ge=0, le=100_000)]


class EcuMasterOut(BaseModel):
    id: int
    supplier_id: int
    supplier_name: str
    name: str
    part_no: str
    vehicle_model: str


class MeasureItemOut(BaseModel):
    id: int
    code: str
    title: str
    description: str
    sort_order: int


class UsersView(BaseModel):
    users: list[UserOut]
    # 追加のときに選べる会社（サプライヤ管理者には自社だけ）
    companies: list[CompanyOut]


class PasswordChangeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    current_password: str  # 長さは API の中で見る（長すぎる値も、失敗として記録する）
    new_password: str


class PasswordChangedOut(BaseModel):
    changed: bool


class TokenOut(BaseModel):
    access_token: str
    # 種類の名前で、秘密の値ではない
    token_type: Literal["bearer"] = "bearer"  # noqa: S105
    expires_in: int  # 秒
    # 画面がログインのあとに移る先を選ぶため（メーカーはマトリクス、サプライヤは自社 ECU 一覧）。
    # 権限の判断には使わない（API が毎回 DB の役割で判断する）
    role: str


# ---- 監査ログ（SC3-16 ③）。読むだけ ----


class AuditLogActor(BaseModel):
    id: int
    email: str
    company_name: str | None


class AuditLogOut(BaseModel):
    id: int
    created_at: datetime
    user: AuditLogActor | None  # した人がいない行（いない利用者のログインの失敗）は空
    action: str
    target: str
    ip: str | None


class AuditLogPage(BaseModel):
    items: list[AuditLogOut]
    next_before_id: int | None  # 続きを読むときの before_id。続きがなければ空

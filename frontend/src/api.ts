// API を呼ぶ関数。応答の形は backend/app/schemas.py に合わせて手で書く（API が3つだけのため。
// API が増える Day 7 以降に、OpenAPI からの自動生成を見直す）。
// パスは「/api/…」で、画面と同じオリジンに送る（nginx・開発用のサーバーが API へ中継する）。

export type EntryStatus =
  "done" | "in_progress" | "not_done" | "not_applicable";
export type AssessmentStatus = "draft" | "pending" | "rejected" | "approved";

export type EcuSummary = {
  id: number;
  name: string;
  part_no: string;
  vehicle_model: string;
  latest_version: number | null;
  latest_status: AssessmentStatus | null;
  /** 最新の承認済みの版の、メーカーの確認状況 */
  review_status: ReviewStatus | null;
  unread_count: number;
};

/** 保存で送る1項目（schemas.py の EntryIn） */
export type EntryIn = {
  item_id: number;
  status: EntryStatus;
  evidence: string;
  planned_date: string | null;
};

/** 取得で受け取る1項目。まだ入力のない項目は status・evidence が null（schemas.py の EntryOut） */
export type EntryOut = {
  item_id: number;
  code: string;
  title: string;
  status: EntryStatus | null;
  evidence: string | null;
  planned_date: string | null;
};

export type AssessmentView = {
  assessment: {
    id: number;
    version: number;
    status: AssessmentStatus;
    /** 差し戻しの理由。状態が差し戻しのときだけ API が入れる（SC3-14） */
    reject_reason?: string | null;
  } | null;
  entries: EntryOut[];
  /** 中身の印（SC3-51）。保存のときにそのまま送り返す。違えば、ほかの人が先に保存した（409） */
  revision: string;
  /** ログインした人がこの版を承認・差し戻しできるか。決めるのは API（SC3-14 の決めたこと5、SC3-53） */
  can_approve?: boolean;
  can_reject?: boolean;
  /** この ECU の承認済みの版の番号（小さい順。SC3-17 B） */
  approved_versions?: number[];
};

/** 承認済みの版の中身（schemas.py の VersionView。読むだけ。SC3-17 B） */
export type VersionView = {
  version: number;
  approved_at: string | null;
  entries: EntryOut[];
};

export type ReviewStatus = "unreviewed" | "confirmed" | "change_requested";

/** 一括確認マトリクス（schemas.py の MatrixView）。cells は items と同じ並び順。
 *  承認済みの版がない ECU は version・review_status・各セルの status が null */
export type MatrixView = {
  items: { id: number; code: string; title: string }[];
  rows: {
    ecu_id: number;
    supplier_id: number;
    supplier_name: string;
    ecu_name: string;
    part_no: string;
    vehicle_model: string;
    version: number | null;
    review_status: ReviewStatus | null;
    unread_count: number;
    cells: { item_id: number; status: EntryStatus | null }[];
  }[];
};

/** コメント（schemas.py の CommentOut・ThreadOut・CommentsView）。書いた人は会社の名前だけ */
export type CommentKind = "question" | "answer" | "change_request";

export type CommentOut = {
  id: number;
  kind: CommentKind;
  item_id: number | null;
  body: string;
  company_name: string;
  created_at: string;
  unread: boolean;
};

export type CommentsView = {
  ecu_name: string;
  part_no: string;
  /** 最新の承認済みの版の番号。なければ null */
  version: number | null;
  /** 質問の対象に選べる対策項目（承認済みの版がなければ空） */
  items: { id: number; code: string; title: string }[];
  threads: (CommentOut & { answers: CommentOut[] })[];
  /** この ECU の承認済みの版の番号（小さい順）。前の版のコメントを選ぶのに使う（SC3-57） */
  approved_versions?: number[];
};

/** メーカーの確認（schemas.py の ConfirmIn・ChangeRequestIn）。version は見ている版の番号 */
export type ReviewIn =
  | { result: "confirmed"; version: number }
  | { result: "change_requested"; version: number; reason: string };

/** 送るコメント（schemas.py の QuestionIn・AnswerIn）。質問には、見ている版の番号が要る */
export type CommentIn =
  | { kind: "question"; version: number; body: string; item_id?: number }
  | { kind: "answer"; parent_id: number; body: string };

/** ユーザー管理（schemas.py の UserOut・UsersView。SC3-16） */
export type Role =
  "sys_admin" | "reviewer" | "supplier_admin" | "editor" | "approver";

export type UserRow = {
  id: number;
  company_id: number;
  company_name: string;
  email: string;
  role: Role;
  is_active: boolean;
  is_me: boolean;
  /** 続けて10回の失敗で、今ログインを止められているか（SC3-92） */
  login_locked: boolean;
};

export type UsersView = {
  users: UserRow[];
  /** 追加のときに選べる会社（サプライヤ管理者には自社だけ） */
  companies: { id: number; name: string; type: "oem" | "supplier" }[];
};

export const ROLE_LABELS: Record<Role, string> = {
  sys_admin: "システム管理者",
  reviewer: "確認者",
  supplier_admin: "サプライヤ管理者",
  editor: "入力者",
  approver: "承認者",
};

/** 会社の種類ごとに付けられる役割（決めるのは API。画面は選べるものだけを出す） */
export const ROLES_OF: Record<"oem" | "supplier", Role[]> = {
  oem: ["sys_admin", "reviewer"],
  supplier: ["supplier_admin", "editor", "approver"],
};

/** API の失敗。status は HTTP の状態コード、details は 422 の項目ごとの msg */
export class ApiError extends Error {
  readonly status: number;
  readonly details: string[];

  constructor(status: number, details: string[]) {
    super(`API の呼び出しに失敗しました（${status}）`);
    this.name = "ApiError";
    this.status = status;
    this.details = details;
  }
}

/** 見る権限がない・見えない。前に読んだ内容も画面に残さない */
export const isHidden = (error: unknown) =>
  error instanceof ApiError && (error.status === 403 || error.status === 404);

/** API の理由（detail）を画面に並べる状態コード。保存が重なった 409 と承認待ちの 409 のように、
 *  同じ状態コードでも理由が違うため。401・403・404 は画面の決まった文言だけにする */
const SHOW_DETAILS = new Set([409, 422]);

/** 応答の理由を取り出す。{"detail": "文章"} はその文章、{"detail": [{"msg": …}, …]} は msg だけ。形が違えば空 */
const detailsOf = (body: unknown): string[] => {
  if (typeof body !== "object" || body === null || !("detail" in body))
    return [];
  const { detail } = body;
  if (typeof detail === "string") return [detail];
  if (!Array.isArray(detail)) return [];
  return detail.flatMap((d: unknown) =>
    typeof d === "object" &&
    d !== null &&
    "msg" in d &&
    typeof d.msg === "string"
      ? [d.msg]
      : [],
  );
};

/** ログインの API 以外が 401 を返したときの処理（App がトークンを捨てて /login に移す） */
let onUnauthorized: ((sentToken: string) => void) | null = null;

/** 401 の処理を登録する。処理には、401 になった要求で送ったトークンを渡す
 *  （ログインし直したあとに届いた、古いトークンの要求の 401 を見分けるため） */
export const setUnauthorizedHandler = (
  handler: ((sentToken: string) => void) | null,
) => {
  onUnauthorized = handler;
};

/** 応答を読む。失敗なら ApiError。JSON でない本文でも落ちない */
const readResponse = async <T>(response: Response): Promise<T> => {
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok)
    throw new ApiError(
      response.status,
      SHOW_DETAILS.has(response.status) ? detailsOf(body) : [],
    );
  return body as T;
};

/** ログインした人として API を呼ぶ。トークンは Authorization: Bearer で送る */
const request = async <T>(
  token: string,
  path: string,
  init: RequestInit = {},
): Promise<T> => {
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  const response = await fetch(path, { ...init, headers });
  // 期限切れ・無効になった利用者など。トークンを捨てて、ログインし直してもらう
  if (response.status === 401) onUnauthorized?.(token);
  return readResponse<T>(response);
};

/** ログイン。成功ならトークンを返す。失敗の 401 は「ログインし直し」の処理を呼ばない
 *  （ログイン画面のまま、違うことだけを伝える） */
/** ログインした人。メモリーだけに置く（App） */
export type Session = { token: string; email: string; role: string };

/** メーカーの役割。ログインのあとはマトリクスへ（自社 ECU 一覧はサプライヤ用で、メーカーには 403） */
export const OEM_ROLES = new Set(["sys_admin", "reviewer"]);

/** ユーザー管理の画面を出す役割（API は毎回 DB の役割で判断する） */
export const ADMIN_ROLES = new Set(["sys_admin", "supplier_admin"]);

export const homeOf = (role: string) => (OEM_ROLES.has(role) ? "/matrix" : "/");

export const login = async (
  email: string,
  password: string,
): Promise<Session> => {
  const response = await fetch("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const body = await readResponse<{ access_token: string; role: string }>(
    response,
  );
  return { token: body.access_token, email, role: body.role };
};

export const listEcus = (token: string) =>
  request<EcuSummary[]>(token, "/api/ecus");

/** 一括確認マトリクスの条件（SC3-17）。空・省略は「すべて」。どの行が当たるかは API が決める */
export type MatrixFilters = {
  supplierId?: string;
  reviewStatus?: "" | ReviewStatus;
  itemStatus?: "" | EntryStatus;
};

/** 条件を問い合わせの文字にする（空の条件は送らない）。条件がなければ "" */
const matrixQuery = (filters: MatrixFilters) => {
  const params = new URLSearchParams();
  if (filters.supplierId) params.set("supplier_id", filters.supplierId);
  if (filters.reviewStatus) params.set("review_status", filters.reviewStatus);
  if (filters.itemStatus) params.set("item_status", filters.itemStatus);
  const query = params.toString();
  return query === "" ? "" : `?${query}`;
};

export const getMatrix = (token: string, filters: MatrixFilters = {}) =>
  request<MatrixView>(token, `/api/matrix${matrixQuery(filters)}`);

/** 保存のための一時的な住所を取り消すまでの時間（ミリ秒） */
const REVOKE_DELAY_MS = 1000;

/** 今の条件の CSV を読み、ブラウザに保存させる。失敗なら ApiError（表示は画面が決める） */
export const downloadMatrixCsv = async (
  token: string,
  filters: MatrixFilters = {},
): Promise<void> => {
  const headers = new Headers({ Authorization: `Bearer ${token}` });
  const response = await fetch(`/api/matrix.csv${matrixQuery(filters)}`, {
    headers,
  });
  if (response.status === 401) onUnauthorized?.(token);
  // 失敗の本文は JSON なので、いつもの読み方で ApiError にする
  if (!response.ok) await readResponse<never>(response);
  const url = URL.createObjectURL(await response.blob());
  // リンクは画面に置いてから押す（置いていないリンクの click を無視するブラウザがある）。
  // 一時的な住所は、押したあと少し待ってから取り消す（ブラウザによっては、押したあとで保存のための
  // 読み込みが始まり、すぐ取り消すと保存されない）。SC3-17 レビュー1回目の1・3
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "matrix.csv";
  anchor.hidden = true;
  document.body.append(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
  }
};

export const getAssessment = (token: string, ecuId: number) =>
  request<AssessmentView>(token, `/api/ecus/${ecuId}/assessment`);

/** 下書きの保存。revision は、入力を読んだ時の応答の印（SC3-51） */
export const saveDraft = (
  token: string,
  ecuId: number,
  entries: EntryIn[],
  revision: string,
) =>
  request<AssessmentView>(token, `/api/ecus/${ecuId}/draft`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ entries, revision }),
  });

/** 承認申請（入力者）・承認・差し戻し（承認者）。記録する人はログインした本人で、本文で送らない（SC3-14） */
const postWorkflow = (
  token: string,
  ecuId: number,
  action: "submit" | "approve" | "reject",
  body?: unknown,
) =>
  request<AssessmentView>(token, `/api/ecus/${ecuId}/${action}`, {
    method: "POST",
    ...(body === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
  });

export const submitAssessment = (token: string, ecuId: number) =>
  postWorkflow(token, ecuId, "submit");

/** 承認・差し戻しの revision は、承認者が見ていた応答の印（今の中身と違えば 409） */
export const approveAssessment = (
  token: string,
  ecuId: number,
  revision: string,
) => postWorkflow(token, ecuId, "approve", { revision });

export const rejectAssessment = (
  token: string,
  ecuId: number,
  reason: string,
  revision: string,
) => postWorkflow(token, ecuId, "reject", { reason, revision });

const postJson = <T>(token: string, path: string, body: unknown) =>
  request<T>(token, path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export const reviewEcu = (token: string, ecuId: number, review: ReviewIn) =>
  postJson<unknown>(token, `/api/matrix/ecus/${ecuId}/review`, review);

/** version がなければ最新の承認済みの版。前の版は読むだけ（未読の印は付かない） */
export const getComments = (token: string, ecuId: number, version?: number) =>
  request<CommentsView>(
    token,
    `/api/ecus/${ecuId}/comments${version === undefined ? "" : `?version=${version}`}`,
  );

export const getVersion = (token: string, ecuId: number, version: number) =>
  request<VersionView>(token, `/api/ecus/${ecuId}/versions/${version}`);

export const addComment = (token: string, ecuId: number, comment: CommentIn) =>
  postJson<CommentOut>(token, `/api/ecus/${ecuId}/comments`, comment);

/** 画面で見た番号（upToId）までを、自分だけ既読にする */
export const markRead = (token: string, ecuId: number, upToId: number) =>
  postJson<{ unread_count: number }>(
    token,
    `/api/ecus/${ecuId}/comments/read`,
    { up_to_id: upToId },
  );

const sendJson = <T>(
  token: string,
  method: "PATCH" | "PUT",
  path: string,
  body: unknown,
) =>
  request<T>(token, path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export const listUsers = (token: string) =>
  request<UsersView>(token, "/api/users");

/** company_id はシステム管理者だけが送る（サプライヤ管理者は自社に決まる） */
export const createUser = (
  token: string,
  user: { email: string; password: string; role: Role; company_id?: number },
) => postJson<UserRow>(token, "/api/users", user);

export const patchUser = (
  token: string,
  userId: number,
  change: { role: Role } | { is_active: boolean },
) => sendJson<UserRow>(token, "PATCH", `/api/users/${userId}`, change);

/** ログインの止めを解く（失敗の数も 0 に戻る。SC3-92） */
export const unlockLogin = (token: string, userId: number) =>
  request<UserRow>(token, `/api/users/${userId}/login-lock`, {
    method: "DELETE",
  });

export const changePassword = (
  token: string,
  current_password: string,
  new_password: string,
) =>
  sendJson<{ changed: boolean }>(token, "PUT", "/api/me/password", {
    current_password,
    new_password,
  });

/** マスタ管理（SC3-16 ②）。API はシステム管理者だけに 200 を返す */
export type CompanyRow = { id: number; name: string; type: "oem" | "supplier" };
export type EcuMasterRow = {
  id: number;
  supplier_id: number;
  supplier_name: string;
  name: string;
  part_no: string;
  vehicle_model: string;
};
export type MeasureItemRow = {
  id: number;
  code: string;
  title: string;
  description: string;
  sort_order: number;
};
export type MasterView = {
  companies: CompanyRow[];
  ecus: EcuMasterRow[];
  items: MeasureItemRow[];
};

/** マスタ管理の画面を出す役割（API は毎回 DB の役割で判断する） */
export const MASTER_ROLES = new Set(["sys_admin"]);

/** 3つの一覧をまとめて読む。1つでも失敗したら、その失敗にする（一部だけの表示をしない） */
export const getMaster = async (token: string): Promise<MasterView> => {
  const [companies, ecus, items] = await Promise.all([
    request<CompanyRow[]>(token, "/api/companies"),
    request<EcuMasterRow[]>(token, "/api/ecus-master"),
    request<MeasureItemRow[]>(token, "/api/measure-items"),
  ]);
  return { companies, ecus, items };
};

/** 種類は送らない（API がサプライヤに決める） */
export const createCompany = (token: string, company: { name: string }) =>
  postJson<CompanyRow>(token, "/api/companies", company);

export const createEcu = (
  token: string,
  ecu: {
    supplier_id: number;
    name: string;
    part_no: string;
    vehicle_model: string;
  },
) => postJson<EcuMasterRow>(token, "/api/ecus-master", ecu);

export const createMeasureItem = (
  token: string,
  item: Omit<MeasureItemRow, "id">,
) => postJson<MeasureItemRow>(token, "/api/measure-items", item);

/** 監査ログ（SC3-16 ③）。API はシステム管理者だけに 200 を返す。読むだけ */
export type AuditLogRow = {
  id: number;
  created_at: string;
  /** した人がいない行（いない利用者のログインの失敗）は null */
  user: { id: number; email: string; company_name: string | null } | null;
  action: string;
  target: string;
  ip: string | null;
};
export type AuditLogPage = {
  items: AuditLogRow[];
  /** 続きを読むときの before_id。続きがなければ null */
  next_before_id: number | null;
};

/** 監査ログの画面を出す役割（API は毎回 DB の役割で判断する） */
export const AUDIT_ROLES = new Set(["sys_admin"]);

/** 操作の日本語の名前（docs/spec.md「監査ログの action」）。ここにない action はそのまま出す */
export const AUDIT_ACTION_LABELS: Record<string, string> = {
  login_succeeded: "ログイン",
  login_failed: "ログインの失敗",
  login_locked: "ログインの停止（続けて10回の失敗）",
  login_unlocked: "ログインの止めの解除",
  create_draft_version: "新しい版の作成",
  save_draft: "下書きの保存",
  reopen_rejected: "差し戻しの版を下書きに戻す",
  submit: "承認申請",
  approve: "承認",
  reject: "差し戻し",
  confirm: "確認完了",
  request_change: "修正依頼",
  comment_question: "質問のコメント",
  comment_answer: "回答のコメント",
  comment_change_request: "修正依頼のコメント",
  user_created: "利用者の追加",
  user_role_changed: "役割の変更",
  user_activated: "利用者の有効化",
  user_deactivated: "利用者の無効化",
  password_changed: "パスワードの変更",
  password_change_failed: "パスワードの変更の失敗",
  company_created: "会社の登録",
  ecu_created: "ECU の登録",
  measure_item_created: "対策項目の登録",
};

/** 自分の持ち物の名前だけを引く（"constructor" などで、ほかの値を返さない） */
export const auditActionLabel = (action: string) =>
  Object.hasOwn(AUDIT_ACTION_LABELS, action)
    ? AUDIT_ACTION_LABELS[action]
    : action;

/** 番号の大きい順に100件。続きは前のページの next_before_id を渡す */
export const getAuditLogs = (token: string, beforeId: number | null = null) =>
  request<AuditLogPage>(
    token,
    beforeId === null
      ? "/api/audit-logs"
      : `/api/audit-logs?before_id=${beforeId}`,
  );

/** 操作は終わったが、そのあとの読み直しに失敗した（操作の失敗と区別して伝える） */
export class ReloadError extends Error {
  constructor(public readonly reason: unknown) {
    super(
      `操作は終わりました。一覧を読み直せませんでした（${messageOf(reason)}）`,
    );
  }
}

/** 失敗をオーナーに見せる文言。画面で隠すのではなく、API の判断をそのまま伝える */
export const messageOf = (error: unknown): string => {
  if (error instanceof ReloadError) return error.message;
  if (!(error instanceof ApiError))
    return "通信に失敗しました。API が動いているか確かめてください";
  switch (error.status) {
    case 401:
      return "ログインしてください";
    case 403:
      return "この操作の権限がありません";
    case 404:
      return "見つかりません";
    case 409:
      // 理由（承認待ち・保存の重なり・未入力の項目など）は、API の detail を ErrorMessage が下に並べる。
      // 保存のほか申請・承認でも出るので「保存」に限らない言い方にする（SC3-14）
      return "操作できませんでした";
    case 422:
      return "入力を確かめてください";
    default:
      return `API の呼び出しに失敗しました（${error.status}）`;
  }
};

export const STATUS_LABELS: Record<EntryStatus, string> = {
  done: "対応済み",
  in_progress: "対応中",
  not_done: "未対応",
  not_applicable: "対象外",
};

export const ASSESSMENT_LABELS: Record<AssessmentStatus, string> = {
  draft: "下書き",
  pending: "承認待ち",
  rejected: "差し戻し",
  approved: "承認済み",
};

export const COMMENT_LABELS: Record<CommentKind, string> = {
  question: "質問",
  answer: "回答",
  change_request: "修正依頼",
};

export const REVIEW_LABELS: Record<ReviewStatus, string> = {
  unreviewed: "未確認",
  confirmed: "確認完了",
  change_requested: "修正依頼中",
};

/** 「版 2：承認待ち」の形 */
export const versionLabel = (version: number, status: AssessmentStatus) =>
  `版 ${version}：${ASSESSMENT_LABELS[status] ?? status}`;

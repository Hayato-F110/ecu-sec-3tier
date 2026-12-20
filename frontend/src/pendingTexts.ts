// 書きかけのコメント（質問・回答・修正依頼の理由）の置き場。App.tsx が1つ作り、Comments.tsx・Matrix.tsx・
// ReviewCell.tsx・LeftTexts.tsx が読み書きする。画面を移る・期限切れでログインし直すときに、文を失わないため
import {
  useLayoutEffect,
  useReducer,
  useState,
  useSyncExternalStore,
} from "react";

/** 書きかけの文の見出し（どの欄の文か）。1つでも違えば別の文として扱う。
 *  回答は質問の番号で決まる（質問は1つの版に属する）。version は「前の版の文か」を見るために持つ */
export type Slot =
  | { kind: "question" | "reason"; ecuId: number; version: number }
  | { kind: "answer"; ecuId: number; version: number; questionId: number };

/** item は質問の対象（"" は ECU 全体） */
export type PendingText = { slot: Slot; body: string; item: string };

export const slotKey = (slot: Slot) =>
  slot.kind === "answer"
    ? `answer:${slot.ecuId}:${slot.questionId}`
    : `${slot.kind}:${slot.ecuId}:${slot.version}`;

/** 1人分の、書きかけのコメントの置き場。画面の部品が消えても文が残る。
 *  メモリーだけに置く（PC を共有したときに、前の人の文をブラウザの保存場所に残さない）。
 *  人が替わったら中身を消すのではなく、置き場ごと作り直す（前の人の部品があとから書いても混ざらない） */
export class PendingTexts {
  readonly email: string;
  private texts: ReadonlyMap<string, PendingText> = new Map();
  private readonly listeners = new Set<() => void>();

  constructor(email = "") {
    this.email = email;
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly snapshot = () => this.texts;

  /** 文と対象を書く。どちらも空なら置かない */
  write(slot: Slot, body: string, item = "") {
    const next = new Map(this.texts);
    if (body === "" && item === "") next.delete(slotKey(slot));
    else next.set(slotKey(slot), { slot, body, item });
    this.texts = next;
    for (const listener of this.listeners) listener();
  }

  /** 送れた文を消す。送っている間に書き直されていたら、消さない */
  removeSent(slot: Slot, body: string) {
    if (this.texts.get(slotKey(slot))?.body === body) this.write(slot, "");
  }
}

/** 置き場の中身。書かれるたびに描き直す。
 *  useSyncExternalStore の購読は、欄が画面に出たあとに少し遅れて始まる。その間に書かれると
 *  部品が気づかず、ボタンが押せないままになる。そこで、欄が画面に出るのと同じ処理の中
 *  （useLayoutEffect）でも購読し、すき間をなくす */
export const usePendingTexts = (store: PendingTexts) => {
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useLayoutEffect(() => store.subscribe(redraw), [store]);
  return useSyncExternalStore(store.subscribe, store.snapshot);
};

/** 渡された置き場か、なければこの部品だけの置き場 */
export const useStore = (given?: PendingTexts) => {
  const [own] = useState(() => new PendingTexts());
  return given ?? own;
};

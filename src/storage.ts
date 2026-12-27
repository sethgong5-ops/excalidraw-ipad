/**
 * 把画存在这台设备上（浏览器自带的 IndexedDB），关掉再打开还在，没网也能用。
 * 同步是在这之上多做的一步（sync.ts），不开同步时画就只在这里。
 */
import type { Prefs } from "./canvas";
import type { Viewport } from "./gesture";
import type { Stroke } from "./model";
import type { SyncMeta } from "./sync";

export interface SavedBoard {
  strokes: Stroke[];
  /** 画布停在哪、缩放多少。 */
  view: Viewport;
  /** 上次用的工具、颜色、粗细。 */
  prefs: Prefs;
  /** 同步到哪一步了。没开同步时为 null。 */
  sync: SyncMeta | null;
  savedAt: number;
}

const DB_NAME = "board";
const STORE = "kv";
const KEY = "current";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function loadBoard(): Promise<SavedBoard | null> {
  try {
    const db = await openDb();
    try {
      return await new Promise((resolve, reject) => {
        const request = db.transaction(STORE, "readonly").objectStore(STORE).get(KEY);
        request.onsuccess = () => resolve((request.result as SavedBoard) ?? null);
        request.onerror = () => reject(request.error);
      });
    } finally {
      db.close();
    }
  } catch {
    // 读不出来（比如浏览器的无痕模式）就当没有存过，照常打开一张空的。
    return null;
  }
}

export async function saveBoard(saved: SavedBoard): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(saved, KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

/**
 * 自动保存。画一有变动就调用 schedule()：
 * 停手 400 毫秒后存一次；一直不停手的话，最迟 3 秒也存一次。
 * 页面被切到后台或关掉时立刻存，因为 iPad 随时可能把后台的页面收掉。
 */
export function createAutosave(snapshot: () => SavedBoard) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let firstPendingAt = 0;
  let pending = false;

  const flush = (): Promise<void> => {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!pending) {
      return Promise.resolve();
    }
    pending = false;
    return saveBoard(snapshot()).catch(() => {
      pending = true; // 没存上，下次再试
    });
  };

  const schedule = (): void => {
    const now = Date.now();
    if (!pending) {
      firstPendingAt = now;
    }
    pending = true;
    if (timer) {
      clearTimeout(timer);
    }
    const wait = Math.max(0, Math.min(400, firstPendingAt + 3000 - now));
    timer = setTimeout(() => void flush(), wait);
  };

  const onHide = () => {
    if (document.visibilityState === "hidden") {
      void flush();
    }
  };
  document.addEventListener("visibilitychange", onHide);
  window.addEventListener("pagehide", () => void flush());

  return { schedule, flush };
}

/** 请浏览器别在空间紧张时自己清掉这些数据。它可以不答应，不影响使用。 */
export function askToKeepData(): void {
  void navigator.storage?.persist?.().catch(() => {});
}

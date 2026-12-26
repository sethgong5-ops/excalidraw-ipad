/**
 * 把画的东西存在这台设备上（浏览器的 IndexedDB）。
 *
 * 装到主屏幕之后，iPadOS 会在你切到别的 app 一阵子后把页面收掉，
 * 回来时页面是重新加载的。不存的话，每次切走都可能丢图。
 *
 * 这里只有一张画布：打开时读回来，画的时候自动存。
 * 想留多份，用 Excalidraw 菜单里的“保存到…”导出成文件。
 */
import type {
  AppState,
  BinaryFiles,
  ExcalidrawInitialDataState,
} from "@excalidraw/excalidraw/types";

import type { SyncMeta } from "./sync";

type Elements = NonNullable<ExcalidrawInitialDataState["elements"]>;

export interface SavedScene {
  version: 1;
  savedAt: number;
  elements: Elements;
  appState: Partial<AppState>;
  files: BinaryFiles;
  /** 开了同步时，同步到哪一步了。和图形存在同一条记录里，两者不会对不上。 */
  sync?: SyncMeta;
}

/** 开了同步时，保存要多带的两样东西。 */
export interface SyncHooks {
  getMeta(): SyncMeta;
  /** 这个图形服务器是不是还不知道。 */
  isUnsynced(element: Elements[number]): boolean;
}

const DB_NAME = "excalidraw-ipad";
const STORE = "scene";
const KEY = "current";

/** 停笔多久之后存一次。 */
const SAVE_DELAY_MS = 400;
/** 一直在画也至少隔这么久存一次。 */
const SAVE_MAX_WAIT_MS = 3000;

/** 除了图形之外，还记住这些：画布位置、缩放、主题、背景、笔模式。 */
const KEPT_APP_STATE = [
  "scrollX",
  "scrollY",
  "zoom",
  "theme",
  "viewBackgroundColor",
  "penMode",
  "penDetected",
] as const satisfies readonly (keyof AppState)[];

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function run<T>(
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = work(transaction.objectStore(STORE));
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}

/** 读回上次存的画。没有存过、或者读不了，返回 null。 */
export async function loadScene(): Promise<SavedScene | null> {
  try {
    const saved = await run<SavedScene | undefined>("readonly", (store) =>
      store.get(KEY),
    );
    return saved && saved.version === 1 ? saved : null;
  } catch (error) {
    console.warn("读不到上次的画", error);
    return null;
  }
}

/**
 * 从当前状态里挑出要存的部分。
 *
 * 已删除的图形一般不存。例外是开了同步、而这次删除还没传到服务器的：
 * 这种要留着，否则关掉再打开之后，“删了”这件事就传不出去了，
 * 下次同步时服务器会把它原样发回来。
 */
export function snapshot(
  elements: Elements,
  appState: AppState,
  files: BinaryFiles,
  sync?: SyncHooks | null,
): SavedScene {
  const kept = elements.filter(
    (element) => !element.isDeleted || sync?.isUnsynced(element),
  );
  const live = kept.filter((element) => !element.isDeleted);

  const keptState: Record<string, unknown> = {};
  for (const key of KEPT_APP_STATE) {
    keptState[key] = appState[key];
  }
  // 当前选的颜色、粗细、字体这些“下一笔用什么”的设置也记住。
  for (const [key, value] of Object.entries(appState)) {
    if (key.startsWith("currentItem")) {
      keptState[key] = value;
    }
  }

  // 图片只留画布上还在用的。
  const usedFiles: BinaryFiles = {};
  for (const element of live) {
    const fileId = (element as { fileId?: string | null }).fileId;
    if (fileId && files[fileId]) {
      usedFiles[fileId] = files[fileId];
    }
  }

  return {
    version: 1,
    savedAt: Date.now(),
    elements: kept,
    appState: keptState as Partial<AppState>,
    files: usedFiles,
    ...(sync ? { sync: sync.getMeta() } : {}),
  };
}

export async function saveScene(scene: SavedScene): Promise<void> {
  await run("readwrite", (store) => store.put(scene, KEY));
}

/**
 * 自动保存：把最新的状态记下来，停笔一小会儿后写入。
 * 页面被切到后台或关闭时立刻写一次。
 */
export function createAutosave(getSync?: () => SyncHooks | null) {
  let pending: (() => SavedScene) | null = null;
  let timer: number | null = null;
  let firstPendingAt = 0;
  let lastWrite: Promise<void> = Promise.resolve();

  const flush = (): Promise<void> => {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    if (!pending) {
      return lastWrite;
    }
    const scene = pending();
    pending = null;
    lastWrite = lastWrite
      .then(() => saveScene(scene))
      .catch((error) => console.warn("没存上", error));
    return lastWrite;
  };

  const onChange = (
    elements: Elements,
    appState: AppState,
    files: BinaryFiles,
  ): void => {
    const now = Date.now();
    if (!pending) {
      firstPendingAt = now;
    }
    // 先只记下引用，真正写入时再整理，免得每动一下都做一遍。
    pending = () => snapshot(elements, appState, files, getSync?.());
    if (timer !== null) {
      window.clearTimeout(timer);
    }
    const wait = Math.max(
      0,
      Math.min(SAVE_DELAY_MS, firstPendingAt + SAVE_MAX_WAIT_MS - now),
    );
    timer = window.setTimeout(() => void flush(), wait);
  };

  const onHide = () => {
    if (document.visibilityState === "hidden") {
      void flush();
    }
  };
  document.addEventListener("visibilitychange", onHide);
  window.addEventListener("pagehide", flush);

  const dispose = () => {
    document.removeEventListener("visibilitychange", onHide);
    window.removeEventListener("pagehide", flush);
    return flush();
  };

  return { onChange, flush, dispose };
}

/**
 * 请浏览器别在空间紧张时清掉这里的数据。
 * Safari 自己决定给不给，装到主屏幕的页面更容易得到。给不给都不影响使用。
 */
export function askToKeepData(): void {
  try {
    void navigator.storage?.persist?.().catch(() => undefined);
  } catch {
    // 不支持就算了。
  }
}

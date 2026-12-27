/**
 * 把各部分接起来：画的数据、画布、工具栏、本机存储、同步。
 */
import { BoardCanvas } from "./canvas";
import { Board, forWire } from "./model";
import { askToKeepData, createAutosave, loadBoard } from "./storage";
import type { SavedBoard } from "./storage";
import { SyncEngine, hasSyncService } from "./sync";
import type { SceneAdapter, SyncElement } from "./sync";
import { createSyncUi, createToast, createToolbar } from "./ui";

const TOKEN_KEY = "board.syncToken";

function readToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

function writeToken(token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(TOKEN_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_KEY);
    }
  } catch {
    // 存不了口令（浏览器禁了本地存储）就只在这次打开期间有效。
  }
}

/** 同步服务和页面在同一个地址下：页面在 https://x/board/，接口就在 https://x/board/api/。 */
function apiBase(): string {
  return new URL("./", document.baseURI).href.replace(/\/$/, "");
}

export interface App {
  board: Board;
  canvas: BoardCanvas;
  /** 同步服务不在时为 null。 */
  getSync: () => SyncEngine | null;
  /** 立刻把画存到本机。 */
  flush: () => Promise<void>;
  /** 查过“这个地址后面有没有同步服务”之后完成。测试用。 */
  ready: Promise<void>;
  destroy: () => void;
}

export async function startApp(root: HTMLElement): Promise<App> {
  const saved = await loadBoard();
  const board = new Board();
  board.load(saved?.strokes ?? []);

  const toast = createToast();
  const canvas = new BoardCanvas(board, {
    view: saved?.view,
    prefs: saved?.prefs,
    toast: toast.show,
  });
  root.append(canvas.element, createToolbar(canvas, board), toast.element);
  canvas.resize();

  let engine: SyncEngine | null = null;
  let token = readToken();

  const snapshot = (): SavedBoard => ({
    // 删掉的笔迹，服务器已经知道的就不用再留；还不知道的要留着，否则“删了”传不出去。
    strokes: board
      .all()
      .filter((stroke) => !stroke.isDeleted || engine?.isUnsynced(stroke))
      .map(forWire),
    view: canvas.getView(),
    prefs: canvas.getPrefs(),
    sync: engine ? engine.getMeta() : (saved?.sync ?? null),
    savedAt: Date.now(),
  });
  const autosave = createAutosave(snapshot);

  board.onChange((source) => {
    autosave.schedule();
    if (source === "local") {
      engine?.notifyLocalChange();
    }
  });
  canvas.onPrefsChange(autosave.schedule);
  canvas.onViewChange(autosave.schedule);

  // 同步引擎通过这四个函数接触画：要全部笔迹，把别处来的笔迹交进来。
  // 画板上没有图片，后两个用不上。
  const scene: SceneAdapter = {
    getElements: () => board.all().map(forWire),
    applyRemote: (remote: SyncElement[]) => {
      board.applyRemote(remote);
    },
    getFiles: () => ({}),
    addFiles: () => {},
  };

  const base = apiBase();
  const ready = hasSyncService(base).then((available) => {
    if (!available) {
      return; // 只放了静态文件的服务器：不显示同步的入口，画只存在本机
    }
    const ui = createSyncUi({
      getStatus: () => engine?.getStatus() ?? "off",
      hasToken: () => token !== null,
      setToken: (next) => {
        token = next;
        writeToken(next);
        engine?.tokenChanged();
        autosave.schedule();
      },
    });
    engine = new SyncEngine({
      baseUrl: base,
      getToken: () => token,
      scene,
      meta: saved?.sync ?? null,
      onStatus: () => {
        ui.refresh();
        autosave.schedule(); // 同步进度变了，也存一下
      },
    });
    root.append(ui.element);
    engine.start();
  });

  askToKeepData();

  return {
    board,
    canvas,
    getSync: () => engine,
    flush: autosave.flush,
    ready,
    destroy: () => {
      engine?.stop();
      canvas.destroy();
      root.replaceChildren();
    },
  };
}

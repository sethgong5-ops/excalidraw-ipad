/**
 * 画布以外的界面：工具栏、同步按钮和填口令的小窗、屏幕下方闪一下的提示。
 * 都是直接操作页面元素，没有用框架，想加按钮照着 button() 的用法加就行。
 */
import type { BoardCanvas } from "./canvas";
import { CONFIG } from "./config";
import type { Board } from "./model";
import type { SyncStatus } from "./sync";

// 图标是 24×24 的线条画，d 是路径。
const ICONS = {
  pen: "M4 20l4-1L19 8l-3-3L5 16l-1 4zM14 7l3 3",
  eraser: "M8.5 19l-3-3a1.8 1.8 0 0 1 0-2.5l8-8a1.8 1.8 0 0 1 2.5 0l3.5 3.5a1.8 1.8 0 0 1 0 2.5L12 19H8.5zM9.5 9.5l5 5M12 19h8",
  undo: "M9 14L4 9l5-5M4 9h11a5 5 0 0 1 0 10h-3",
  redo: "M15 14l5-5-5-5M20 9H9a5 5 0 0 0 0 10h3",
  fit: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
} as const;

function icon(name: keyof typeof ICONS): string {
  return `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${ICONS[name]}"/></svg>`;
}

function button(label: string, html: string, onClick: () => void): HTMLButtonElement {
  const el = document.createElement("button");
  el.type = "button";
  el.title = label;
  el.setAttribute("aria-label", label);
  el.innerHTML = html;
  el.addEventListener("click", onClick);
  return el;
}

function separator(): HTMLElement {
  const el = document.createElement("span");
  el.className = "sep";
  return el;
}

/** 屏幕上方那一条工具栏。 */
export function createToolbar(canvas: BoardCanvas, board: Board): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "toolbar";

  const pen = button("笔", icon("pen"), () => canvas.setTool("pen"));
  const eraser = button("橡皮擦", icon("eraser"), () => canvas.setTool("eraser"));

  const colors = CONFIG.colors.map((color) => {
    const el = button(`颜色 ${color}`, `<i class="dot" style="background:${color}"></i>`, () =>
      canvas.setColor(color),
    );
    el.dataset.color = color;
    return el;
  });

  const sizes = CONFIG.sizes.map((size, index) => {
    const shown = 4 + index * 5; // 按钮上圆点的大小，只是示意
    const el = button(
      ["细", "中", "粗"][index] ?? `粗细 ${size}`,
      `<i class="dot ink" style="width:${shown}px;height:${shown}px"></i>`,
      () => canvas.setSize(size),
    );
    el.dataset.size = String(size);
    return el;
  });

  const undo = button("撤销", icon("undo"), () => canvas.undo());
  const redo = button("重做", icon("redo"), () => canvas.redo());
  const fit = button("看全部", icon("fit"), () => canvas.fitContent());

  bar.append(
    pen,
    eraser,
    separator(),
    ...colors,
    separator(),
    ...sizes,
    separator(),
    undo,
    redo,
    fit,
  );

  // 把当前的工具、颜色、粗细标出来；撤销、重做没得做时变灰。
  const refresh = () => {
    const prefs = canvas.getPrefs();
    pen.classList.toggle("on", prefs.tool === "pen");
    eraser.classList.toggle("on", prefs.tool === "eraser");
    for (const el of colors) {
      el.classList.toggle("on", el.dataset.color === prefs.color);
    }
    for (const el of sizes) {
      el.classList.toggle("on", el.dataset.size === String(prefs.size));
    }
    undo.disabled = !board.canUndo;
    redo.disabled = !board.canRedo;
  };
  canvas.onPrefsChange(refresh);
  board.onChange(refresh);
  refresh();
  return bar;
}

/** 屏幕下方闪一下的提示。 */
export function createToast(): { element: HTMLElement; show: (message: string) => void } {
  const element = document.createElement("div");
  element.className = "toast";
  element.setAttribute("role", "status");
  let timer: ReturnType<typeof setTimeout> | null = null;
  return {
    element,
    show(message) {
      element.textContent = message;
      element.classList.add("show");
      if (timer) {
        clearTimeout(timer);
      }
      timer = setTimeout(() => element.classList.remove("show"), 700);
    },
  };
}

export interface SyncControls {
  getStatus: () => SyncStatus;
  hasToken: () => boolean;
  /** 传 null 是关掉同步。 */
  setToken: (token: string | null) => void;
}

const STATUS_LABEL: Record<SyncStatus, string> = {
  off: "同步未开",
  syncing: "同步中…",
  synced: "已同步",
  offline: "离线，稍后重试",
  denied: "口令不对",
};

/**
 * 右上角的同步按钮。点开是一个填口令的小窗。
 * 返回的 refresh() 在同步状态变了的时候调用。
 */
export function createSyncUi(controls: SyncControls): {
  element: HTMLElement;
  refresh: () => void;
} {
  const element = document.createElement("div");
  element.className = "sync";

  const badge = button("同步", "", () => open());
  badge.className = "sync-badge";
  badge.dataset.testid = "sync-badge";

  const dialog = document.createElement("div");
  dialog.className = "dialog";
  dialog.hidden = true;
  dialog.innerHTML = `
    <form>
      <h2>同步</h2>
      <p>填服务器上 .env 文件里的那串访问口令。它只存在这台设备上。</p>
      <input type="password" autocomplete="off" aria-label="访问口令" placeholder="访问口令" />
      <div class="row">
        <button type="button" data-act="off">关掉同步</button>
        <span class="grow"></span>
        <button type="button" data-act="cancel">取消</button>
        <button type="submit" class="primary">保存</button>
      </div>
    </form>`;
  const form = dialog.querySelector("form")!;
  const input = dialog.querySelector("input")!;
  const off = dialog.querySelector<HTMLButtonElement>('[data-act="off"]')!;

  const open = () => {
    input.value = "";
    off.hidden = !controls.hasToken();
    dialog.hidden = false;
    input.focus();
  };
  const close = () => {
    dialog.hidden = true;
  };
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const token = input.value.trim();
    if (token) {
      controls.setToken(token);
    }
    close();
  });
  off.addEventListener("click", () => {
    controls.setToken(null);
    close();
  });
  dialog.querySelector('[data-act="cancel"]')!.addEventListener("click", close);
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) {
      close(); // 点小窗外面的暗处也关掉
    }
  });

  const refresh = () => {
    const status = controls.getStatus();
    badge.textContent = STATUS_LABEL[status];
    badge.dataset.status = status;
  };
  refresh();

  element.append(badge, dialog);
  return { element, refresh };
}

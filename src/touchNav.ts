/**
 * 外层的触摸处理：补 Excalidraw 在 iPad 上的三处不足。
 *
 * 开着“笔模式”时（iPad 上一打开就是，见 device.ts；别的设备上第一次用笔落笔时
 * Excalidraw 会自动打开它），
 * 画布上的手指不再交给 Excalidraw，而是由这里接管：
 *
 *   一根手指拖动      平移画布
 *   两根手指拖动、捏合  平移加缩放（用画笔工具时也能缩放）
 *   两根手指点一下     撤销
 *   三根手指点一下     重做
 *   一根手指点一下     收起正在编辑的文字
 *   一根手指连点两下   切到橡皮擦，再连点两下换回刚才的工具
 *   落笔时碰到的手掌   不理会，也不会打断正在画的那一笔
 *
 * 笔的事件原样放行，画图本身还是 Excalidraw 在做。
 * 笔模式关着时这里什么都不做，手指的行为和原版一样。
 * 工具栏、菜单上的触摸也始终原样放行。
 *
 * 做法：在 window 上、比 Excalidraw 更早的位置（捕获阶段）监听事件，
 * 属于“画布上的手指”的事件就地拦下，不让它继续传给 Excalidraw。
 */
import { flushSync } from "react-dom";

import type {
  ExcalidrawImperativeAPI,
  NormalizedZoomValue,
} from "@excalidraw/excalidraw/types";

import { CONFIG } from "./config";
import { GestureTracker, applyPanZoom } from "./gesture";
import type { Point, Viewport } from "./gesture";

let api: ExcalidrawImperativeAPI | null = null;
let installed = false;

const tracker = new GestureTracker(CONFIG);

/** 这一轮手势里，自己维护的画布位置。 */
let view: Viewport = { scrollX: 0, scrollY: 0, zoom: 1 };
/** 这一轮手势开始时的画布位置，用来撤回手掌造成的移动。 */
let viewAtStart: Viewport = view;
let offset: Point = { x: 0, y: 0 };
let frame: number | null = null;
let sharpenTimer: number | null = null;

/** 已经拦下的触摸点（touch 事件用的编号，和 pointer 的编号不是一套）。 */
const ownedTouches = new Set<number>();
/** 正贴在屏幕上的笔。 */
const pensDown = new Set<number>();
let lastPenContactAt = Number.NEGATIVE_INFINITY;
let gestureEventsBlocked = false;
/** 最近一次被手指碰到的画布，撤销的快捷键发给它所在的那个 Excalidraw。 */
let lastCanvas: HTMLCanvasElement | null = null;
/** 上一次单指点按的时刻和位置，用来认“连点两下”。 */
let lastSingleTap: { at: number; x: number; y: number } | null = null;

// ---------------------------------------------------------------------------
// 对外的两个入口
// ---------------------------------------------------------------------------

/** 页面一加载就调用，要早于 Excalidraw 渲染，这样我们的监听排在它前面。 */
export function installTouchNav(): void {
  if (installed) {
    return;
  }
  installed = true;
  const options = { capture: true, passive: false } as const;
  window.addEventListener("pointerdown", onPointerDown, options);
  window.addEventListener("pointermove", onPointerMove, options);
  window.addEventListener("pointerup", onPointerUp, options);
  window.addEventListener("pointercancel", onPointerCancel, options);
  window.addEventListener("touchstart", onTouchStart, options);
  window.addEventListener("touchmove", onTouchMove, options);
  window.addEventListener("touchend", onTouchEnd, options);
  window.addEventListener("touchcancel", onTouchEnd, options);
  // Safari 自己的捏合事件。不拦的话，Excalidraw 会跟着再缩放一遍。
  window.addEventListener("gesturestart", onSafariGesture, options);
  window.addEventListener("gesturechange", onSafariGesture, options);
  window.addEventListener("gestureend", onSafariGesture, options);
  window.addEventListener("blur", resetAll);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      resetAll();
    }
  });
}

/** Excalidraw 准备好（或卸载）时，把它的接口交进来。 */
export function connectExcalidraw(next: ExcalidrawImperativeAPI | null): void {
  api = next;
  if (!next) {
    resetAll();
  }
}

// ---------------------------------------------------------------------------
// pointer 事件：手势的主体
// ---------------------------------------------------------------------------

function onPointerDown(event: PointerEvent): void {
  const now = event.timeStamp;

  if (event.pointerType === "pen") {
    pensDown.add(event.pointerId);
    lastPenContactAt = now;
    if (tracker.active && !tracker.isPalm) {
      // 笔落下时屏幕上已经有手指：多半是先碰到屏幕的手掌。
      const startedAt = tracker.startedAt ?? now;
      if (tracker.hasNavigated && now - startedAt <= CONFIG.palmRestoreMs) {
        restoreViewAtStart();
      }
      tracker.markPalm();
    }
    return;
  }

  if (event.pointerType !== "touch" || !shouldTakeOver(event.target)) {
    return;
  }

  event.stopImmediatePropagation();
  lastCanvas = event.target as HTMLCanvasElement;
  const first = tracker.down(event.pointerId, event.clientX, event.clientY, now);
  if (first) {
    beginSession();
    if (pensDown.size > 0 || now - lastPenContactAt < CONFIG.penGuardMs) {
      tracker.markPalm();
    } else {
      dismissPopups();
    }
  }
}

function onPointerMove(event: PointerEvent): void {
  if (event.pointerType === "pen") {
    if (pensDown.has(event.pointerId)) {
      lastPenContactAt = event.timeStamp;
    }
    return;
  }
  if (!tracker.has(event.pointerId)) {
    return;
  }
  event.stopImmediatePropagation();
  const delta = tracker.move(event.pointerId, event.clientX, event.clientY);
  if (delta) {
    view = applyPanZoom(view, delta, offset, CONFIG);
    scheduleFlush();
  }
}

function onPointerUp(event: PointerEvent): void {
  finishPointer(event, false);
}

function onPointerCancel(event: PointerEvent): void {
  finishPointer(event, true);
}

function finishPointer(event: PointerEvent, cancelled: boolean): void {
  const now = event.timeStamp;

  if (event.pointerType === "pen") {
    if (pensDown.delete(event.pointerId)) {
      lastPenContactAt = now;
    }
    return;
  }
  if (!tracker.has(event.pointerId)) {
    return;
  }
  event.stopImmediatePropagation();
  const result = tracker.up(event.pointerId, now, cancelled);
  if (!result.ended) {
    return;
  }
  if (result.navigated) {
    scheduleSharpen();
  }
  if (result.tapFingers !== 1) {
    // 拖动、多指点按、被当成手掌的触摸，都会打断“连点两下”。
    lastSingleTap = null;
  }
  if (result.tapFingers !== null) {
    handleTap(result.tapFingers, now, { x: event.clientX, y: event.clientY });
  }
}

// ---------------------------------------------------------------------------
// touch 事件和 Safari 捏合事件：只负责拦，不做计算
// ---------------------------------------------------------------------------
//
// Excalidraw 还直接监听了画布上的 touch 事件（判断双击等）。
// 同一根手指会同时产生 pointer 事件和 touch 事件，所以两种都要拦。

function onTouchStart(event: TouchEvent): void {
  if (!shouldTakeOver(event.target) || !allFingers(event.changedTouches)) {
    return;
  }
  for (const touch of Array.from(event.changedTouches)) {
    ownedTouches.add(touch.identifier);
  }
  block(event);
}

function onTouchMove(event: TouchEvent): void {
  if (allOwned(event.changedTouches)) {
    block(event);
  }
}

function onTouchEnd(event: TouchEvent): void {
  const owned = allOwned(event.changedTouches);
  for (const touch of Array.from(event.changedTouches)) {
    ownedTouches.delete(touch.identifier);
  }
  if (owned) {
    block(event);
  }
}

function onSafariGesture(event: Event): void {
  if (event.type === "gesturestart") {
    gestureEventsBlocked = tracker.fingerCount > 0 || ownedTouches.size > 0;
  }
  if (gestureEventsBlocked) {
    block(event);
  }
  if (event.type === "gestureend") {
    gestureEventsBlocked = false;
  }
}

function block(event: Event): void {
  if (event.cancelable) {
    event.preventDefault();
  }
  event.stopImmediatePropagation();
}

/** 这批触摸点是不是都是手指（而不是笔）。 */
function allFingers(touches: TouchList): boolean {
  for (const touch of Array.from(touches)) {
    // Safari 用 touchType 区分手指（direct）和笔（stylus）。
    const type = (touch as Touch & { touchType?: string }).touchType;
    if (type === "stylus") {
      return false;
    }
    if (type === undefined && pensDown.size > 0) {
      // 这个浏览器分不出来，而此刻有笔在屏幕上：保守起见不拦。
      return false;
    }
  }
  return touches.length > 0;
}

function allOwned(touches: TouchList): boolean {
  for (const touch of Array.from(touches)) {
    if (!ownedTouches.has(touch.identifier)) {
      return false;
    }
  }
  return touches.length > 0;
}

// ---------------------------------------------------------------------------
// 什么时候接管
// ---------------------------------------------------------------------------

function isCanvas(target: EventTarget | null): target is HTMLCanvasElement {
  return (
    target instanceof HTMLCanvasElement &&
    target.classList.contains("interactive") &&
    target.closest(".excalidraw") !== null
  );
}

/** 只有开着笔模式、触摸落在画布上时才接管。 */
function shouldTakeOver(target: EventTarget | null): boolean {
  if (!api || !isCanvas(target)) {
    return false;
  }
  const state = api.getAppState();
  return state.penMode && !state.viewModeEnabled;
}

// ---------------------------------------------------------------------------
// 移动画布
// ---------------------------------------------------------------------------

function beginSession(): void {
  if (!api) {
    return;
  }
  cancelFlush();
  const state = api.getAppState();
  view = {
    scrollX: state.scrollX,
    scrollY: state.scrollY,
    zoom: state.zoom.value,
  };
  viewAtStart = view;
  offset = { x: state.offsetLeft, y: state.offsetTop };
}

function scheduleFlush(): void {
  if (frame !== null) {
    return;
  }
  frame = window.requestAnimationFrame(() => {
    frame = null;
    applyView(true);
  });
}

function cancelFlush(): void {
  if (frame !== null) {
    window.cancelAnimationFrame(frame);
    frame = null;
  }
}

function applyView(moving: boolean): void {
  if (!api) {
    return;
  }
  if (moving && sharpenTimer !== null) {
    window.clearTimeout(sharpenTimer);
    sharpenTimer = null;
  }
  api.updateScene({
    appState: {
      scrollX: view.scrollX,
      scrollY: view.scrollY,
      zoom: { value: view.zoom as NormalizedZoomValue },
      // 手势进行中先用缓存的图放大缩小，省去每一帧重画；停下后再画清楚。
      shouldCacheIgnoreZoom: moving,
    },
  });
}

function scheduleSharpen(): void {
  if (sharpenTimer !== null) {
    window.clearTimeout(sharpenTimer);
  }
  sharpenTimer = window.setTimeout(() => {
    sharpenTimer = null;
    api?.updateScene({ appState: { shouldCacheIgnoreZoom: false } });
  }, CONFIG.sharpenDelayMs);
}

/**
 * 把画布放回这一轮手势开始时的位置。
 * 要赶在 Excalidraw 处理这次落笔之前生效，否则这一笔的起点会偏，
 * 所以用 flushSync 让它立刻完成。
 */
function restoreViewAtStart(): void {
  cancelFlush();
  view = viewAtStart;
  flushSync(() => applyView(false));
}

// ---------------------------------------------------------------------------
// 点按：撤销、重做、收起文字、切橡皮擦
// ---------------------------------------------------------------------------

function handleTap(fingers: number, now: number, at: Point): void {
  if (pensDown.size > 0 || now - lastPenContactAt < CONFIG.penGuardMs) {
    lastSingleTap = null;
    return;
  }
  if (fingers === CONFIG.undoTapFingers) {
    pressUndoShortcut(false);
    toast("撤销");
  } else if (fingers === CONFIG.redoTapFingers) {
    pressUndoShortcut(true);
    toast("重做");
  } else if (fingers === 1) {
    const active = document.activeElement;
    if (
      active instanceof HTMLTextAreaElement &&
      active.classList.contains("excalidraw-wysiwyg")
    ) {
      // 文字框失去焦点时，Excalidraw 会把文字定下来。
      active.blur();
      // 这一下已经用来收起文字了，不算进“连点两下”。
      lastSingleTap = null;
      return;
    }
    const previous = lastSingleTap;
    lastSingleTap = { at: now, x: at.x, y: at.y };
    if (
      CONFIG.eraserDoubleTap &&
      previous &&
      now - previous.at <= CONFIG.doubleTapMs &&
      Math.hypot(at.x - previous.x, at.y - previous.y) <= CONFIG.doubleTapSlopPx
    ) {
      lastSingleTap = null;
      toggleEraser();
    }
  }
}

/**
 * 在橡皮擦和刚才的工具之间来回切。
 *
 * Apple Pencil 笔身上的双击只发给原生 app，网页收不到，
 * 所以这里用“一根手指连点两下”代替它。
 * 记住“刚才的工具”这件事 Excalidraw 自己在做：切到橡皮擦时它会记下来，
 * 带着 toggle 再切一次就换回去。
 */
function toggleEraser(): void {
  if (!api) {
    return;
  }
  const wasEraser = api.getAppState().activeTool.type === "eraser";
  api.setActiveTool({ type: "eraser" }, { toggle: true });
  toast(wasEraser ? "换回刚才的工具" : "橡皮擦");
}

/**
 * Excalidraw 的对外接口里没有“撤销”这个方法，只能走它的快捷键：
 * 向它的容器发一次模拟的 Cmd+Z（重做是 Cmd+Shift+Z）。
 *
 * 用哪个修饰键，判断方式和 Excalidraw 内部一致：苹果设备是 Cmd，其余是 Ctrl。
 * 按下之后紧跟一次松开，否则 Excalidraw 会以为修饰键一直按着。
 */
function pressUndoShortcut(redo: boolean): void {
  const container =
    lastCanvas?.closest<HTMLElement>(".excalidraw-container") ??
    document.querySelector<HTMLElement>(".excalidraw.excalidraw-container");
  if (!container) {
    return;
  }
  const isApple = /Mac|iPod|iPhone|iPad/.test(navigator.platform ?? "");
  const key = redo ? "Z" : "z";
  container.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      code: "KeyZ",
      metaKey: isApple,
      ctrlKey: !isApple,
      shiftKey: redo,
      bubbles: true,
      cancelable: true,
    }),
  );
  container.dispatchEvent(
    new KeyboardEvent("keyup", {
      key: "z",
      code: "KeyZ",
      bubbles: true,
      cancelable: true,
    }),
  );
}

function toast(message: string): void {
  if (CONFIG.showToast) {
    api?.setToast({ message, duration: 700, closable: false });
  }
}

// ---------------------------------------------------------------------------
// 其他
// ---------------------------------------------------------------------------

/**
 * 手指被我们拦下后，Excalidraw 不知道有人点了画布，
 * 原本“点画布就收起”的菜单和面板会一直开着，这里替它收起。
 */
function dismissPopups(): void {
  if (!api) {
    return;
  }
  const state = api.getAppState();
  if (state.openPopup || state.contextMenu) {
    api.updateScene({ appState: { openPopup: null, contextMenu: null } });
  }
  // 下拉菜单这类浮层靠“在它外面按下”来关闭。
  // 这里在页面最外层补一次按下：浮层能收到，Excalidraw 的画布收不到。
  document.body.dispatchEvent(
    new PointerEvent("pointerdown", {
      bubbles: true,
      cancelable: true,
      pointerType: "mouse",
      button: 0,
      isPrimary: true,
    }),
  );
}

function resetAll(): void {
  const wasNavigating = tracker.hasNavigated;
  tracker.reset();
  ownedTouches.clear();
  pensDown.clear();
  lastSingleTap = null;
  gestureEventsBlocked = false;
  cancelFlush();
  if (wasNavigating) {
    scheduleSharpen();
  }
}

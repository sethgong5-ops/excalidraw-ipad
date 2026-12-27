/**
 * 画布：把画显示出来，并把笔、手指、鼠标的动作变成“画一笔”“擦掉”“移动画布”。
 *
 * 谁做什么：
 *
 *   笔            画，或者擦（看当前工具；笔上带橡皮擦键的，按着那个键就是擦）
 *   画完不抬笔停一下 这一笔变成规整的直线、方框或圆；接着移动笔还能调
 *   一根手指拖动   平移画布
 *   两根手指       平移加缩放
 *   两根手指点一下  撤销
 *   三根手指点一下  重做
 *   一根手指连点两下 在笔和橡皮擦之间切换
 *   落笔时碰到的手掌 不理会
 *   鼠标左键       和笔一样；中键或按住空格拖动是平移；滚轮平移，Ctrl 加滚轮缩放
 *
 * 手指从不画线，所以不需要“抓手”工具，也不会因为手掌多出一道。
 *
 * 画布的位置用三个数表示（view）：scrollX、scrollY、zoom。
 * 画上的一点 (x, y) 显示在屏幕上的 ((x + scrollX) * zoom, (y + scrollY) * zoom)。
 *
 * 为了画的时候跟手，用了两层叠在一起的画布：
 * 下层放已经画完的笔迹，只在它们变了或者画布移动了才重画；
 * 上层只放正在画的这一笔，每一帧重画它一笔就够了。
 */
import { CONFIG } from "./config";
import { GestureTracker, applyPanZoom } from "./gesture";
import type { Point, Viewport } from "./gesture";
import { eraserHits, geometry, inkPathData, paint, shapePath } from "./ink";
import type { Board, Stroke } from "./model";
import { adjust, recognize } from "./shapes";
import type { Shape } from "./shapes";

export type Tool = "pen" | "eraser";

export interface Prefs {
  tool: Tool;
  color: string;
  size: number;
}

export const defaultPrefs = (): Prefs => ({
  tool: "pen",
  color: CONFIG.colors[0],
  size: CONFIG.sizes[CONFIG.defaultSizeIndex],
});

export const defaultView = (): Viewport => ({ scrollX: 0, scrollY: 0, zoom: 1 });

interface LiveStroke {
  pointerId: number;
  color: string;
  size: number;
  pressure: boolean;
  points: number[];
  /** 浏览器预测的落点，只用来显示，不记进这一笔。 */
  predicted: number[];
  lastClientX: number;
  lastClientY: number;
  /** 笔上一次“明显动了”时在哪。之后一直没离开这附近，就是停住了。 */
  holdX: number;
  holdY: number;
  holdTimer: ReturnType<typeof setTimeout> | null;
  /** 停住之后认出来的形状。有了它，这一笔就按形状画，不再记新的点。 */
  snapped: {
    /** 现在的样子（笔没抬时可以接着调）。 */
    shape: Shape;
    /** 刚认出来时的样子，和那一刻笔的位置。调的时候以它们为准。 */
    base: Shape;
    atX: number;
    atY: number;
    atClientX: number;
    atClientY: number;
    adjusting: boolean;
  } | null;
}

interface Erasing {
  pointerId: number;
  x: number;
  y: number;
  hit: Set<string>;
}

export interface CanvasOptions {
  view?: Viewport | null;
  prefs?: Prefs | null;
  /** 在屏幕上闪一下提示（撤销、重做、切橡皮擦时用）。 */
  toast?: (message: string) => void;
}

export class BoardCanvas {
  /** 放进页面的那个元素。 */
  readonly element: HTMLDivElement;
  private readonly base: HTMLCanvasElement;
  private readonly top: HTMLCanvasElement;
  private readonly baseCtx: CanvasRenderingContext2D | null;
  private readonly topCtx: CanvasRenderingContext2D | null;

  private view: Viewport;
  private prefs: Prefs;
  private dpr = 1;
  private width = 0;
  private height = 0;
  private offset: Point = { x: 0, y: 0 };

  private live: LiveStroke | null = null;
  private erasing: Erasing | null = null;
  private mousePan: { pointerId: number; x: number; y: number } | null = null;
  private spaceHeld = false;

  private readonly tracker = new GestureTracker(CONFIG);
  private viewAtGestureStart: Viewport;
  private readonly pensDown = new Set<number>();
  private lastPenContactAt = Number.NEGATIVE_INFINITY;
  private lastSingleTap: { at: number; x: number; y: number } | null = null;

  private frame: number | null = null;
  private baseDirty = true;
  private topDirty = true;

  private readonly prefsListeners = new Set<() => void>();
  private readonly viewListeners = new Set<() => void>();
  private readonly cleanups: Array<() => void> = [];

  constructor(
    private readonly board: Board,
    private readonly options: CanvasOptions = {},
  ) {
    this.view = options.view ? { ...options.view } : defaultView();
    this.viewAtGestureStart = this.view;
    this.prefs = options.prefs ? { ...options.prefs } : defaultPrefs();

    this.element = document.createElement("div");
    this.element.className = "board";
    this.base = document.createElement("canvas");
    this.top = document.createElement("canvas");
    this.top.className = "board-top";
    this.element.append(this.base, this.top);
    this.baseCtx = this.base.getContext("2d");
    // desynchronized：请浏览器跳过一道合成，少一点延迟。不认这个选项的浏览器会忽略它。
    this.topCtx = this.top.getContext("2d", { desynchronized: true });

    this.listen();
    this.cleanups.push(board.onChange(() => this.redraw()));
    this.applyCursor();
  }

  // --------------------------------------------------------------- 对外

  getView(): Viewport {
    return { ...this.view };
  }

  getPrefs(): Prefs {
    return { ...this.prefs };
  }

  onPrefsChange(listener: () => void): void {
    this.prefsListeners.add(listener);
  }

  onViewChange(listener: () => void): void {
    this.viewListeners.add(listener);
  }

  setTool(tool: Tool): void {
    this.updatePrefs({ tool });
  }

  setColor(color: string): void {
    // 选颜色、选粗细说明想画，顺手换回笔。
    this.updatePrefs({ color, tool: "pen" });
  }

  setSize(size: number): void {
    this.updatePrefs({ size, tool: "pen" });
  }

  toggleEraser(): void {
    const next: Tool = this.prefs.tool === "eraser" ? "pen" : "eraser";
    this.setTool(next);
    this.options.toast?.(next === "eraser" ? "橡皮擦" : "笔");
  }

  undo(): void {
    if (this.board.undo()) {
      this.options.toast?.("撤销");
    }
  }

  redo(): void {
    if (this.board.redo()) {
      this.options.toast?.("重做");
    }
  }

  /** 把所有笔迹放进屏幕里；画是空的就回到 100%。 */
  fitContent(): void {
    const strokes = this.board.visible();
    if (strokes.length === 0 || this.width === 0 || this.height === 0) {
      this.setView(defaultView());
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const stroke of strokes) {
      const b = geometry(stroke).bounds;
      minX = Math.min(minX, b.minX);
      minY = Math.min(minY, b.minY);
      maxX = Math.max(maxX, b.maxX);
      maxY = Math.max(maxY, b.maxY);
    }
    const margin = 48;
    const zoom = Math.min(
      1,
      Math.max(
        CONFIG.minZoom,
        Math.min(
          (this.width - margin * 2) / (maxX - minX),
          (this.height - margin * 2) / (maxY - minY),
        ),
      ),
    );
    this.setView({
      zoom,
      scrollX: this.width / zoom / 2 - (minX + maxX) / 2,
      scrollY: this.height / zoom / 2 - (minY + maxY) / 2,
    });
  }

  /** 页面大小变了（转屏、分屏）时调用。 */
  resize(): void {
    this.dpr = window.devicePixelRatio || 1;
    this.width = this.element.clientWidth;
    this.height = this.element.clientHeight;
    for (const canvas of [this.base, this.top]) {
      canvas.width = Math.round(this.width * this.dpr);
      canvas.height = Math.round(this.height * this.dpr);
    }
    this.redraw();
  }

  destroy(): void {
    for (const cleanup of this.cleanups) {
      cleanup();
    }
    if (this.frame !== null) {
      cancelAnimationFrame(this.frame);
    }
    if (this.live?.holdTimer) {
      clearTimeout(this.live.holdTimer);
    }
    this.live = null;
    this.element.remove();
  }

  // ------------------------------------------------------------- 监听事件

  private listen(): void {
    const on = <K extends keyof HTMLElementEventMap>(
      target: HTMLElement | Window | Document,
      type: K | string,
      handler: (event: never) => void,
      options?: AddEventListenerOptions,
    ) => {
      target.addEventListener(type, handler as EventListener, options);
      this.cleanups.push(() =>
        target.removeEventListener(type, handler as EventListener, options),
      );
    };
    const el = this.element;
    on(el, "pointerdown", (event: PointerEvent) => this.onPointerDown(event));
    on(el, "pointermove", (event: PointerEvent) => this.onPointerMove(event));
    on(el, "pointerup", (event: PointerEvent) => this.onPointerUp(event, false));
    on(el, "pointercancel", (event: PointerEvent) => this.onPointerUp(event, true));
    on(el, "wheel", (event: WheelEvent) => this.onWheel(event), { passive: false });
    on(el, "contextmenu", (event: Event) => event.preventDefault());
    // 画布上的触摸全由这里处理：不让 Safari 滚动页面、选中文字、把笔画当成“随手写”。
    const block = (event: Event) => {
      if (event.cancelable) {
        event.preventDefault();
      }
    };
    on(el, "touchstart", block, { passive: false });
    on(el, "touchmove", block, { passive: false });
    // Safari 自己的捏合事件：不拦的话整个页面会被放大。
    on(document, "gesturestart", block, { passive: false });
    on(document, "gesturechange", block, { passive: false });

    on(window, "keydown", (event: KeyboardEvent) => this.onKey(event, true));
    on(window, "keyup", (event: KeyboardEvent) => this.onKey(event, false));
    on(window, "resize", () => this.resize());
    on(window, "blur", () => this.resetInput());
    on(document, "visibilitychange", () => {
      if (document.hidden) {
        this.resetInput();
      }
    });
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(() => this.resize());
      observer.observe(el);
      this.cleanups.push(() => observer.disconnect());
    }
  }

  // ------------------------------------------------------- 笔、鼠标、手指

  private onPointerDown(event: PointerEvent): void {
    const now = event.timeStamp;
    this.offset = this.readOffset();

    if (event.pointerType === "touch") {
      const first = this.tracker.down(event.pointerId, event.clientX, event.clientY, now);
      if (first) {
        this.viewAtGestureStart = this.view;
        if (this.pensDown.size > 0 || now - this.lastPenContactAt < CONFIG.penGuardMs) {
          this.tracker.markPalm();
        }
      }
      return;
    }

    const isPen = event.pointerType === "pen";
    if (isPen) {
      this.pensDown.add(event.pointerId);
      this.lastPenContactAt = now;
      if (this.tracker.active && !this.tracker.isPalm) {
        // 笔落下时屏幕上已经有手指：多半是先碰到屏幕的手掌。
        const startedAt = this.tracker.startedAt ?? now;
        if (this.tracker.hasNavigated && now - startedAt <= CONFIG.palmRestoreMs) {
          this.setView(this.viewAtGestureStart);
        }
        this.tracker.markPalm();
      }
    }
    if (this.live || this.erasing || this.mousePan) {
      return; // 已经有一支笔在画了
    }
    if (!isPen && (event.button === 1 || (event.button === 0 && this.spaceHeld))) {
      this.mousePan = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
      this.capture(event.pointerId);
      return;
    }
    // 笔上的橡皮擦键：button 是 5，或者 buttons 里带 32。
    const eraserButton = isPen && (event.button === 5 || (event.buttons & 32) !== 0);
    if (event.button !== 0 && !eraserButton) {
      return;
    }
    this.capture(event.pointerId);
    const x = this.sceneX(event.clientX);
    const y = this.sceneY(event.clientY);
    if (this.prefs.tool === "eraser" || eraserButton) {
      this.erasing = { pointerId: event.pointerId, x, y, hit: new Set() };
      this.eraseAlong(x, y, x, y);
      this.topDirty = true;
      this.schedule();
      return;
    }
    this.live = {
      pointerId: event.pointerId,
      color: this.prefs.color,
      size: this.prefs.size,
      pressure: isPen,
      points: [round(x), round(y), pressureOf(event, isPen)],
      predicted: [],
      lastClientX: event.clientX,
      lastClientY: event.clientY,
      holdX: event.clientX,
      holdY: event.clientY,
      holdTimer: null,
      snapped: null,
    };
    this.topDirty = true;
    this.schedule();
  }

  private onPointerMove(event: PointerEvent): void {
    if (event.pointerType === "touch") {
      const delta = this.tracker.move(event.pointerId, event.clientX, event.clientY);
      if (delta) {
        this.setView(applyPanZoom(this.view, delta, this.offset, CONFIG));
      }
      return;
    }
    if (event.pointerType === "pen" && this.pensDown.has(event.pointerId)) {
      this.lastPenContactAt = event.timeStamp;
    }
    if (this.mousePan?.pointerId === event.pointerId) {
      this.setView({
        ...this.view,
        scrollX: this.view.scrollX + (event.clientX - this.mousePan.x) / this.view.zoom,
        scrollY: this.view.scrollY + (event.clientY - this.mousePan.y) / this.view.zoom,
      });
      this.mousePan.x = event.clientX;
      this.mousePan.y = event.clientY;
      return;
    }
    if (this.erasing?.pointerId === event.pointerId) {
      const x = this.sceneX(event.clientX);
      const y = this.sceneY(event.clientY);
      this.eraseAlong(this.erasing.x, this.erasing.y, x, y);
      this.erasing.x = x;
      this.erasing.y = y;
      this.topDirty = true;
      this.schedule();
      return;
    }
    const live = this.live;
    if (live?.pointerId !== event.pointerId) {
      return; // 笔悬在屏幕上方移动、鼠标没按着移动：不画
    }
    if (live.snapped) {
      this.adjustSnapped(live, event.clientX, event.clientY);
      return;
    }
    // 屏幕一帧只发一次 pointermove，但笔一帧里报了好几个位置。
    // 把这几个位置都取出来，线才圆滑（Safari 18.2 起支持；不支持时就用这一次的位置）。
    const samples = event.getCoalescedEvents?.() ?? [];
    for (const sample of samples.length > 0 ? samples : [event]) {
      this.addPoint(live, sample.clientX, sample.clientY, pressureOf(sample, live.pressure));
    }
    live.predicted = [];
    if (CONFIG.usePredictedPoints) {
      for (const sample of event.getPredictedEvents?.() ?? []) {
        live.predicted.push(
          round(this.sceneX(sample.clientX)),
          round(this.sceneY(sample.clientY)),
          pressureOf(sample, live.pressure),
        );
      }
    }
    this.watchHold(live, event.clientX, event.clientY);
    this.topDirty = true;
    this.schedule();
  }

  private onPointerUp(event: PointerEvent, cancelled: boolean): void {
    const now = event.timeStamp;
    if (event.pointerType === "touch") {
      const result = this.tracker.up(event.pointerId, now, cancelled);
      if (!result.ended) {
        return;
      }
      if (result.tapFingers !== 1) {
        this.lastSingleTap = null;
      }
      if (result.tapFingers !== null) {
        this.onTap(result.tapFingers, now, event.clientX, event.clientY);
      }
      return;
    }
    if (event.pointerType === "pen" && this.pensDown.delete(event.pointerId)) {
      this.lastPenContactAt = now;
    }
    if (this.mousePan?.pointerId === event.pointerId) {
      this.mousePan = null;
      return;
    }
    if (this.erasing?.pointerId === event.pointerId) {
      const hit = this.erasing.hit;
      this.erasing = null;
      this.topDirty = true;
      this.baseDirty = true;
      this.board.erase(hit);
      this.schedule();
      return;
    }
    const live = this.live;
    if (live?.pointerId !== event.pointerId) {
      return;
    }
    this.live = null;
    this.topDirty = true;
    this.commit(live);
    this.schedule();
  }

  /** 这一笔画完了，记进画里。 */
  private commit(live: LiveStroke): void {
    if (live.holdTimer) {
      clearTimeout(live.holdTimer);
      live.holdTimer = null;
    }
    if (live.snapped) {
      const { kind, x1, y1, x2, y2 } = live.snapped.shape;
      this.board.add({
        color: live.color,
        size: live.size,
        pressure: false,
        points: [round(x1), round(y1), 0.5, round(x2), round(y2), 0.5],
        shape: kind,
      });
      return;
    }
    this.board.add({
      color: live.color,
      size: live.size,
      pressure: live.pressure,
      points: live.points,
    });
  }

  /**
   * 盯着笔是不是停住了。
   * 笔每次明显动了（离上次记的位置超过 holdSlopPx）就重新计时；
   * 计时走完都没再动，就拿这一笔去认形状。
   * 笔停着不动时浏览器不发事件，所以要靠定时器，不能等下一个事件来判断。
   */
  private watchHold(live: LiveStroke, clientX: number, clientY: number): void {
    const options = CONFIG.shapes;
    if (!options.enabled) {
      return;
    }
    const moved = Math.hypot(clientX - live.holdX, clientY - live.holdY);
    if (live.holdTimer && moved <= options.holdSlopPx) {
      return; // 还在原地附近，让计时接着走
    }
    live.holdX = clientX;
    live.holdY = clientY;
    if (live.holdTimer) {
      clearTimeout(live.holdTimer);
    }
    live.holdTimer = setTimeout(() => {
      live.holdTimer = null;
      if (this.live !== live || live.snapped) {
        return;
      }
      const shape = recognize(live.points, this.view.zoom);
      if (!shape) {
        return; // 不像任何形状：照旧是手画的一笔
      }
      live.predicted = [];
      live.snapped = {
        shape,
        base: shape,
        atX: this.sceneX(live.lastClientX),
        atY: this.sceneY(live.lastClientY),
        atClientX: live.lastClientX,
        atClientY: live.lastClientY,
        adjusting: false,
      };
      this.topDirty = true;
      this.schedule();
    }, options.holdMs);
  }

  /** 形状认出来了，笔还按着：笔移到哪，形状跟着变。 */
  private adjustSnapped(live: LiveStroke, clientX: number, clientY: number): void {
    const snapped = live.snapped;
    if (!snapped) {
      return;
    }
    if (!snapped.adjusting) {
      // 笔尖停着也会微微晃。要明显移开了才开始调，免得形状刚变出来就抖。
      const moved = Math.hypot(clientX - snapped.atClientX, clientY - snapped.atClientY);
      if (moved <= CONFIG.shapes.holdSlopPx * 2) {
        return;
      }
      snapped.adjusting = true;
    }
    snapped.shape = adjust(
      snapped.base,
      snapped.atX,
      snapped.atY,
      this.sceneX(clientX),
      this.sceneY(clientY),
    );
    this.topDirty = true;
    this.schedule();
  }

  private addPoint(live: LiveStroke, clientX: number, clientY: number, pressure: number): void {
    const moved = Math.hypot(clientX - live.lastClientX, clientY - live.lastClientY);
    if (moved < CONFIG.minPointDistancePx) {
      return;
    }
    live.lastClientX = clientX;
    live.lastClientY = clientY;
    live.points.push(round(this.sceneX(clientX)), round(this.sceneY(clientY)), pressure);
  }

  /** 橡皮擦从一处移到另一处，把沿途碰到的笔迹记下来。抬笔时一起擦掉。 */
  private eraseAlong(ax: number, ay: number, bx: number, by: number): void {
    const erasing = this.erasing;
    if (!erasing) {
      return;
    }
    const radius = CONFIG.eraserRadiusPx / this.view.zoom;
    const minX = Math.min(ax, bx) - radius;
    const maxX = Math.max(ax, bx) + radius;
    const minY = Math.min(ay, by) - radius;
    const maxY = Math.max(ay, by) + radius;
    for (const stroke of this.board.visible()) {
      if (erasing.hit.has(stroke.id)) {
        continue;
      }
      const { bounds: b, hit } = geometry(stroke);
      if (b.maxX < minX || b.minX > maxX || b.maxY < minY || b.minY > maxY) {
        continue;
      }
      if (eraserHits(hit, ax, ay, bx, by, radius)) {
        erasing.hit.add(stroke.id);
        this.baseDirty = true;
      }
    }
  }

  private onTap(fingers: number, now: number, x: number, y: number): void {
    if (this.pensDown.size > 0 || now - this.lastPenContactAt < CONFIG.penGuardMs) {
      this.lastSingleTap = null;
      return;
    }
    if (fingers === CONFIG.undoTapFingers) {
      this.undo();
    } else if (fingers === CONFIG.redoTapFingers) {
      this.redo();
    } else if (fingers === 1) {
      const previous = this.lastSingleTap;
      this.lastSingleTap = { at: now, x, y };
      if (
        CONFIG.eraserDoubleTap &&
        previous &&
        now - previous.at <= CONFIG.doubleTapMs &&
        Math.hypot(x - previous.x, y - previous.y) <= CONFIG.doubleTapSlopPx
      ) {
        this.lastSingleTap = null;
        this.toggleEraser();
      }
    }
  }

  private onWheel(event: WheelEvent): void {
    event.preventDefault();
    this.offset = this.readOffset();
    const unit = event.deltaMode === 1 ? 16 : 1;
    if (event.ctrlKey || event.metaKey) {
      // 触控板上捏合，浏览器报上来的就是“按着 Ctrl 的滚轮”。
      const at = { x: event.clientX, y: event.clientY };
      const scale = Math.exp(-event.deltaY * unit * CONFIG.wheelZoomSpeed);
      this.setView(applyPanZoom(this.view, { from: at, to: at, scale }, this.offset, CONFIG));
      return;
    }
    this.setView({
      ...this.view,
      scrollX: this.view.scrollX - (event.deltaX * unit) / this.view.zoom,
      scrollY: this.view.scrollY - (event.deltaY * unit) / this.view.zoom,
    });
  }

  private onKey(event: KeyboardEvent, down: boolean): void {
    const target = event.target;
    if (
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      (target instanceof HTMLElement && target.isContentEditable)
    ) {
      return; // 正在输入框里打字（比如填口令）
    }
    if (event.code === "Space") {
      this.spaceHeld = down;
      this.applyCursor();
      event.preventDefault();
      return;
    }
    if (!down) {
      return;
    }
    const key = event.key.toLowerCase();
    if (event.ctrlKey || event.metaKey) {
      if (key === "z") {
        event.preventDefault();
        if (event.shiftKey) {
          this.redo();
        } else {
          this.undo();
        }
      } else if (key === "y") {
        event.preventDefault();
        this.redo();
      }
      return;
    }
    if (key === "e") {
      this.setTool("eraser");
    } else if (key === "p" || key === "b") {
      this.setTool("pen");
    }
  }

  private resetInput(): void {
    this.tracker.reset();
    this.pensDown.clear();
    this.lastSingleTap = null;
    this.spaceHeld = false;
    this.mousePan = null;
    // 画到一半被切走：已经画出来的留下。
    const live = this.live;
    this.live = null;
    if (live) {
      if (live.holdTimer) {
        clearTimeout(live.holdTimer);
        live.holdTimer = null;
      }
      if (live.points.length > 3 || live.snapped) {
        this.commit(live);
      }
    }
    if (this.erasing) {
      const hit = this.erasing.hit;
      this.erasing = null;
      this.board.erase(hit);
    }
    this.redraw();
  }

  // --------------------------------------------------------------- 小工具

  private capture(pointerId: number): void {
    try {
      // 让这支笔之后的事件都发到画布上，哪怕它划到了工具栏上面。
      this.element.setPointerCapture(pointerId);
    } catch {
      // 有的浏览器在个别情况下会拒绝，不影响画。
    }
  }

  private readOffset(): Point {
    const rect = this.element.getBoundingClientRect();
    return { x: rect.left, y: rect.top };
  }

  private sceneX(clientX: number): number {
    return (clientX - this.offset.x) / this.view.zoom - this.view.scrollX;
  }

  private sceneY(clientY: number): number {
    return (clientY - this.offset.y) / this.view.zoom - this.view.scrollY;
  }

  private updatePrefs(patch: Partial<Prefs>): void {
    this.prefs = { ...this.prefs, ...patch };
    this.applyCursor();
    for (const listener of this.prefsListeners) {
      listener();
    }
  }

  private setView(view: Viewport): void {
    this.view = view;
    this.redraw();
    for (const listener of this.viewListeners) {
      listener();
    }
  }

  private applyCursor(): void {
    this.element.dataset.tool = this.spaceHeld ? "pan" : this.prefs.tool;
  }

  // ----------------------------------------------------------------- 画

  private redraw(): void {
    this.baseDirty = true;
    this.topDirty = true;
    this.schedule();
  }

  private schedule(): void {
    if (this.frame !== null) {
      return;
    }
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      if (this.baseDirty) {
        this.baseDirty = false;
        this.drawBase();
      }
      if (this.topDirty) {
        this.topDirty = false;
        this.drawTop();
      }
    });
  }

  /** 让之后画的东西按画布当前的位置和缩放落到屏幕上。 */
  private applyTransform(ctx: CanvasRenderingContext2D): void {
    const k = this.dpr * this.view.zoom;
    ctx.setTransform(k, 0, 0, k, k * this.view.scrollX, k * this.view.scrollY);
  }

  private clear(ctx: CanvasRenderingContext2D): void {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  }

  private drawBase(): void {
    const ctx = this.baseCtx;
    if (!ctx) {
      return;
    }
    this.clear(ctx);
    ctx.fillStyle = CONFIG.background;
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
    this.applyTransform(ctx);
    // 屏幕现在显示的是画上的哪一块；在这之外的笔迹不用画。
    const left = -this.view.scrollX;
    const topEdge = -this.view.scrollY;
    const right = left + this.width / this.view.zoom;
    const bottom = topEdge + this.height / this.view.zoom;
    const fading = this.erasing?.hit;
    for (const stroke of this.board.visible()) {
      const { path, bounds, stroked } = geometry(stroke);
      if (
        this.width > 0 &&
        (bounds.maxX < left || bounds.minX > right || bounds.maxY < topEdge || bounds.minY > bottom)
      ) {
        continue;
      }
      // 橡皮擦碰到、还没抬笔的，先画淡一点。
      ctx.globalAlpha = fading?.has(stroke.id) ? 0.2 : 1;
      paint(ctx, path, stroked, stroke.color, stroke.size);
    }
    ctx.globalAlpha = 1;
  }

  private drawTop(): void {
    const ctx = this.topCtx;
    if (!ctx) {
      return;
    }
    this.clear(ctx);
    this.applyTransform(ctx);
    const live = this.live;
    if (live?.snapped) {
      paint(ctx, shapePath(live.snapped.shape), true, live.color, live.size);
    } else if (live) {
      const points =
        live.predicted.length > 0 ? [...live.points, ...live.predicted] : live.points;
      const path = new Path2D(
        inkPathData({ points, size: live.size, pressure: live.pressure }, false),
      );
      paint(ctx, path, false, live.color, live.size);
    }
    if (this.erasing) {
      ctx.beginPath();
      ctx.arc(
        this.erasing.x,
        this.erasing.y,
        CONFIG.eraserRadiusPx / this.view.zoom,
        0,
        Math.PI * 2,
      );
      ctx.lineWidth = 1 / this.view.zoom;
      ctx.strokeStyle = "#888";
      ctx.stroke();
    }
  }
}

const round = (value: number) => Math.round(value * 100) / 100;

/** 这一下的压力。鼠标没有压感，一律记 0.5，粗细到时候按快慢模拟。 */
function pressureOf(event: PointerEvent, real: boolean): number {
  if (!real) {
    return 0.5;
  }
  // 个别情况下笔会报 0（比如刚接触的一瞬间），给个很轻的值，免得这一点没有宽度。
  return Math.round(Math.max(event.pressure, 0.02) * 1000) / 1000;
}

export type { Stroke };

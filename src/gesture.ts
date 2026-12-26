/**
 * 手势的纯计算部分：不碰页面，也不碰 Excalidraw，所以可以单独测试。
 *
 * 它只回答两个问题：
 * 1. 手指这样移动之后，画布该怎么平移和缩放？
 * 2. 手指全部抬起时，这算不算一次点按？是几根手指的点按？
 */

export interface Point {
  x: number;
  y: number;
}

/** 画布当前的位置和缩放，含义和 Excalidraw 的 scrollX / scrollY / zoom.value 相同。 */
export interface Viewport {
  scrollX: number;
  scrollY: number;
  zoom: number;
}

/** 一次移动带来的变化：手指的中心点从 from 到了 to，手指间距变成原来的 scale 倍。 */
export interface PanZoomDelta {
  from: Point;
  to: Point;
  scale: number;
}

export interface GestureOptions {
  tapSlopPx: number;
  tapMaxMs: number;
  minPinchDistancePx: number;
}

export interface UpResult {
  /** 所有手指都抬起了。 */
  ended: boolean;
  /** 这是一次点按时，给出手指数；否则为 null。 */
  tapFingers: number | null;
  /** 这一轮里画布有没有被移动过。 */
  navigated: boolean;
}

interface Session {
  startedAt: number;
  maxFingers: number;
  /** 有手指的移动超过了点按的容许范围。 */
  moved: boolean;
  navigated: boolean;
  /** 被判成手掌：这一轮既不移动画布，也不算点按。 */
  palm: boolean;
  cancelled: boolean;
  centroid: Point;
  spread: number;
}

interface TrackedPoint extends Point {
  startX: number;
  startY: number;
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

/**
 * 把一次移动应用到画布上。
 *
 * 做法是保证“手指中心点下面的那一处画面”在移动前后是同一处：
 * 先算出移动前中心点对应画面上的哪个位置，再反推移动后画布该在哪。
 * 这样平移和缩放用同一个式子就都对了。
 *
 * offset 是画布左上角在页面里的位置（Excalidraw 的 offsetLeft / offsetTop）。
 */
export function applyPanZoom(
  viewport: Viewport,
  delta: PanZoomDelta,
  offset: Point,
  limits: { minZoom: number; maxZoom: number },
): Viewport {
  const zoom = clamp(viewport.zoom * delta.scale, limits.minZoom, limits.maxZoom);
  const sceneX = (delta.from.x - offset.x) / viewport.zoom - viewport.scrollX;
  const sceneY = (delta.from.y - offset.y) / viewport.zoom - viewport.scrollY;
  return {
    zoom,
    scrollX: (delta.to.x - offset.x) / zoom - sceneX,
    scrollY: (delta.to.y - offset.y) / zoom - sceneY,
  };
}

/** 记录屏幕上的手指，从“第一根落下”到“全部抬起”算一轮。 */
export class GestureTracker {
  private points = new Map<number, TrackedPoint>();
  private session: Session | null = null;

  constructor(private readonly options: GestureOptions) {}

  get fingerCount(): number {
    return this.points.size;
  }

  get active(): boolean {
    return this.session !== null;
  }

  get isPalm(): boolean {
    return this.session?.palm ?? false;
  }

  get hasNavigated(): boolean {
    return this.session?.navigated ?? false;
  }

  get startedAt(): number | null {
    return this.session?.startedAt ?? null;
  }

  has(id: number): boolean {
    return this.points.has(id);
  }

  /** 把这一轮判成手掌，直到手指全部抬起。 */
  markPalm(): void {
    if (this.session) {
      this.session.palm = true;
    }
  }

  /** 手指落下。返回 true 表示这是新一轮的第一根手指。 */
  down(id: number, x: number, y: number, time: number): boolean {
    const first = this.session === null;
    this.points.set(id, { x, y, startX: x, startY: y });
    if (!this.session) {
      this.session = {
        startedAt: time,
        maxFingers: 0,
        moved: false,
        navigated: false,
        palm: false,
        cancelled: false,
        centroid: { x, y },
        spread: 0,
      };
    }
    this.session.maxFingers = Math.max(this.session.maxFingers, this.points.size);
    this.rebase();
    return first;
  }

  /** 手指移动。需要移动画布时返回变化量，否则返回 null。 */
  move(id: number, x: number, y: number): PanZoomDelta | null {
    const point = this.points.get(id);
    const session = this.session;
    if (!point || !session) {
      return null;
    }
    point.x = x;
    point.y = y;
    if (session.palm) {
      return null;
    }
    if (!session.moved) {
      const distance = Math.hypot(x - point.startX, y - point.startY);
      if (distance <= this.options.tapSlopPx) {
        return null;
      }
      // 刚确认是拖动：从现在的位置起算，免得画布跳一下。
      session.moved = true;
      this.rebase();
      return null;
    }
    const { centroid, spread } = this.measure();
    const canPinch =
      this.points.size >= 2 &&
      session.spread >= this.options.minPinchDistancePx &&
      spread >= this.options.minPinchDistancePx;
    const delta: PanZoomDelta = {
      from: session.centroid,
      to: centroid,
      scale: canPinch ? spread / session.spread : 1,
    };
    session.centroid = centroid;
    session.spread = spread;
    session.navigated = true;
    return delta;
  }

  /** 手指抬起，或者被系统取消（cancelled 为 true）。 */
  up(id: number, time: number, cancelled = false): UpResult {
    const session = this.session;
    if (!this.points.delete(id) || !session) {
      return { ended: false, tapFingers: null, navigated: false };
    }
    if (cancelled) {
      session.cancelled = true;
    }
    if (this.points.size > 0) {
      // 还有手指在屏幕上：换个基准继续，免得手指数变化时画布跳一下。
      this.rebase();
      return { ended: false, tapFingers: null, navigated: session.navigated };
    }
    this.session = null;
    const isTap =
      !session.moved &&
      !session.palm &&
      !session.cancelled &&
      time - session.startedAt <= this.options.tapMaxMs;
    return {
      ended: true,
      tapFingers: isTap ? session.maxFingers : null,
      navigated: session.navigated,
    };
  }

  /** 丢掉所有记录，比如页面切到后台时。 */
  reset(): void {
    this.points.clear();
    this.session = null;
  }

  private rebase(): void {
    if (!this.session) {
      return;
    }
    const { centroid, spread } = this.measure();
    this.session.centroid = centroid;
    this.session.spread = spread;
  }

  /** 所有手指的中心点，以及手指到中心点的平均距离。 */
  private measure(): { centroid: Point; spread: number } {
    const count = this.points.size;
    if (count === 0) {
      return { centroid: { x: 0, y: 0 }, spread: 0 };
    }
    let sumX = 0;
    let sumY = 0;
    for (const point of this.points.values()) {
      sumX += point.x;
      sumY += point.y;
    }
    const centroid = { x: sumX / count, y: sumY / count };
    let spread = 0;
    for (const point of this.points.values()) {
      spread += Math.hypot(point.x - centroid.x, point.y - centroid.y);
    }
    return { centroid, spread: spread / count };
  }
}

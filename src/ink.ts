/**
 * 笔迹的形状：从记下来的点算出要填色的轮廓，以及橡皮擦碰没碰到某一笔。
 *
 * 轮廓交给 perfect-freehand 算：给它一串点（带压力），它还回来围着这条线的一圈点，
 * 压得重的地方宽，轻的地方窄。把这一圈连成闭合的形状填上颜色，就是看到的笔迹。
 * 想改笔迹的样子，改 config.ts 里的 stroke 那几个数。
 */
import { getStroke } from "perfect-freehand";

import { CONFIG } from "./config";
import type { Stroke } from "./model";
import { outlinePoints } from "./shapes";
import type { Shape } from "./shapes";

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

type InkInput = Pick<Stroke, "points" | "size" | "pressure">;

const average = (a: number, b: number) => (a + b) / 2;

/**
 * 把一圈轮廓点连成一条平滑的闭合路径（SVG 的路径写法，浏览器的 Path2D 认它）。
 * 这个函数来自 perfect-freehand 的说明文档。
 */
function outlineToPath(outline: number[][]): string {
  const len = outline.length;
  if (len < 4) {
    return "";
  }
  let a = outline[0];
  let b = outline[1];
  const c = outline[2];
  let result = `M${a[0].toFixed(2)},${a[1].toFixed(2)} Q${b[0].toFixed(2)},${b[1].toFixed(
    2,
  )} ${average(b[0], c[0]).toFixed(2)},${average(b[1], c[1]).toFixed(2)} T`;
  for (let i = 2, max = len - 1; i < max; i++) {
    a = outline[i];
    b = outline[i + 1];
    result += `${average(a[0], b[0]).toFixed(2)},${average(a[1], b[1]).toFixed(2)} `;
  }
  return `${result}Z`;
}

/**
 * 一笔的轮廓路径。
 * complete 为 false 表示这一笔还在画：线头先不收尾，接着画时不会跳。
 */
export function inkPathData(ink: InkInput, complete: boolean): string {
  if (ink.points.length === 3) {
    // 只点了一下：画一个圆点，轻重决定大小。
    const [x, y, pressure] = ink.points;
    const r = Math.max(
      (ink.size / 2) * (ink.pressure ? 1 - CONFIG.stroke.thinning * (1 - 2 * pressure) : 1),
      0.5,
    );
    const d = (r * 2).toFixed(2);
    const rr = r.toFixed(2);
    return `M${(x - r).toFixed(2)},${y.toFixed(2)} a${rr},${rr} 0 1,0 ${d},0 a${rr},${rr} 0 1,0 -${d},0 Z`;
  }
  const input: number[][] = [];
  for (let i = 0; i < ink.points.length; i += 3) {
    input.push([ink.points[i], ink.points[i + 1], ink.points[i + 2]]);
  }
  const outline = getStroke(input, {
    size: ink.size,
    thinning: CONFIG.stroke.thinning,
    smoothing: CONFIG.stroke.smoothing,
    streamline: CONFIG.stroke.streamline,
    simulatePressure: !ink.pressure,
    last: complete,
  });
  return outlineToPath(outline);
}

/** 一笔占的范围（画布上的坐标），四周留出笔迹的宽度。 */
export function inkBounds(ink: InkInput): Bounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < ink.points.length; i += 3) {
    minX = Math.min(minX, ink.points[i]);
    maxX = Math.max(maxX, ink.points[i]);
    minY = Math.min(minY, ink.points[i + 1]);
    maxY = Math.max(maxY, ink.points[i + 1]);
  }
  // 压得重时笔迹会比标称的粗，留宽一点。
  const pad = ink.size;
  return { minX: minX - pad, minY: minY - pad, maxX: maxX + pad, maxY: maxY + pad };
}

interface Geometry {
  path: Path2D;
  bounds: Bounds;
  /**
   * 这条路径怎么画。
   * false：路径是笔迹的轮廓，往里填色。
   * true：路径是形状的中线（直线、方框、椭圆），沿着它描一道和笔一样粗的线。
   */
  stroked: boolean;
  /** 橡皮擦用来判断碰没碰到的那串点。 */
  hit: InkInput;
}

/** 规整形状的那两个点，换成 shapes.ts 里的写法。 */
export function shapeOf(stroke: Pick<Stroke, "shape" | "points">): Shape | null {
  if (!stroke.shape || stroke.points.length !== 6) {
    return null;
  }
  const p = stroke.points;
  return { kind: stroke.shape, x1: p[0], y1: p[1], x2: p[3], y2: p[4] };
}

/** 规整形状的中线。 */
export function shapePath(shape: Shape): Path2D {
  const path = new Path2D();
  if (shape.kind === "line") {
    path.moveTo(shape.x1, shape.y1);
    path.lineTo(shape.x2, shape.y2);
  } else if (shape.kind === "rect") {
    path.rect(shape.x1, shape.y1, shape.x2 - shape.x1, shape.y2 - shape.y1);
  } else {
    path.ellipse(
      (shape.x1 + shape.x2) / 2,
      (shape.y1 + shape.y2) / 2,
      Math.abs(shape.x2 - shape.x1) / 2,
      Math.abs(shape.y2 - shape.y1) / 2,
      0,
      0,
      Math.PI * 2,
    );
  }
  return path;
}

/**
 * 画完的笔迹，轮廓只算一次，之后每次重画直接用。
 * 用“点的数组”当钥匙：一笔被删掉又恢复时，点还是同一个数组，不用重算。
 */
const cache = new WeakMap<number[], Geometry>();

export function geometry(stroke: Stroke): Geometry {
  let entry = cache.get(stroke.points);
  if (!entry) {
    const shape = shapeOf(stroke);
    if (shape) {
      // 橡皮擦把形状当成一条沿着轮廓走的线来判断
      const outline = outlinePoints(shape);
      const points: number[] = [];
      for (let i = 0; i < outline.length; i += 2) {
        points.push(outline[i], outline[i + 1], 0.5);
      }
      entry = {
        path: shapePath(shape),
        bounds: inkBounds(stroke),
        stroked: true,
        hit: { points, size: stroke.size, pressure: false },
      };
    } else {
      entry = {
        path: new Path2D(inkPathData(stroke, true)),
        bounds: inkBounds(stroke),
        stroked: false,
        hit: stroke,
      };
    }
    cache.set(stroke.points, entry);
  }
  return entry;
}

/** 按 geometry 说的办法，把一笔画到画布上。 */
export function paint(
  ctx: CanvasRenderingContext2D,
  path: Path2D,
  stroked: boolean,
  color: string,
  size: number,
): void {
  if (stroked) {
    ctx.strokeStyle = color;
    ctx.lineWidth = size;
    ctx.lineCap = "round";
    ctx.lineJoin = "miter"; // 方框的角是尖的
    ctx.stroke(path);
  } else {
    ctx.fillStyle = color;
    ctx.fill(path);
  }
}

/** 点 p 到线段 ab 的距离的平方。 */
function distanceToSegmentSq(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  let t = lengthSq === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / lengthSq;
  t = Math.max(0, Math.min(1, t));
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  return (px - cx) * (px - cx) + (py - cy) * (py - cy);
}

/** 两条线段有没有交叉。 */
function segmentsCross(
  ax: number, ay: number, bx: number, by: number,
  cx: number, cy: number, dx: number, dy: number,
): boolean {
  const side = (px: number, py: number, qx: number, qy: number, rx: number, ry: number) =>
    (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const d1 = side(cx, cy, dx, dy, ax, ay);
  const d2 = side(cx, cy, dx, dy, bx, by);
  const d3 = side(ax, ay, bx, by, cx, cy);
  const d4 = side(ax, ay, bx, by, dx, dy);
  return d1 * d2 < 0 && d3 * d4 < 0;
}

/**
 * 橡皮擦从 (ax, ay) 移到 (bx, by)，半径 radius，有没有碰到这一笔。
 * 做法：看橡皮擦走过的这一小段，离笔迹的每一小段够不够近。
 */
export function eraserHits(
  ink: InkInput,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  radius: number,
): boolean {
  const reach = radius + ink.size / 2;
  const reachSq = reach * reach;
  const { points } = ink;
  if (points.length === 3) {
    return distanceToSegmentSq(points[0], points[1], ax, ay, bx, by) <= reachSq;
  }
  for (let i = 0; i + 5 < points.length; i += 3) {
    const cx = points[i];
    const cy = points[i + 1];
    const dx = points[i + 3];
    const dy = points[i + 4];
    if (
      segmentsCross(ax, ay, bx, by, cx, cy, dx, dy) ||
      distanceToSegmentSq(ax, ay, cx, cy, dx, dy) <= reachSq ||
      distanceToSegmentSq(bx, by, cx, cy, dx, dy) <= reachSq ||
      distanceToSegmentSq(cx, cy, ax, ay, bx, by) <= reachSq ||
      distanceToSegmentSq(dx, dy, ax, ay, bx, by) <= reachSq
    ) {
      return true;
    }
  }
  return false;
}

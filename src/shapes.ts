/**
 * 认形状：手画的一笔，像不像一条直线、一个方框、一个圆。
 *
 * 用法和 GoodNotes、Notability 一样：画完不抬笔，停一下，这一笔就变成规整的形状。
 * 这个文件只管“认”，不碰页面：给它一串点，它回答是什么形状、多大、在哪。
 *
 * 认的办法都很直白：
 *   直线  把头尾连起来，中间没有哪个点离这条连线太远。
 *   方框、圆  头尾接上了。然后拿它的外框分别当成方框和椭圆去比，看每个点离哪个更近。
 *
 * 只认横平竖直的方框和椭圆。斜着的方框、三角形、箭头这一版不认，停多久都还是手画的样子。
 */
import { CONFIG } from "./config";

export type ShapeKind = "line" | "rect" | "ellipse";

/**
 * 认出来的形状，用两个点表示：
 *   直线        起点和终点
 *   方框、椭圆  外框的左上角和右下角
 */
export interface Shape {
  kind: ShapeKind;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface Pt {
  x: number;
  y: number;
}

/** 把挨得太近的点去掉。笔停住时会在原地攒一小堆点，不去掉会把路程算长。 */
function thin(points: number[], minGap: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < points.length; i += 3) {
    const p = { x: points[i], y: points[i + 1] };
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) >= minGap) {
      out.push(p);
    }
  }
  return out;
}

function pathLength(points: Pt[]): number {
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    length += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  return length;
}

/**
 * 认一笔。认不出来返回 null。
 *
 * points 是这一笔的点（x、y、压力三个一组）。
 * zoom 是画布当前的缩放：config 里的尺寸都是屏幕上的像素，要换算到画上。
 */
export function recognize(points: number[], zoom: number): Shape | null {
  const options = CONFIG.shapes;
  const px = 1 / zoom; // 屏幕上的 1 像素在画上是多长
  const pts = thin(points, 2 * px);
  if (pts.length < 2) {
    return null;
  }
  const first = pts[0];
  const last = pts[pts.length - 1];
  const length = pathLength(pts);
  const chord = Math.hypot(last.x - first.x, last.y - first.y);

  // ---- 直线
  if (chord >= options.minSizePx * px) {
    const ux = (last.x - first.x) / chord;
    const uy = (last.y - first.y) / chord;
    let maxOff = 0; // 离“头尾连线”最远的点有多远
    let minAlong = 0; // 沿着连线的方向，最靠前、最靠后的点在哪
    let maxAlong = chord;
    for (const p of pts) {
      const dx = p.x - first.x;
      const dy = p.y - first.y;
      maxOff = Math.max(maxOff, Math.abs(dx * uy - dy * ux));
      const along = dx * ux + dy * uy;
      minAlong = Math.min(minAlong, along);
      maxAlong = Math.max(maxAlong, along);
    }
    const bend = Math.max(options.lineMaxBendPx * px, options.lineMaxBend * chord);
    // 够直，而且没有哪一段画出头尾之外又折回来（那是个钩子，不是直线）。
    if (maxOff <= bend && minAlong >= -bend && maxAlong <= chord + bend) {
      return snapLine({ kind: "line", x1: first.x, y1: first.y, x2: last.x, y2: last.y });
    }
  }

  // ---- 方框、椭圆
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const width = maxX - minX;
  const height = maxY - minY;
  const big = Math.max(width, height);
  const small = Math.min(width, height);
  if (big < options.minSizePx * px || small < big * options.minAspect) {
    return null; // 太小，或者扁得像一条线
  }
  // 头尾接上了没有。收笔常常会画过头、和开头叠上一段，
  // 所以看的是：笔尾离开头那一段最近有多近，或者笔头离结尾那一段最近有多近。
  const third = Math.max(1, Math.floor(pts.length / 3));
  let gap = chord;
  for (let i = 0; i < third; i++) {
    gap = Math.min(
      gap,
      Math.hypot(pts[i].x - last.x, pts[i].y - last.y),
      Math.hypot(pts[pts.length - 1 - i].x - first.x, pts[pts.length - 1 - i].y - first.y),
    );
  }
  if (gap > options.closeGap * big) {
    return null; // 头尾没接上
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const rx = width / 2;
  const ry = height / 2;
  if (length < 0.7 * Math.PI * (rx + ry)) {
    return null; // 走过的路程不够绕一圈（比如来回描的一条弧线）。π(rx+ry) 是椭圆周长的近似
  }
  let ellipseError = 0;
  let rectError = 0;
  for (const p of pts) {
    const dx = p.x - cx;
    const dy = p.y - cy;
    // 在椭圆上的点，这个数正好是 1
    ellipseError += Math.abs(Math.hypot(dx / rx, dy / ry) - 1);
    // 到最近一条边的距离，按短边的一半折算
    rectError += Math.min(rx - Math.abs(dx), ry - Math.abs(dy)) / (small / 2);
  }
  ellipseError /= pts.length;
  rectError /= pts.length;

  // 手画的方框角是圆的、边是斜的，拿去和椭圆比也不算太差；
  // 而手画的圆拿去和方框比，总是差得远。所以只有“明显更像椭圆”时才认成椭圆。
  const kind: ShapeKind = ellipseError <= rectError * options.ellipseBias ? "ellipse" : "rect";
  if ((kind === "ellipse" ? ellipseError : rectError) > options.maxError) {
    return null; // 都不像
  }

  // 长宽差不多时，当成正方形、正圆。
  let w = width;
  let h = height;
  if ((big - small) / big <= options.squareTolerance) {
    w = h = (width + height) / 2;
  }
  return { kind, x1: cx - w / 2, y1: cy - h / 2, x2: cx + w / 2, y2: cy + h / 2 };
}

/** 差一点就横平竖直的直线，掰成横平竖直。 */
export function snapLine(line: Shape): Shape {
  const dx = line.x2 - line.x1;
  const dy = line.y2 - line.y1;
  const tilt = (Math.atan2(Math.abs(dy), Math.abs(dx)) * 180) / Math.PI; // 0 是横，90 是竖
  const limit = CONFIG.shapes.lineSnapDegrees;
  if (tilt <= limit) {
    return { ...line, y2: line.y1 };
  }
  if (tilt >= 90 - limit) {
    return { ...line, x2: line.x1 };
  }
  return line;
}

/**
 * 形状认出来之后笔还没抬：笔往哪移，形状跟着变。
 *   直线        终点跟着笔走。
 *   方框、椭圆  以中心为准整体放大缩小，笔离中心多远，边就到多远。
 *
 * base 是刚认出来时的形状，(fromX, fromY) 是那一刻笔的位置，(toX, toY) 是现在的位置。
 */
export function adjust(
  base: Shape,
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
): Shape {
  if (base.kind === "line") {
    return snapLine({ ...base, x2: toX, y2: toY });
  }
  const cx = (base.x1 + base.x2) / 2;
  const cy = (base.y1 + base.y2) / 2;
  const before = Math.hypot(fromX - cx, fromY - cy);
  const after = Math.hypot(toX - cx, toY - cy);
  const k = before > 0 ? Math.max(after / before, 0.05) : 1;
  const w = ((base.x2 - base.x1) / 2) * k;
  const h = ((base.y2 - base.y1) / 2) * k;
  return { kind: base.kind, x1: cx - w, y1: cy - h, x2: cx + w, y2: cy + h };
}

/** 形状的轮廓线上的点（x、y 两个一组）。方框和椭圆是闭合的，最后一个点回到第一个。 */
export function outlinePoints(shape: Shape): number[] {
  const { x1, y1, x2, y2 } = shape;
  if (shape.kind === "line") {
    return [x1, y1, x2, y2];
  }
  if (shape.kind === "rect") {
    return [x1, y1, x2, y1, x2, y2, x1, y2, x1, y1];
  }
  const cx = (x1 + x2) / 2;
  const cy = (y1 + y2) / 2;
  const rx = Math.abs(x2 - x1) / 2;
  const ry = Math.abs(y2 - y1) / 2;
  const out: number[] = [];
  const steps = 48;
  for (let i = 0; i <= steps; i++) {
    const angle = (i / steps) * Math.PI * 2;
    out.push(cx + rx * Math.cos(angle), cy + ry * Math.sin(angle));
  }
  return out;
}

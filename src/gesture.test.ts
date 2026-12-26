import { describe, expect, it } from "vitest";

import { GestureTracker, applyPanZoom } from "./gesture";

const options = { tapSlopPx: 10, tapMaxMs: 300, minPinchDistancePx: 10 };
const limits = { minZoom: 0.1, maxZoom: 30 };
const origin = { x: 0, y: 0 };

/** 页面上的一点，此刻对应画面上的哪个位置。 */
const toScene = (
  point: { x: number; y: number },
  view: { scrollX: number; scrollY: number; zoom: number },
  offset = origin,
) => ({
  x: (point.x - offset.x) / view.zoom - view.scrollX,
  y: (point.y - offset.y) / view.zoom - view.scrollY,
});

describe("applyPanZoom", () => {
  it("平移时，画布移动的距离要除以缩放倍数", () => {
    const next = applyPanZoom(
      { scrollX: 100, scrollY: 50, zoom: 2 },
      { from: { x: 200, y: 200 }, to: { x: 230, y: 180 }, scale: 1 },
      origin,
      limits,
    );
    expect(next).toEqual({ scrollX: 115, scrollY: 40, zoom: 2 });
  });

  it("缩放时，手指中心点下面的画面位置不变", () => {
    const before = { scrollX: -40, scrollY: 25, zoom: 1.5 };
    const offset = { x: 12, y: 30 };
    const center = { x: 400, y: 300 };
    const after = applyPanZoom(
      before,
      { from: center, to: center, scale: 1.8 },
      offset,
      limits,
    );
    expect(after.zoom).toBeCloseTo(2.7);
    const a = toScene(center, before, offset);
    const b = toScene(center, after, offset);
    expect(b.x).toBeCloseTo(a.x);
    expect(b.y).toBeCloseTo(a.y);
  });

  it("边平移边缩放：原来在旧中心点下的画面，跟到新中心点下", () => {
    const before = { scrollX: 10, scrollY: 10, zoom: 1 };
    const from = { x: 300, y: 300 };
    const to = { x: 340, y: 260 };
    const after = applyPanZoom(before, { from, to, scale: 0.5 }, origin, limits);
    const a = toScene(from, before);
    const b = toScene(to, after);
    expect(b.x).toBeCloseTo(a.x);
    expect(b.y).toBeCloseTo(a.y);
  });

  it("缩放不超出上下限", () => {
    const view = { scrollX: 0, scrollY: 0, zoom: 20 };
    const p = { x: 0, y: 0 };
    expect(applyPanZoom(view, { from: p, to: p, scale: 10 }, origin, limits).zoom).toBe(30);
    expect(applyPanZoom(view, { from: p, to: p, scale: 0.001 }, origin, limits).zoom).toBe(0.1);
  });
});

describe("GestureTracker：拖动", () => {
  it("移动没超过容许范围时不动画布，超过之后才开始，且不跳", () => {
    const t = new GestureTracker(options);
    t.down(1, 100, 100, 0);
    expect(t.move(1, 105, 100)).toBeNull();
    // 这一下刚超过范围：只确认是拖动，还不移动
    expect(t.move(1, 120, 100)).toBeNull();
    const delta = t.move(1, 150, 110);
    expect(delta).toEqual({ from: { x: 120, y: 100 }, to: { x: 150, y: 110 }, scale: 1 });
    expect(t.up(1, 1000)).toEqual({ ended: true, tapFingers: null, navigated: true });
  });

  it("两指张开时给出缩放倍数，中心点不动", () => {
    const t = new GestureTracker(options);
    t.down(1, 100, 200, 0);
    t.down(2, 200, 200, 10);
    t.move(1, 80, 200); // 超过范围，确认拖动；此时间距 120
    const delta = t.move(2, 320, 200); // 间距 240
    expect(delta?.scale).toBeCloseTo(2);
    expect(delta?.from).toEqual({ x: 140, y: 200 });
    expect(delta?.to).toEqual({ x: 200, y: 200 });
  });

  it("中途多一根或少一根手指，画布不跳", () => {
    const t = new GestureTracker(options);
    t.down(1, 100, 100, 0);
    t.move(1, 130, 100);
    t.move(1, 140, 100);
    t.down(2, 300, 300, 50);
    // 第二根手指落下后，第一次移动只按新的中心点算增量
    const delta = t.move(1, 150, 100);
    expect(delta?.from).toEqual({ x: 220, y: 200 });
    expect(delta?.to).toEqual({ x: 225, y: 200 });
    expect(t.up(2, 100).ended).toBe(false);
    const after = t.move(1, 160, 100);
    expect(after).toEqual({ from: { x: 150, y: 100 }, to: { x: 160, y: 100 }, scale: 1 });
  });

  it("两指靠得太近时不算缩放", () => {
    const t = new GestureTracker(options);
    t.down(1, 100, 100, 0);
    t.down(2, 104, 100, 0);
    t.move(1, 100, 130);
    const delta = t.move(2, 104, 130);
    expect(delta?.scale).toBe(1);
  });
});

describe("GestureTracker：点按", () => {
  it("两指很快地点一下，算两指点按", () => {
    const t = new GestureTracker(options);
    expect(t.down(1, 100, 100, 0)).toBe(true);
    expect(t.down(2, 180, 110, 30)).toBe(false);
    expect(t.up(1, 120).tapFingers).toBeNull();
    expect(t.up(2, 140)).toEqual({ ended: true, tapFingers: 2, navigated: false });
  });

  it("三指点按，手指先后抬起也算三指", () => {
    const t = new GestureTracker(options);
    t.down(1, 100, 100, 0);
    t.down(2, 180, 100, 20);
    t.down(3, 260, 100, 40);
    t.up(3, 100);
    t.up(1, 110);
    expect(t.up(2, 130).tapFingers).toBe(3);
  });

  it("手指轻微抖动仍算点按", () => {
    const t = new GestureTracker(options);
    t.down(1, 100, 100, 0);
    expect(t.move(1, 104, 103)).toBeNull();
    expect(t.up(1, 100).tapFingers).toBe(1);
  });

  it("按得太久、拖动过、被系统取消、被判成手掌，都不算点按", () => {
    const long = new GestureTracker(options);
    long.down(1, 0, 0, 0);
    expect(long.up(1, 301).tapFingers).toBeNull();

    const dragged = new GestureTracker(options);
    dragged.down(1, 0, 0, 0);
    dragged.move(1, 30, 0);
    expect(dragged.up(1, 100).tapFingers).toBeNull();

    const cancelled = new GestureTracker(options);
    cancelled.down(1, 0, 0, 0);
    expect(cancelled.up(1, 100, true).tapFingers).toBeNull();

    const palm = new GestureTracker(options);
    palm.down(1, 0, 0, 0);
    palm.markPalm();
    expect(palm.up(1, 100).tapFingers).toBeNull();
  });
});

describe("GestureTracker：手掌", () => {
  it("判成手掌后，怎么移动都不动画布，直到全部抬起", () => {
    const t = new GestureTracker(options);
    t.down(1, 100, 100, 0);
    t.markPalm();
    expect(t.move(1, 200, 200)).toBeNull();
    expect(t.move(1, 300, 300)).toBeNull();
    expect(t.up(1, 2000)).toEqual({ ended: true, tapFingers: null, navigated: false });
    // 下一轮重新开始，不再是手掌
    t.down(2, 0, 0, 3000);
    expect(t.isPalm).toBe(false);
  });
});

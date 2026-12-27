import { describe, expect, it } from "vitest";

import { eraserHits, inkBounds, inkPathData } from "./ink";

const horizontal = { size: 4, pressure: true, points: [0, 0, 0.5, 100, 0, 0.5] };

describe("橡皮擦碰没碰到一笔", () => {
  it("横穿笔迹：碰到", () => {
    expect(eraserHits(horizontal, 50, -30, 50, 30, 5)).toBe(true);
  });

  it("贴着笔迹边上经过，在半径以内：碰到", () => {
    expect(eraserHits(horizontal, 20, 6, 40, 6, 5)).toBe(true);
  });

  it("离得远：没碰到", () => {
    expect(eraserHits(horizontal, 20, 20, 40, 20, 5)).toBe(false);
  });

  it("在笔迹的延长线上、但已经出了头：没碰到", () => {
    expect(eraserHits(horizontal, 120, -5, 120, 5, 5)).toBe(false);
  });

  it("原地点一下也算：点在线上碰到，点在远处没碰到", () => {
    expect(eraserHits(horizontal, 50, 1, 50, 1, 5)).toBe(true);
    expect(eraserHits(horizontal, 50, 40, 50, 40, 5)).toBe(false);
  });

  it("只有一个点的笔迹（一个圆点）也能擦", () => {
    const dot = { size: 6, pressure: true, points: [10, 10, 0.5] };
    expect(eraserHits(dot, 0, 10, 20, 10, 3)).toBe(true);
    expect(eraserHits(dot, 0, 30, 20, 30, 3)).toBe(false);
  });

  it("笔越粗，越容易碰到", () => {
    const thick = { ...horizontal, size: 30 };
    expect(eraserHits(horizontal, 20, 15, 40, 15, 5)).toBe(false);
    expect(eraserHits(thick, 20, 15, 40, 15, 5)).toBe(true);
  });
});

describe("笔迹的形状", () => {
  it("范围比点的范围宽出一个笔迹的宽度", () => {
    expect(inkBounds(horizontal)).toEqual({ minX: -4, minY: -4, maxX: 104, maxY: 4 });
  });

  it("一条线、一个点都能算出闭合的轮廓", () => {
    expect(inkPathData(horizontal, true)).toMatch(/^M.*Z$/);
    expect(inkPathData({ size: 6, pressure: true, points: [10, 10, 0.5] }, true)).toMatch(/^M.*Z$/);
  });

  it("压得重的地方比轻的地方宽", () => {
    const width = (pressure: number) => {
      const path = inkPathData(
        { size: 10, pressure: true, points: [0, 0, pressure, 50, 0, pressure, 100, 0, pressure] },
        true,
      );
      const ys = [...path.matchAll(/(-?[\d.]+),(-?[\d.]+)/g)].map((m) => Number(m[2]));
      return Math.max(...ys) - Math.min(...ys);
    };
    expect(width(0.9)).toBeGreaterThan(width(0.2));
  });
});

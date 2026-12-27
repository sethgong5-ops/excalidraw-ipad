import { describe, expect, it } from "vitest";

import { adjust, outlinePoints, recognize, snapLine } from "./shapes";

/** 固定的“随机数”，每次跑测试手抖的样子都一样。 */
function wobbler(seed: number) {
  let state = seed;
  return (amount: number) => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return (state / 4294967296 - 0.5) * 2 * amount;
  };
}

/** 沿着几个拐点走，每隔 step 记一个点，带一点手抖。 */
function along(corners: number[][], wobble = 0, seed = 1, step = 2): number[] {
  const jitter = wobbler(seed);
  const out: number[] = [];
  for (let i = 0; i + 1 < corners.length; i++) {
    const [ax, ay] = corners[i];
    const [bx, by] = corners[i + 1];
    const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / step));
    for (let k = 0; k < n; k++) {
      out.push(ax + ((bx - ax) * k) / n + jitter(wobble), ay + ((by - ay) * k) / n + jitter(wobble), 0.5);
    }
  }
  const last = corners[corners.length - 1];
  out.push(last[0], last[1], 0.5);
  return out;
}

/** 手画的椭圆：从 startDeg 画到 endDeg，半径带一点起伏。 */
function loop(cx: number, cy: number, rx: number, ry: number, startDeg = 0, endDeg = 360, wobble = 0, seed = 1) {
  const jitter = wobbler(seed);
  const corners: number[][] = [];
  for (let a = startDeg; a <= endDeg; a += 4) {
    const rad = (a * Math.PI) / 180;
    const k = 1 + jitter(wobble);
    corners.push([cx + rx * k * Math.cos(rad), cy + ry * k * Math.sin(rad)]);
  }
  return along(corners, 0, seed);
}

describe("直线", () => {
  it("手抖着画的一条斜线：认成直线，起点终点不变", () => {
    const shape = recognize(along([[0, 0], [300, 120]], 2), 1);
    expect(shape?.kind).toBe("line");
    expect(Math.hypot(shape!.x1, shape!.y1)).toBeLessThan(4);
    expect(shape).toMatchObject({ x2: 300, y2: 120 });
  });

  it("略微弯一点的线也认", () => {
    const shape = recognize(along([[0, 0], [100, 8], [200, 10], [300, 0]], 1), 1);
    expect(shape?.kind).toBe("line");
  });

  it("差一点就水平、差一点就竖直的，掰成横平竖直", () => {
    const flat = recognize(along([[0, 100], [300, 112]], 1), 1)!;
    expect(flat.kind).toBe("line");
    expect(flat.y2).toBe(flat.y1);
    const upright = recognize(along([[50, 0], [58, 300]], 1), 1)!;
    expect(upright.kind).toBe("line");
    expect(upright.x2).toBe(upright.x1);
  });

  it("斜得明显的不掰", () => {
    expect(snapLine({ kind: "line", x1: 0, y1: 0, x2: 100, y2: 30 })).toMatchObject({ x2: 100, y2: 30 });
  });

  it("笔停在终点时攒的一小堆点，不影响认直线", () => {
    const points = along([[0, 0], [200, 50]], 1);
    const jitter = wobbler(7);
    for (let i = 0; i < 120; i++) {
      points.push(200 + jitter(1.5), 50 + jitter(1.5), 0.5);
    }
    expect(recognize(points, 1)?.kind).toBe("line");
  });
});

describe("方框", () => {
  it("手画的长方形（角有点圆、线有点抖、收笔没完全对上）：认成方框", () => {
    const shape = recognize(
      along([[10, 5], [205, 0], [200, 118], [3, 122], [6, 12]], 2.5, 3),
      1,
    );
    expect(shape?.kind).toBe("rect");
    expect(shape!.x2 - shape!.x1).toBeGreaterThan(190);
    expect(shape!.y2 - shape!.y1).toBeGreaterThan(110);
    expect(shape!.y2 - shape!.y1).toBeLessThan(135);
  });

  it("长宽差不多的：变成正方形", () => {
    const shape = recognize(along([[0, 0], [150, 3], [147, 160], [-4, 156], [0, 6]], 2, 5), 1);
    expect(shape?.kind).toBe("rect");
    expect(shape!.x2 - shape!.x1).toBeCloseTo(shape!.y2 - shape!.y1);
  });

  it("从哪个角起笔、顺时针逆时针都认", () => {
    const corners = [[200, 120], [0, 120], [0, 0], [200, 0], [200, 120]];
    expect(recognize(along(corners, 2, 9), 1)?.kind).toBe("rect");
    expect(recognize(along([...corners].reverse(), 2, 9), 1)?.kind).toBe("rect");
  });
});

describe("圆", () => {
  it("手画的圆（不太圆、收笔留了个小缺口）：认成正圆", () => {
    const shape = recognize(loop(200, 200, 80, 86, 10, 350, 0.05, 2), 1);
    expect(shape?.kind).toBe("ellipse");
    expect(shape!.x2 - shape!.x1).toBeCloseTo(shape!.y2 - shape!.y1);
  });

  it("明显是扁的：认成椭圆，长宽照画的来", () => {
    const shape = recognize(loop(200, 200, 140, 60, 0, 360, 0.04, 4), 1);
    expect(shape?.kind).toBe("ellipse");
    expect((shape!.x2 - shape!.x1) / (shape!.y2 - shape!.y1)).toBeGreaterThan(2);
  });

  it("收笔画过了头、多绕了一段的也认", () => {
    expect(recognize(loop(0, 0, 90, 90, 0, 420, 0.04, 6), 1)?.kind).toBe("ellipse");
  });
});

describe("不该认的", () => {
  const cases: Array<[string, number[]]> = [
    ["一条弧线（半个圆）", loop(0, 0, 100, 100, 0, 180)],
    ["字母 C", loop(0, 0, 80, 100, 40, 320)],
    ["字母 S", along([[80, 0], [20, 10], [10, 50], [70, 90], [80, 140], [10, 160]], 1)],
    ["折线 V", along([[0, 0], [60, 150], [120, 0]], 1)],
    ["直角 L", along([[0, 0], [0, 150], [120, 150]], 1)],
    ["带钩的线（画过头又折回来）", along([[0, 0], [260, 0], [200, 6]], 1)],
    ["锯齿线", along([[0, 0], [30, 60], [60, 0], [90, 60], [120, 0], [150, 60]], 1)],
    ["三角形", along([[0, 150], [100, 0], [200, 150], [0, 150]], 1)],
    ["菱形（斜着的方框）", along([[100, 0], [200, 100], [100, 200], [0, 100], [100, 0]], 1)],
    ["来回描的一条线", along([[0, 0], [200, 20], [0, 4], [200, 24], [2, 6]], 1)],
    ["数字 8", [...loop(0, 0, 50, 50), ...loop(0, 100, 50, 50)]],
    ["乱涂的一团", along([[0, 0], [100, 80], [20, 90], [90, 10], [50, 100], [10, 40], [100, 50], [0, 0]], 3)],
  ];
  for (const [name, points] of cases) {
    it(name, () => {
      expect(recognize(points, 1)).toBeNull();
    });
  }

  it("写字大小的小圈、短横：太小，不认", () => {
    expect(recognize(loop(0, 0, 9, 11), 1)).toBeNull();
    expect(recognize(along([[0, 0], [22, 1]], 0.5), 1)).toBeNull();
  });

  it("“太小”按屏幕上的大小算：画布放大 4 倍后，同样的小圈在屏幕上够大了，就认", () => {
    expect(recognize(loop(0, 0, 9, 11, 0, 360, 0, 1), 4)?.kind).toBe("ellipse");
  });
});

describe("认出来之后笔没抬，接着调", () => {
  it("直线：终点跟着笔走，起点不动", () => {
    const line = { kind: "line" as const, x1: 0, y1: 0, x2: 100, y2: 50 };
    expect(adjust(line, 100, 50, 160, 90)).toEqual({ kind: "line", x1: 0, y1: 0, x2: 160, y2: 90 });
  });

  it("直线：调到差不多水平时也会掰平", () => {
    const line = { kind: "line" as const, x1: 0, y1: 0, x2: 100, y2: 50 };
    expect(adjust(line, 100, 50, 200, 6)).toMatchObject({ x2: 200, y2: 0 });
  });

  it("方框、圆：笔离中心远一倍，就大一倍，中心不动", () => {
    const rect = { kind: "rect" as const, x1: 0, y1: 0, x2: 100, y2: 60 };
    // 中心 (50, 30)。笔从 (100, 30) 移到 (150, 30)：离中心从 50 变成 100
    expect(adjust(rect, 100, 30, 150, 30)).toEqual({ kind: "rect", x1: -50, y1: -30, x2: 150, y2: 90 });
  });
});

describe("轮廓上的点（橡皮擦用）", () => {
  it("方框是闭合的四条边，椭圆是一圈", () => {
    expect(outlinePoints({ kind: "rect", x1: 0, y1: 0, x2: 10, y2: 5 })).toEqual([0, 0, 10, 0, 10, 5, 0, 5, 0, 0]);
    const ring = outlinePoints({ kind: "ellipse", x1: 0, y1: 0, x2: 20, y2: 10 });
    expect(ring.slice(0, 2)).toEqual([20, 5]);
    expect(ring[ring.length - 2]).toBeCloseTo(20);
  });
});

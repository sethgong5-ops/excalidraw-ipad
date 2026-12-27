/**
 * 在模拟的浏览器里，向画布发笔、手指、鼠标的事件，看画的数据和画布位置变成了什么。
 * 这里验证的是“谁的动作被当成了什么”，验证不了 iPad 上的手感和 Safari 自己的行为。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BoardCanvas } from "./canvas";
import { CONFIG } from "./config";
import { Board } from "./model";

let board: Board;
let canvas: BoardCanvas;
let toasts: string[];
let clock = 1000;

const tick = (ms: number) => {
  clock += ms;
};

type Kind = "pen" | "touch" | "mouse";

interface Extra {
  pressure?: number;
  button?: number;
  buttons?: number;
  coalesced?: Array<{ x: number; y: number; pressure?: number }>;
}

function pointer(type: string, kind: Kind, id: number, x: number, y: number, extra: Extra = {}) {
  const up = type === "pointerup" || type === "pointercancel";
  const event = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: id,
    pointerType: kind,
    clientX: x,
    clientY: y,
    button: extra.button ?? 0,
    buttons: extra.buttons ?? (up ? 0 : 1),
    pressure: extra.pressure ?? (up ? 0 : 0.5),
  });
  Object.defineProperty(event, "timeStamp", { value: clock });
  if (extra.coalesced) {
    const samples = extra.coalesced.map(
      (sample) =>
        new PointerEvent("pointermove", {
          pointerId: 999, // Safari 18.2 里这个编号是错的，代码不能依赖它
          pointerType: kind,
          clientX: sample.x,
          clientY: sample.y,
          pressure: sample.pressure ?? 0.5,
        }),
    );
    Object.defineProperty(event, "getCoalescedEvents", { value: () => samples });
  }
  canvas.element.dispatchEvent(event);
}

/** 用笔（或鼠标）从一处画到另一处。 */
function draw(kind: Kind, from: [number, number], to: [number, number], steps = 10) {
  tick(1000);
  pointer("pointerdown", kind, 50, from[0], from[1]);
  for (let i = 1; i <= steps; i++) {
    tick(8);
    pointer(
      "pointermove",
      kind,
      50,
      from[0] + ((to[0] - from[0]) * i) / steps,
      from[1] + ((to[1] - from[1]) * i) / steps,
    );
  }
  pointer("pointerup", kind, 50, to[0], to[1]);
}

function fingerTap(x: number, y: number, gap: number, fingers = 1) {
  tick(gap);
  for (let i = 0; i < fingers; i++) {
    pointer("pointerdown", "touch", 10 + i, x + i * 60, y);
  }
  tick(60);
  for (let i = 0; i < fingers; i++) {
    pointer("pointerup", "touch", 10 + i, x + i * 60, y);
  }
}

const strokes = () => board.visible();

beforeEach(() => {
  board = new Board();
  toasts = [];
  canvas = new BoardCanvas(board, { toast: (message) => toasts.push(message) });
  document.body.append(canvas.element);
  canvas.resize();
});

afterEach(() => {
  canvas.destroy();
});

describe("笔", () => {
  it("画出一笔，带着真实的压力", () => {
    tick(1000);
    pointer("pointerdown", "pen", 50, 100, 100, { pressure: 0.2 });
    pointer("pointermove", "pen", 50, 120, 110, { pressure: 0.6 });
    pointer("pointermove", "pen", 50, 140, 120, { pressure: 0.9 });
    pointer("pointerup", "pen", 50, 140, 120);
    expect(strokes()).toHaveLength(1);
    const [stroke] = strokes();
    expect(stroke.pressure).toBe(true);
    expect(stroke.points).toEqual([100, 100, 0.2, 120, 110, 0.6, 140, 120, 0.9]);
    expect(stroke.color).toBe(CONFIG.colors[0]);
  });

  it("一帧里笔报的几个位置都记下来（coalesced events）", () => {
    tick(1000);
    pointer("pointerdown", "pen", 50, 0, 0);
    pointer("pointermove", "pen", 50, 30, 0, {
      coalesced: [
        { x: 10, y: 0, pressure: 0.3 },
        { x: 20, y: 0, pressure: 0.4 },
        { x: 30, y: 0, pressure: 0.5 },
      ],
    });
    pointer("pointerup", "pen", 50, 30, 0);
    expect(strokes()[0].points).toEqual([0, 0, 0.5, 10, 0, 0.3, 20, 0, 0.4, 30, 0, 0.5]);
  });

  it("点一下是一个点", () => {
    tick(1000);
    pointer("pointerdown", "pen", 50, 100, 100);
    pointer("pointerup", "pen", 50, 100, 100);
    expect(strokes()).toHaveLength(1);
    expect(strokes()[0].points).toHaveLength(3);
  });

  it("笔悬在屏幕上方移动（没有落下）不画", () => {
    pointer("pointermove", "pen", 50, 100, 100, { buttons: 0, pressure: 0 });
    pointer("pointermove", "pen", 50, 200, 200, { buttons: 0, pressure: 0 });
    expect(strokes()).toHaveLength(0);
  });

  it("笔停着不动时不攒重复的点", () => {
    tick(1000);
    pointer("pointerdown", "pen", 50, 100, 100);
    for (let i = 0; i < 20; i++) {
      pointer("pointermove", "pen", 50, 100, 100);
    }
    pointer("pointerup", "pen", 50, 100, 100);
    expect(strokes()[0].points).toHaveLength(3);
  });

  it("画布移动、缩放过之后，点记的是画上的位置而不是屏幕上的位置", () => {
    canvas.destroy();
    canvas = new BoardCanvas(board, { view: { scrollX: 50, scrollY: -20, zoom: 2 } });
    document.body.append(canvas.element);
    tick(1000);
    pointer("pointerdown", "pen", 50, 200, 100);
    pointer("pointerup", "pen", 50, 200, 100);
    // 屏幕上的 (200, 100) = 画上的 (200 / 2 - 50, 100 / 2 + 20)
    expect(strokes()[0].points.slice(0, 2)).toEqual([50, 70]);
  });

  it("换了颜色和粗细之后，新画的一笔用新的", () => {
    canvas.setColor(CONFIG.colors[2]);
    canvas.setSize(CONFIG.sizes[2]);
    draw("pen", [0, 0], [50, 50]);
    expect(strokes()[0].color).toBe(CONFIG.colors[2]);
    expect(strokes()[0].size).toBe(CONFIG.sizes[2]);
  });
});

describe("手指", () => {
  it("一根手指拖动是平移，不画线", () => {
    tick(1000);
    pointer("pointerdown", "touch", 1, 100, 100);
    pointer("pointermove", "touch", 1, 130, 100); // 超过点按的范围，确认是拖动
    pointer("pointermove", "touch", 1, 180, 140);
    pointer("pointerup", "touch", 1, 180, 140);
    expect(strokes()).toHaveLength(0);
    expect(canvas.getView()).toMatchObject({ scrollX: 50, scrollY: 40, zoom: 1 });
  });

  it("两根手指张开是放大，手指中间的那一处画面不动", () => {
    tick(1000);
    pointer("pointerdown", "touch", 1, 100, 200);
    pointer("pointerdown", "touch", 2, 200, 200);
    pointer("pointermove", "touch", 1, 80, 200);
    pointer("pointermove", "touch", 2, 220, 200);
    pointer("pointermove", "touch", 1, 50, 200);
    pointer("pointermove", "touch", 2, 250, 200);
    pointer("pointerup", "touch", 1, 50, 200);
    pointer("pointerup", "touch", 2, 250, 200);
    const view = canvas.getView();
    expect(view.zoom).toBeGreaterThan(1.3);
    // 确认是拖动的那一刻（第一根手指移到 80），两指中点在 (140, 200)，下面是画上的 (140, 200)。
    // 之后中点移到了 (150, 200)，它下面应该还是画上的那一处。
    expect(150 / view.zoom - view.scrollX).toBeCloseTo(140, 0);
    expect(200 / view.zoom - view.scrollY).toBeCloseTo(200, 0);
    expect(strokes()).toHaveLength(0);
  });

  it("两指点一下撤销，三指点一下重做", () => {
    draw("pen", [0, 0], [50, 50]);
    fingerTap(200, 300, 1000, 2);
    expect(strokes()).toHaveLength(0);
    expect(toasts).toContain("撤销");
    fingerTap(200, 300, 1000, 3);
    expect(strokes()).toHaveLength(1);
    expect(toasts).toContain("重做");
  });

  it("连点两下切到橡皮擦，再连点两下换回笔", () => {
    fingerTap(300, 300, 1000);
    fingerTap(305, 298, 150);
    expect(canvas.getPrefs().tool).toBe("eraser");
    fingerTap(300, 300, 1000);
    fingerTap(300, 300, 150);
    expect(canvas.getPrefs().tool).toBe("pen");
    expect(strokes()).toHaveLength(0);
  });

  it("只点一下、两下隔太久、离太远，都不切", () => {
    fingerTap(300, 300, 1000);
    fingerTap(300, 300, 800);
    fingerTap(500, 300, 150);
    expect(canvas.getPrefs().tool).toBe("pen");
  });
});

describe("手掌", () => {
  it("笔在画的时候碰到屏幕的手掌：这一笔不断，画布不动", () => {
    tick(1000);
    pointer("pointerdown", "pen", 50, 100, 100);
    pointer("pointermove", "pen", 50, 120, 100);
    pointer("pointerdown", "touch", 7, 500, 600);
    pointer("pointermove", "touch", 7, 560, 660);
    pointer("pointermove", "pen", 50, 140, 100);
    pointer("pointermove", "touch", 7, 620, 700);
    pointer("pointerup", "touch", 7, 620, 700);
    pointer("pointermove", "pen", 50, 160, 100);
    pointer("pointerup", "pen", 50, 160, 100);
    expect(strokes()).toHaveLength(1);
    expect(strokes()[0].points).toHaveLength(12);
    expect(canvas.getView()).toMatchObject({ scrollX: 0, scrollY: 0, zoom: 1 });
  });

  it("手掌先碰到屏幕并带动了画布，笔紧跟着落下：画布回到原位", () => {
    tick(1000);
    pointer("pointerdown", "touch", 7, 500, 600);
    pointer("pointermove", "touch", 7, 540, 640);
    pointer("pointermove", "touch", 7, 580, 680);
    expect(canvas.getView().scrollX).not.toBe(0);
    tick(100);
    pointer("pointerdown", "pen", 50, 100, 100);
    expect(canvas.getView()).toMatchObject({ scrollX: 0, scrollY: 0 });
    pointer("pointermove", "touch", 7, 640, 720);
    pointer("pointerup", "pen", 50, 100, 100);
    pointer("pointerup", "touch", 7, 640, 720);
    expect(canvas.getView()).toMatchObject({ scrollX: 0, scrollY: 0 });
    expect(strokes()[0].points.slice(0, 2)).toEqual([100, 100]);
  });

  it("笔刚离开屏幕时碰到的手指：不撤销，也不切橡皮擦", () => {
    draw("pen", [0, 0], [50, 50]);
    fingerTap(300, 500, 100, 2);
    expect(strokes()).toHaveLength(1);
    fingerTap(300, 500, 100);
    fingerTap(300, 500, 100);
    expect(canvas.getPrefs().tool).toBe("pen");
  });
});

describe("橡皮擦", () => {
  beforeEach(() => {
    draw("pen", [0, 100], [200, 100]); // 一条横线
    draw("pen", [0, 300], [200, 300]); // 下面再一条
  });

  it("划过哪一笔，擦掉哪一整笔；没碰到的留着", () => {
    canvas.setTool("eraser");
    draw("pen", [100, 60], [100, 140]);
    expect(strokes()).toHaveLength(1);
    expect(strokes()[0].points[1]).toBe(300);
  });

  it("一次划过两笔算一步，撤销一次都回来", () => {
    canvas.setTool("eraser");
    draw("pen", [100, 60], [100, 340]);
    expect(strokes()).toHaveLength(0);
    canvas.undo();
    expect(strokes()).toHaveLength(2);
  });

  it("没碰到任何笔迹时什么都不变，也不多出撤销的一步", () => {
    canvas.setTool("eraser");
    draw("pen", [400, 400], [500, 500]);
    expect(strokes()).toHaveLength(2);
    canvas.undo(); // 撤销的应该是第二条横线
    expect(strokes()).toHaveLength(1);
  });

  it("笔上带橡皮擦键的，按着那个键就是擦，不用切工具", () => {
    tick(1000);
    pointer("pointerdown", "pen", 50, 100, 60, { button: 5, buttons: 32 });
    pointer("pointermove", "pen", 50, 100, 140, { buttons: 32 });
    pointer("pointerup", "pen", 50, 100, 140);
    expect(strokes()).toHaveLength(1);
    expect(canvas.getPrefs().tool).toBe("pen");
  });

  it("画布缩小时，橡皮擦在屏幕上还是那么大", () => {
    canvas.destroy();
    canvas = new BoardCanvas(board, { view: { scrollX: 0, scrollY: 0, zoom: 0.5 } });
    document.body.append(canvas.element);
    canvas.setTool("eraser");
    // 画上 y=100 的横线，现在在屏幕的 y=50。屏幕上离它 30 像素的地方划过：不该碰到。
    draw("pen", [10, 80], [90, 80]);
    expect(strokes()).toHaveLength(2);
    draw("pen", [10, 55], [90, 55]);
    expect(strokes()).toHaveLength(1);
  });
});

describe("画完不抬笔，停一下，变成规整的形状", () => {
  beforeEach(() => {
    // 只接管定时器，好让“停了半秒”在测试里一瞬间过去
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const hold = (ms: number = CONFIG.shapes.holdMs) => vi.advanceTimersByTime(ms);

  /** 用笔沿着几个拐点画过去，不抬笔。 */
  function trace(corners: number[][], step = 6) {
    tick(1000);
    pointer("pointerdown", "pen", 50, corners[0][0], corners[0][1]);
    for (let i = 0; i + 1 < corners.length; i++) {
      const [ax, ay] = corners[i];
      const [bx, by] = corners[i + 1];
      const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / step));
      for (let k = 1; k <= n; k++) {
        pointer("pointermove", "pen", 50, ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n);
      }
    }
  }

  const circle = (cx: number, cy: number, r: number) => {
    const corners: number[][] = [];
    for (let a = 0; a <= 360; a += 6) {
      const rad = (a * Math.PI) / 180;
      corners.push([cx + r * Math.cos(rad), cy + r * 1.06 * Math.sin(rad)]);
    }
    return corners;
  };

  const lift = (x: number, y: number) => pointer("pointerup", "pen", 50, x, y);

  it("直线：停够时间再抬笔，存下来的是一条直线", () => {
    trace([[100, 100], [200, 130], [300, 150], [400, 190]]);
    hold();
    lift(400, 190);
    const [stroke] = strokes();
    expect(stroke.shape).toBe("line");
    expect(stroke.points).toEqual([100, 100, 0.5, 400, 190, 0.5]);
  });

  it("没停够就抬笔：还是手画的一笔", () => {
    trace([[100, 100], [400, 190]]);
    hold(CONFIG.shapes.holdMs - 100);
    lift(400, 190);
    expect(strokes()[0].shape).toBeUndefined();
    expect(strokes()[0].points.length).toBeGreaterThan(6);
  });

  it("一直在动（哪怕画了很久）不会变", () => {
    tick(1000);
    pointer("pointerdown", "pen", 50, 100, 100);
    for (let i = 1; i <= 20; i++) {
      hold(200);
      pointer("pointermove", "pen", 50, 100 + i * 15, 100);
    }
    lift(400, 100);
    expect(strokes()[0].shape).toBeUndefined();
  });

  it("停住时笔尖微微晃动，不会打断计时", () => {
    trace([[100, 100], [400, 190]]);
    for (let i = 0; i < 5; i++) {
      hold(100);
      pointer("pointermove", "pen", 50, 400 + (i % 2 ? 1 : -1), 190 + (i % 2 ? -1 : 1));
    }
    lift(400, 190);
    expect(strokes()[0].shape).toBe("line");
  });

  it("方框：长宽差不多的变成正方形", () => {
    trace([[100, 100], [300, 104], [296, 310], [98, 305], [102, 108]]);
    hold();
    lift(102, 108);
    const [stroke] = strokes();
    expect(stroke.shape).toBe("rect");
    const [x1, y1, , x2, y2] = stroke.points;
    expect(x2 - x1).toBeCloseTo(y2 - y1);
    expect(x2 - x1).toBeGreaterThan(190);
  });

  it("长方形保持画的长宽", () => {
    trace([[100, 100], [400, 100], [400, 200], [100, 200], [100, 104]]);
    hold();
    lift(100, 104);
    expect(strokes()[0]).toMatchObject({ shape: "rect", points: [100, 100, 0.5, 400, 200, 0.5] });
  });

  it("圆：不太圆的一圈变成正圆", () => {
    trace(circle(300, 300, 80));
    hold();
    lift(380, 300);
    const [stroke] = strokes();
    expect(stroke.shape).toBe("ellipse");
    const [x1, y1, , x2, y2] = stroke.points;
    expect(x2 - x1).toBeCloseTo(y2 - y1);
    expect((x1 + x2) / 2).toBeCloseTo(300, 0);
  });

  it("变成直线后笔没抬：接着移动，终点跟着笔走", () => {
    trace([[100, 100], [400, 190]]);
    hold();
    pointer("pointermove", "pen", 50, 450, 260);
    pointer("pointermove", "pen", 50, 500, 330);
    lift(500, 330);
    expect(strokes()[0]).toMatchObject({ shape: "line", points: [100, 100, 0.5, 500, 330, 0.5] });
  });

  it("变成圆后笔没抬：往外移就放大，中心不动", () => {
    trace(circle(300, 300, 80));
    hold();
    pointer("pointermove", "pen", 50, 420, 300);
    pointer("pointermove", "pen", 50, 460, 300); // 离中心从 80 到 160
    lift(460, 300);
    const [x1, y1, , x2, y2] = strokes()[0].points;
    expect((x1 + x2) / 2).toBeCloseTo(300, 0);
    expect((y1 + y2) / 2).toBeCloseTo(300, 0);
    expect(x2 - x1).toBeGreaterThan(300);
  });

  it("形状刚变出来时笔尖的一点晃动，不会把它带歪", () => {
    trace([[100, 100], [400, 190]]);
    hold();
    pointer("pointermove", "pen", 50, 402, 191);
    lift(402, 191);
    expect(strokes()[0].points).toEqual([100, 100, 0.5, 400, 190, 0.5]);
  });

  it("不像任何形状的（锯齿线），停多久都还是手画的", () => {
    trace([[100, 100], [140, 200], [180, 100], [220, 200], [260, 100]]);
    hold(3000);
    lift(260, 100);
    expect(strokes()[0].shape).toBeUndefined();
  });

  it("写字大小的小圈，停一下也不变", () => {
    trace(circle(300, 300, 10), 2);
    hold();
    lift(310, 300);
    expect(strokes()[0].shape).toBeUndefined();
  });

  it("形状和普通的一笔一样：撤销拿掉，重做放回", () => {
    trace([[100, 100], [400, 190]]);
    hold();
    lift(400, 190);
    canvas.undo();
    expect(strokes()).toHaveLength(0);
    canvas.redo();
    expect(strokes()[0].shape).toBe("line");
  });

  it("橡皮擦：划过方框的边才擦掉，从框里面划过不算", () => {
    trace([[100, 100], [400, 100], [400, 300], [100, 300], [100, 104]]);
    hold();
    lift(100, 104);
    canvas.setTool("eraser");
    vi.useRealTimers();
    draw("pen", [200, 180], [300, 220]); // 在框里面
    expect(strokes()).toHaveLength(1);
    draw("pen", [380, 200], [420, 200]); // 横穿右边
    expect(strokes()).toHaveLength(0);
  });

  it("橡皮擦：圆也是划过那一圈线才擦掉", () => {
    trace(circle(300, 300, 80));
    hold();
    lift(380, 300);
    canvas.setTool("eraser");
    vi.useRealTimers();
    draw("pen", [280, 290], [320, 310]); // 圆心附近
    expect(strokes()).toHaveLength(1);
    draw("pen", [300, 200], [300, 240]); // 穿过顶上的弧
    expect(strokes()).toHaveLength(0);
  });

  it("鼠标也一样：画完按着不动", () => {
    tick(1000);
    pointer("pointerdown", "mouse", 50, 100, 100);
    for (let i = 1; i <= 30; i++) {
      pointer("pointermove", "mouse", 50, 100 + i * 10, 100 + i * 3);
    }
    hold();
    pointer("pointerup", "mouse", 50, 400, 190);
    expect(strokes()[0].shape).toBe("line");
  });

  it("在 config.ts 里关掉之后，停多久都不变", () => {
    const shapes = CONFIG.shapes as { enabled: boolean };
    shapes.enabled = false;
    try {
      trace([[100, 100], [400, 190]]);
      hold(3000);
      lift(400, 190);
      expect(strokes()[0].shape).toBeUndefined();
    } finally {
      shapes.enabled = true;
    }
  });

  it("画布放大后画的形状，位置和大小记的是画上的，不是屏幕上的", () => {
    canvas.destroy();
    canvas = new BoardCanvas(board, { view: { scrollX: 0, scrollY: 0, zoom: 2 } });
    document.body.append(canvas.element);
    trace([[100, 100], [400, 100], [400, 200], [100, 200], [100, 104]]);
    hold();
    lift(100, 104);
    expect(strokes()[0]).toMatchObject({ shape: "rect", points: [50, 50, 0.5, 200, 100, 0.5] });
  });
});

describe("鼠标和键盘（在电脑上）", () => {
  it("左键拖动画一笔，粗细按快慢模拟", () => {
    draw("mouse", [10, 10], [100, 60]);
    expect(strokes()).toHaveLength(1);
    expect(strokes()[0].pressure).toBe(false);
  });

  it("没按着键移动鼠标不画；右键不画", () => {
    pointer("pointermove", "mouse", 1, 100, 100, { buttons: 0 });
    pointer("pointerdown", "mouse", 1, 100, 100, { button: 2, buttons: 2 });
    pointer("pointermove", "mouse", 1, 150, 150, { buttons: 2 });
    pointer("pointerup", "mouse", 1, 150, 150, { button: 2 });
    expect(strokes()).toHaveLength(0);
  });

  it("中键拖动是平移", () => {
    pointer("pointerdown", "mouse", 1, 100, 100, { button: 1, buttons: 4 });
    pointer("pointermove", "mouse", 1, 160, 130, { buttons: 4 });
    pointer("pointerup", "mouse", 1, 160, 130, { button: 1 });
    expect(strokes()).toHaveLength(0);
    expect(canvas.getView()).toMatchObject({ scrollX: 60, scrollY: 30 });
  });

  it("按住空格再用左键拖动也是平移", () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", key: " " }));
    pointer("pointerdown", "mouse", 1, 100, 100);
    pointer("pointermove", "mouse", 1, 120, 150);
    pointer("pointerup", "mouse", 1, 120, 150);
    window.dispatchEvent(new KeyboardEvent("keyup", { code: "Space", key: " " }));
    expect(strokes()).toHaveLength(0);
    expect(canvas.getView()).toMatchObject({ scrollX: 20, scrollY: 50 });
  });

  it("滚轮平移；按着 Ctrl 滚（触控板捏合）是以鼠标所在处为中心缩放", () => {
    canvas.element.dispatchEvent(
      new WheelEvent("wheel", { deltaX: 30, deltaY: 50, bubbles: true, cancelable: true }),
    );
    expect(canvas.getView()).toMatchObject({ scrollX: -30, scrollY: -50, zoom: 1 });
    canvas.element.dispatchEvent(
      new WheelEvent("wheel", {
        deltaY: -50,
        ctrlKey: true,
        clientX: 200,
        clientY: 100,
        bubbles: true,
        cancelable: true,
      }),
    );
    const view = canvas.getView();
    expect(view.zoom).toBeGreaterThan(1);
    // 鼠标下面原来是画上的 (230, 150)，缩放后还是
    expect(200 / view.zoom - view.scrollX).toBeCloseTo(230);
    expect(100 / view.zoom - view.scrollY).toBeCloseTo(150);
  });

  it("Ctrl+Z 撤销，Ctrl+Shift+Z 重做，E 换橡皮擦，P 换笔", () => {
    draw("mouse", [10, 10], [100, 60]);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", code: "KeyZ", ctrlKey: true }));
    expect(strokes()).toHaveLength(0);
    window.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Z", code: "KeyZ", ctrlKey: true, shiftKey: true }),
    );
    expect(strokes()).toHaveLength(1);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "e", code: "KeyE" }));
    expect(canvas.getPrefs().tool).toBe("eraser");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "p", code: "KeyP" }));
    expect(canvas.getPrefs().tool).toBe("pen");
  });
});

describe("其他", () => {
  it("画到一半页面被切到后台：已经画出来的留下", () => {
    tick(1000);
    pointer("pointerdown", "pen", 50, 100, 100);
    pointer("pointermove", "pen", 50, 150, 120);
    window.dispatchEvent(new Event("blur"));
    expect(strokes()).toHaveLength(1);
  });

  it("画布上的触摸不交给浏览器（不滚动页面、不触发随手写）", () => {
    const event = new Event("touchstart", { bubbles: true, cancelable: true });
    canvas.element.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("看全部：没有笔迹时回到原位和 100%", () => {
    tick(1000);
    pointer("pointerdown", "touch", 1, 100, 100);
    pointer("pointermove", "touch", 1, 130, 100);
    pointer("pointermove", "touch", 1, 180, 140);
    pointer("pointerup", "touch", 1, 180, 140);
    canvas.fitContent();
    expect(canvas.getView()).toEqual({ scrollX: 0, scrollY: 0, zoom: 1 });
  });
});

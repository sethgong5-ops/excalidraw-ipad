/**
 * 用真实的 Excalidraw 组件，在模拟的浏览器环境里验证外层的拦截。
 * 这里验证的是“事件有没有被拦下、撤销有没有真的发生”这类逻辑，
 * 验证不了 iPad 上的手感，也验证不了 Safari 自己的行为。
 */
import { CaptureUpdateAction, Excalidraw } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { connectExcalidraw, installTouchNav } from "./touchNav";

let api: ExcalidrawImperativeAPI;
let canvas: HTMLCanvasElement;
let clock = 1000;

const tick = (ms: number) => {
  clock += ms;
};

function pointer(
  type: string,
  pointerType: "touch" | "pen",
  pointerId: number,
  x: number,
  y: number,
) {
  const event = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId,
    pointerType,
    clientX: x,
    clientY: y,
    button: 0,
    buttons: type === "pointerup" ? 0 : 1,
    isPrimary: true,
    pressure: type === "pointerup" ? 0 : 0.5,
  });
  Object.defineProperty(event, "timeStamp", { value: clock });
  act(() => {
    canvas.dispatchEvent(event);
  });
}

const nextFrame = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

const liveElements = () => api.getSceneElements();

function addRectangle() {
  act(() => {
    api.updateScene({
      elements: [
        ...api.getSceneElementsIncludingDeleted(),
        {
          id: "rect-1",
          type: "rectangle",
          x: 10,
          y: 10,
          width: 100,
          height: 80,
          angle: 0,
          strokeColor: "#1e1e1e",
          backgroundColor: "transparent",
          fillStyle: "solid",
          strokeWidth: 2,
          strokeStyle: "solid",
          roughness: 1,
          opacity: 100,
          groupIds: [],
          frameId: null,
          index: null,
          roundness: null,
          seed: 1,
          version: 1,
          versionNonce: 1,
          isDeleted: false,
          boundElements: null,
          updated: 1,
          link: null,
          locked: false,
        } as never,
      ],
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
  });
}

function setPenMode(on: boolean) {
  act(() => {
    api.updateScene({ appState: { penMode: on, penDetected: on } });
  });
}

function tap(fingers: number) {
  tick(1000);
  for (let i = 0; i < fingers; i++) {
    pointer("pointerdown", "touch", 10 + i, 200 + i * 60, 200);
    tick(10);
  }
  tick(60);
  for (let i = 0; i < fingers; i++) {
    pointer("pointerup", "touch", 10 + i, 200 + i * 60, 200);
    tick(10);
  }
}

/** 用笔画一条斜线；palm 为 true 时，中途有手掌落下、滑动、抬起。 */
async function drawStroke({ palm }: { palm: boolean }) {
  setPenMode(true);
  act(() => api.setActiveTool({ type: "freedraw" }));
  await nextFrame();
  const before = api.getAppState();
  const penTo = async (from: number, to: number) => {
    for (let i = from; i <= to; i++) {
      tick(8);
      pointer("pointermove", "pen", 50, 100 + i * 5, 100 + i * 3);
      await nextFrame(); // Excalidraw 每一帧只记一个点
    }
  };
  tick(1000);
  pointer("pointerdown", "pen", 50, 100, 100);
  await penTo(1, 10);
  if (palm) {
    pointer("pointerdown", "touch", 7, 500, 600);
    pointer("pointermove", "touch", 7, 540, 640);
    pointer("pointermove", "touch", 7, 580, 680);
    await nextFrame();
  }
  await penTo(11, 30);
  if (palm) {
    pointer("pointerup", "touch", 7, 580, 680);
    await nextFrame();
  }
  await penTo(31, 40);
  pointer("pointerup", "pen", 50, 300, 220);
  await nextFrame();
  const strokes = liveElements().filter((el) => el.type === "freedraw");
  const after = api.getAppState();
  return {
    strokes: strokes.length,
    points: (strokes[0] as unknown as { points: unknown[] } | undefined)?.points.length ?? 0,
    scrolledX: after.scrollX - before.scrollX,
    scrolledY: after.scrollY - before.scrollY,
  };
}

/** 模拟 Safari 的 touch 事件。touchType：手指是 direct，笔是 stylus。 */
function touch(type: string, touchType: "direct" | "stylus", x: number, y: number) {
  const point = { identifier: touchType === "stylus" ? 90 : 91, clientX: x, clientY: y, touchType };
  const ended = type === "touchend";
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "touches", { value: ended ? [] : [point] });
  Object.defineProperty(event, "changedTouches", { value: [point] });
  act(() => {
    canvas.dispatchEvent(event);
  });
  return event;
}

/** 很快地连点两下。Excalidraw 会把它当成双击，用选择工具时双击会开始输入文字。 */
function doubleTouch(touchType: "direct" | "stylus") {
  const events = [
    touch("touchstart", touchType, 300, 300),
    touch("touchend", touchType, 300, 300),
    touch("touchstart", touchType, 300, 300),
    touch("touchend", touchType, 300, 300),
  ];
  return events;
}

const isEditingText = () => document.querySelector(".excalidraw-wysiwyg") !== null;

beforeAll(() => {
  installTouchNav();
});

beforeEach(async () => {
  let received: ExcalidrawImperativeAPI | null = null;
  const view = render(
    <div style={{ width: 1000, height: 800 }}>
      <Excalidraw
        onExcalidrawAPI={(next) => {
          received = next;
          connectExcalidraw(next);
        }}
      />
    </div>,
  );
  await waitFor(() => expect(received).not.toBeNull());
  api = received!;
  await waitFor(() => {
    const found = view.container.querySelector("canvas.interactive");
    expect(found).not.toBeNull();
    canvas = found as HTMLCanvasElement;
  });
  await nextFrame();
});

afterEach(() => {
  cleanup();
  tick(5000);
});

describe("笔模式下，画布上的手指", () => {
  it("一根手指拖动会平移画布", async () => {
    setPenMode(true);
    const before = api.getAppState();
    tick(1000);
    pointer("pointerdown", "touch", 1, 300, 300);
    pointer("pointermove", "touch", 1, 320, 300); // 确认是拖动
    pointer("pointermove", "touch", 1, 380, 350);
    await nextFrame();
    pointer("pointerup", "touch", 1, 380, 350);
    const after = api.getAppState();
    expect(after.scrollX - before.scrollX).toBeCloseTo(60 / before.zoom.value);
    expect(after.scrollY - before.scrollY).toBeCloseTo(50 / before.zoom.value);
    expect(after.zoom.value).toBe(before.zoom.value);
  });

  it("用画笔工具时，两指张开也能放大", async () => {
    setPenMode(true);
    act(() => api.setActiveTool({ type: "freedraw" }));
    const before = api.getAppState().zoom.value;
    tick(1000);
    pointer("pointerdown", "touch", 1, 300, 300);
    pointer("pointerdown", "touch", 2, 400, 300);
    pointer("pointermove", "touch", 1, 280, 300); // 确认是拖动，间距 120
    pointer("pointermove", "touch", 2, 520, 300); // 间距 240
    await nextFrame();
    pointer("pointerup", "touch", 1, 280, 300);
    pointer("pointerup", "touch", 2, 520, 300);
    expect(api.getAppState().zoom.value).toBeCloseTo(before * 2);
    // 手指没有画出任何东西
    expect(liveElements()).toHaveLength(0);
  });

  it("两指点一下撤销，三指点一下重做", async () => {
    setPenMode(true);
    addRectangle();
    await nextFrame();
    expect(liveElements()).toHaveLength(1);
    tap(2);
    await nextFrame();
    expect(api.getAppState().toast?.message).toBe("撤销");
    expect(liveElements()).toHaveLength(0);
    tap(3);
    await nextFrame();
    expect(liveElements()).toHaveLength(1);
  });

  it("落笔画线时，手掌碰到屏幕不会打断这一笔，画布也不动", async () => {
    // 同样的一笔，先不带手掌画一遍作参照。
    const reference = await drawStroke({ palm: false });
    act(() => api.resetScene());
    const withPalm = await drawStroke({ palm: true });
    expect(reference.points).toBeGreaterThan(30);
    expect(withPalm.strokes).toBe(1);
    expect(withPalm.points).toBe(reference.points);
    expect(withPalm.scrolledX).toBe(0);
    expect(withPalm.scrolledY).toBe(0);
  });

  it("手掌先碰到屏幕并带动了画布，笔紧跟着落下时，画布回到原位", async () => {
    setPenMode(true);
    act(() => api.setActiveTool({ type: "freedraw" }));
    const before = api.getAppState();
    tick(1000);
    pointer("pointerdown", "touch", 7, 500, 600);
    tick(50);
    pointer("pointermove", "touch", 7, 520, 600);
    pointer("pointermove", "touch", 7, 560, 630);
    await nextFrame();
    expect(api.getAppState().scrollX).not.toBe(before.scrollX);
    tick(100);
    pointer("pointerdown", "pen", 50, 100, 100);
    expect(api.getAppState().scrollX).toBe(before.scrollX);
    expect(api.getAppState().scrollY).toBe(before.scrollY);
    // 之后手掌再滑动，画布也不动
    pointer("pointermove", "touch", 7, 640, 700);
    await nextFrame();
    pointer("pointerup", "pen", 50, 100, 100);
    pointer("pointerup", "touch", 7, 640, 700);
    await nextFrame();
    expect(api.getAppState().scrollX).toBe(before.scrollX);
    expect(api.getAppState().scrollY).toBe(before.scrollY);
  });

  it("笔刚离开屏幕时碰到的手指，不触发撤销", async () => {
    setPenMode(true);
    addRectangle();
    tick(1000);
    pointer("pointerdown", "pen", 50, 600, 100);
    pointer("pointerup", "pen", 50, 600, 100);
    tick(100);
    for (let i = 0; i < 2; i++) {
      pointer("pointerdown", "touch", 10 + i, 200 + i * 60, 500);
    }
    tick(50);
    for (let i = 0; i < 2; i++) {
      pointer("pointerup", "touch", 10 + i, 200 + i * 60, 500);
    }
    await nextFrame();
    expect(liveElements().some((el) => el.id === "rect-1")).toBe(true);
  });
});

/** 一根手指点一下；gap 是离上一次动作隔了多久（毫秒）。 */
function fingerTap(x: number, y: number, gap: number) {
  tick(gap);
  pointer("pointerdown", "touch", 10, x, y);
  tick(60);
  pointer("pointerup", "touch", 10, x, y);
}

const activeTool = () => api.getAppState().activeTool.type;

describe("笔模式下，一根手指连点两下", () => {
  beforeEach(async () => {
    setPenMode(true);
    act(() => api.setActiveTool({ type: "freedraw" }));
    await nextFrame();
  });

  it("切到橡皮擦，再连点两下换回刚才的工具", async () => {
    fingerTap(300, 300, 1000);
    fingerTap(305, 298, 150);
    await nextFrame();
    expect(activeTool()).toBe("eraser");
    expect(api.getAppState().toast?.message).toBe("橡皮擦");

    fingerTap(300, 300, 1000);
    fingerTap(300, 300, 150);
    await nextFrame();
    expect(activeTool()).toBe("freedraw");
    // 手指没有画出、也没有擦掉任何东西
    expect(liveElements()).toHaveLength(0);
  });

  it("换回的是切过去之前用的那个工具，不一定是画笔", async () => {
    act(() => api.setActiveTool({ type: "rectangle" }));
    await nextFrame();
    fingerTap(300, 300, 1000);
    fingerTap(300, 300, 150);
    await nextFrame();
    expect(activeTool()).toBe("eraser");
    fingerTap(300, 300, 1000);
    fingerTap(300, 300, 150);
    await nextFrame();
    expect(activeTool()).toBe("rectangle");
  });

  it("切到橡皮擦后，笔不再画线", async () => {
    // 擦除本身是 Excalidraw 的事；这个模拟环境里画布没有尺寸，验证不了擦掉了什么，
    // 这里只确认笔拿到的已经是橡皮擦，而不是画笔。
    fingerTap(600, 500, 1000);
    fingerTap(600, 500, 150);
    await nextFrame();
    expect(activeTool()).toBe("eraser");
    tick(1000);
    pointer("pointerdown", "pen", 50, 60, 2);
    for (let y = 4; y <= 40; y += 4) {
      tick(8);
      pointer("pointermove", "pen", 50, 60, y);
      await nextFrame();
    }
    pointer("pointerup", "pen", 50, 60, 40);
    await nextFrame();
    expect(liveElements().filter((el) => el.type === "freedraw")).toHaveLength(0);
    expect(activeTool()).toBe("eraser");
  });

  it("只点一下，或者两下隔得太久，不切", async () => {
    fingerTap(300, 300, 1000);
    await nextFrame();
    expect(activeTool()).toBe("freedraw");
    fingerTap(300, 300, 800);
    await nextFrame();
    expect(activeTool()).toBe("freedraw");
  });

  it("两下离得太远，不切", async () => {
    fingerTap(300, 300, 1000);
    fingerTap(420, 300, 150);
    await nextFrame();
    expect(activeTool()).toBe("freedraw");
  });

  it("中间拖动过画布，不切", async () => {
    fingerTap(300, 300, 1000);
    tick(100);
    pointer("pointerdown", "touch", 10, 300, 300);
    pointer("pointermove", "touch", 10, 340, 330);
    pointer("pointerup", "touch", 10, 340, 330);
    fingerTap(340, 330, 100);
    await nextFrame();
    expect(activeTool()).toBe("freedraw");
  });

  it("两指点按（撤销）不会被算成连点的一下", async () => {
    fingerTap(300, 300, 1000);
    tick(100);
    pointer("pointerdown", "touch", 10, 300, 300);
    pointer("pointerdown", "touch", 11, 360, 300);
    tick(60);
    pointer("pointerup", "touch", 10, 300, 300);
    pointer("pointerup", "touch", 11, 360, 300);
    fingerTap(300, 300, 100);
    await nextFrame();
    expect(activeTool()).toBe("freedraw");
  });

  it("笔刚离开屏幕时碰到的两下，不切", async () => {
    tick(1000);
    pointer("pointerdown", "pen", 50, 700, 100);
    pointer("pointerup", "pen", 50, 700, 100);
    await nextFrame();
    const drawn = liveElements().length;
    fingerTap(300, 500, 50);
    fingerTap(300, 500, 100);
    await nextFrame();
    expect(activeTool()).toBe("freedraw");
    expect(liveElements()).toHaveLength(drawn);
  });
});

describe("没开笔模式时", () => {
  it("一根手指连点两下不切橡皮擦", async () => {
    setPenMode(false);
    act(() => api.setActiveTool({ type: "rectangle" }));
    await nextFrame();
    fingerTap(300, 300, 1000);
    fingerTap(300, 300, 150);
    await nextFrame();
    expect(activeTool()).not.toBe("eraser");
  });


  it("手指照旧交给 Excalidraw：用画笔工具能画出线", async () => {
    setPenMode(false);
    act(() => api.setActiveTool({ type: "freedraw" }));
    tick(1000);
    pointer("pointerdown", "touch", 1, 100, 100);
    for (let i = 1; i <= 20; i++) {
      tick(8);
      pointer("pointermove", "touch", 1, 100 + i * 5, 100 + i * 3);
    }
    pointer("pointerup", "touch", 1, 200, 160);
    await nextFrame();
    expect(liveElements().filter((el) => el.type === "freedraw")).toHaveLength(1);
  });
});

describe("画布上的 touch 事件", () => {
  it("笔模式下，手指的 touch 事件被拦下：连点两下不会冒出文字框", async () => {
    setPenMode(true);
    act(() => api.setActiveTool({ type: "selection" }));
    const events = doubleTouch("direct");
    await nextFrame();
    expect(isEditingText()).toBe(false);
    expect(events.every((event) => event.defaultPrevented)).toBe(true);
  });

  it("笔模式下，笔的 touch 事件照常放行", async () => {
    setPenMode(true);
    act(() => api.setActiveTool({ type: "selection" }));
    doubleTouch("stylus");
    await nextFrame();
    expect(isEditingText()).toBe(true);
  });

  it("没开笔模式时，手指的 touch 事件照常放行", async () => {
    setPenMode(false);
    act(() => api.setActiveTool({ type: "selection" }));
    doubleTouch("direct");
    await nextFrame();
    expect(isEditingText()).toBe(true);
  });
});

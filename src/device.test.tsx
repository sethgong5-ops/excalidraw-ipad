/**
 * iPad 上一打开就是笔模式：手指一滑就是平移，不用先换成抓手工具。
 */
import "fake-indexeddb/auto";

import { Excalidraw } from "@excalidraw/excalidraw";
import type {
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
} from "@excalidraw/excalidraw/types";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import App from "./App";
import { isIPad, withDeviceDefaults } from "./device";
import { loadScene } from "./storage";
import type { SavedScene } from "./storage";
import { connectExcalidraw, installTouchNav } from "./touchNav";

const saved = (appState: Record<string, unknown>): SavedScene => ({
  version: 1,
  savedAt: 1,
  elements: [],
  appState: appState as SavedScene["appState"],
  files: {},
});

describe("认不认得出 iPad", () => {
  it("iPadOS 的 Safari 把自己报成 Mac，靠有没有触摸屏来分", () => {
    expect(isIPad({ platform: "MacIntel", maxTouchPoints: 5 })).toBe(true);
    expect(isIPad({ platform: "MacIntel", maxTouchPoints: 0 })).toBe(false);
  });
  it("老的报法也认", () => {
    expect(isIPad({ platform: "iPad", maxTouchPoints: 5 })).toBe(true);
    expect(isIPad({ platform: "", userAgent: "Mozilla/5.0 (iPad; CPU OS 17_0)" })).toBe(true);
  });
  it("别的设备不算", () => {
    expect(isIPad({ platform: "Win32", maxTouchPoints: 10 })).toBe(false);
    expect(isIPad({ platform: "Linux armv81", maxTouchPoints: 5 })).toBe(false);
    expect(isIPad({ platform: "iPhone", maxTouchPoints: 5 })).toBe(false);
  });
});

describe("起始状态", () => {
  it("iPad 上第一次打开：直接进笔模式", () => {
    expect(withDeviceDefaults(null, { iPad: true })?.appState).toMatchObject({
      penMode: true,
      penDetected: true,
    });
  });
  it("iPad 上已经存过画、但从没进过笔模式：也直接进，别的状态不动", () => {
    const scene = withDeviceDefaults(
      saved({ penMode: false, penDetected: false, scrollX: 42, theme: "dark" }),
      { iPad: true },
    );
    expect(scene?.appState).toMatchObject({
      penMode: true,
      penDetected: true,
      scrollX: 42,
      theme: "dark",
    });
  });
  it("自己把笔模式关掉过：尊重这个选择，不再替你打开", () => {
    const off = saved({ penMode: false, penDetected: true });
    expect(withDeviceDefaults(off, { iPad: true })).toBe(off);
  });
  it("不是 iPad：什么都不改", () => {
    expect(withDeviceDefaults(null, { iPad: false })).toBeNull();
    const scene = saved({ penMode: false, penDetected: false });
    expect(withDeviceDefaults(scene, { iPad: false })).toBe(scene);
  });
});

// ---------------------------------------------------------------------------
// 和真实的 Excalidraw 一起
// ---------------------------------------------------------------------------

let api: ExcalidrawImperativeAPI;
let canvas: HTMLCanvasElement;
let clock = 1000;

const frame = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });

function pointer(type: string, pointerType: "touch" | "pen", id: number, x: number, y: number) {
  clock += 16;
  const event = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: id,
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

async function drag(pointerType: "touch" | "pen", from: [number, number], to: [number, number]) {
  clock += 2000;
  pointer("pointerdown", pointerType, 1, from[0], from[1]);
  for (let i = 1; i <= 8; i++) {
    pointer(
      "pointermove",
      pointerType,
      1,
      from[0] + ((to[0] - from[0]) * i) / 8,
      from[1] + ((to[1] - from[1]) * i) / 8,
    );
    await frame();
  }
  pointer("pointerup", pointerType, 1, to[0], to[1]);
  await frame();
}

async function open(initialData: ExcalidrawInitialDataState | null) {
  let received: ExcalidrawImperativeAPI | null = null;
  let ready = false;
  const view = render(
    <div style={{ width: 1000, height: 800 }}>
      <Excalidraw
        onExcalidrawAPI={(next) => {
          received = next ?? received;
          connectExcalidraw(next);
        }}
        onInitialize={() => {
          ready = true;
        }}
        initialData={initialData}
      />
    </div>,
  );
  await waitFor(() => expect(ready).toBe(true));
  api = received!;
  canvas = view.container.querySelector("canvas.interactive") as HTMLCanvasElement;
  await frame();
}

const scroll = () => {
  const { scrollX, scrollY } = api.getAppState();
  return { scrollX, scrollY };
};

beforeAll(() => {
  installTouchNav();
});

afterEach(() => {
  cleanup();
});

describe("手指拖动", () => {
  it("原因：没进笔模式时，用选择工具拖动不会平移画布", async () => {
    await open(null);
    act(() => api.setActiveTool({ type: "selection" }));
    const before = scroll();
    await drag("touch", [300, 300], [420, 380]);
    expect(scroll()).toEqual(before);
  });

  it("iPad 的起始状态下：一次笔都没碰过，用选择工具拖动就是平移", async () => {
    await open(withDeviceDefaults(null, { iPad: true }));
    act(() => api.setActiveTool({ type: "selection" }));
    const before = scroll();
    await drag("touch", [300, 300], [420, 380]);
    const after = scroll();
    expect(after.scrollX - before.scrollX).toBeGreaterThan(100);
    expect(after.scrollY - before.scrollY).toBeGreaterThan(60);
    // 没有拉出选框，也没有选中什么
    expect(api.getAppState().selectionElement).toBeNull();
    expect(Object.keys(api.getAppState().selectedElementIds)).toHaveLength(0);
  });

  it("换成画笔、矩形、抓手工具，手指拖动都还是平移，画不出东西", async () => {
    await open(withDeviceDefaults(null, { iPad: true }));
    for (const type of ["freedraw", "rectangle", "hand"] as const) {
      act(() => api.setActiveTool({ type }));
      const before = scroll();
      await drag("touch", [300, 300], [420, 380]);
      expect(scroll().scrollX - before.scrollX, type).toBeGreaterThan(100);
    }
    expect(api.getSceneElements()).toHaveLength(0);
  });

  it("笔照常画、照常选", async () => {
    await open(withDeviceDefaults(null, { iPad: true }));
    act(() => api.setActiveTool({ type: "freedraw" }));
    const before = scroll();
    await drag("pen", [200, 200], [320, 260]);
    expect(api.getSceneElements().filter((element) => element.type === "freedraw")).toHaveLength(1);
    expect(scroll()).toEqual(before);
  });

  it("抓手工具还在：选了它，笔也变成平移（Excalidraw 原本的行为，没有改）", async () => {
    await open(withDeviceDefaults(null, { iPad: true }));
    act(() => api.setActiveTool({ type: "hand" }));
    const before = scroll();
    await drag("pen", [200, 200], [320, 260]);
    expect(scroll().scrollX - before.scrollX).toBeGreaterThan(100);
    expect(api.getSceneElements()).toHaveLength(0);
  });

  it("自己把笔模式关掉之后，手指回到原版的行为：用画笔工具能画", async () => {
    await open(saved({ penMode: false, penDetected: true }));
    act(() => api.setActiveTool({ type: "freedraw" }));
    await drag("touch", [200, 200], [320, 260]);
    expect(api.getSceneElements().filter((element) => element.type === "freedraw")).toHaveLength(1);
  });
});

let restoreNavigator: (() => void) | null = null;

describe("整个页面", () => {
  afterEach(() => {
    restoreNavigator?.();
    restoreNavigator = null;
  });


  it("在 iPad 上打开就是笔模式，并且存下来", async () => {
    // 让测试环境把自己报成 iPad
    const original = {
      platform: Object.getOwnPropertyDescriptor(navigator, "platform"),
      maxTouchPoints: Object.getOwnPropertyDescriptor(navigator, "maxTouchPoints"),
    };
    Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
    Object.defineProperty(navigator, "maxTouchPoints", { value: 5, configurable: true });
    restoreNavigator = () => {
      for (const key of ["platform", "maxTouchPoints"] as const) {
        const descriptor = original[key];
        if (descriptor) {
          Object.defineProperty(navigator, key, descriptor);
        } else {
          delete (navigator as unknown as Record<string, unknown>)[key];
        }
      }
    };
    render(<App />);
    await waitFor(
      async () => {
        const scene = await loadScene();
        expect(scene?.appState.penMode).toBe(true);
        expect(scene?.appState.penDetected).toBe(true);
      },
      { timeout: 4000 },
    );
  });
});

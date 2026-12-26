import "fake-indexeddb/auto";

import { CaptureUpdateAction, Excalidraw } from "@excalidraw/excalidraw";
import type { AppState, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import App from "./App";
import { createAutosave, loadScene, saveScene, snapshot } from "./storage";

const rectangle = (id: string, isDeleted = false) =>
  ({
    id,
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
    isDeleted,
    boundElements: null,
    updated: 1,
    link: null,
    locked: false,
  }) as never;

const wait = (ms: number) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

const clearSaved = () =>
  new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase("excalidraw-ipad");
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });

afterEach(async () => {
  cleanup();
  await clearSaved();
});

describe("snapshot：挑出要存的部分", () => {
  const appState = {
    scrollX: 12,
    scrollY: -30,
    zoom: { value: 1.5 },
    theme: "dark",
    viewBackgroundColor: "#fff",
    penMode: true,
    penDetected: true,
    currentItemStrokeColor: "#e03131",
    currentItemStrokeVariability: "variable",
    openMenu: "canvas",
    selectedElementIds: { a: true },
    cursorButton: "down",
  } as unknown as AppState;

  it("不存已删除的图形", () => {
    const scene = snapshot([rectangle("a"), rectangle("b", true)], appState, {});
    expect(scene.elements.map((element) => element.id)).toEqual(["a"]);
  });

  it("记住位置、缩放、主题、笔模式和当前的画笔设置，不记菜单、选中这类临时状态", () => {
    const scene = snapshot([], appState, {});
    expect(scene.appState).toEqual({
      scrollX: 12,
      scrollY: -30,
      zoom: { value: 1.5 },
      theme: "dark",
      viewBackgroundColor: "#fff",
      penMode: true,
      penDetected: true,
      currentItemStrokeColor: "#e03131",
      currentItemStrokeVariability: "variable",
    });
  });

  it("图片只留画布上还在用的", () => {
    const image = { ...(rectangle("img") as object), type: "image", fileId: "used" } as never;
    const files = {
      used: { id: "used", dataURL: "data:image/png;base64,AA", mimeType: "image/png", created: 1 },
      unused: { id: "unused", dataURL: "data:image/png;base64,BB", mimeType: "image/png", created: 1 },
    } as never;
    expect(Object.keys(snapshot([image], appState, files).files)).toEqual(["used"]);
  });
});

describe("存和读", () => {
  it("没存过时读到 null", async () => {
    expect(await loadScene()).toBeNull();
  });

  it("存进去的能原样读回来", async () => {
    const scene = snapshot([rectangle("a")], { scrollX: 5 } as AppState, {});
    await saveScene(scene);
    expect(await loadScene()).toEqual(scene);
  });

  it("自动保存：停下一小会儿后写入，写的是最新的状态", async () => {
    const autosave = createAutosave();
    autosave.onChange([rectangle("a")], { scrollX: 1 } as AppState, {});
    autosave.onChange([rectangle("a"), rectangle("b")], { scrollX: 2 } as AppState, {});
    expect(await loadScene()).toBeNull(); // 还没到时间
    await new Promise((resolve) => setTimeout(resolve, 600));
    const saved = await loadScene();
    expect(saved?.elements).toHaveLength(2);
    expect(saved?.appState.scrollX).toBe(2);
    await autosave.dispose();
  });

  it("页面切到后台时立刻写入", async () => {
    const autosave = createAutosave();
    autosave.onChange([rectangle("a")], { scrollX: 1 } as AppState, {});
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
    await autosave.flush();
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    expect((await loadScene())?.elements).toHaveLength(1);
    await autosave.dispose();
  });
});

describe("和真实的 Excalidraw 一起", () => {
  it("页面能打开", async () => {
    const view = render(<App />);
    await waitFor(() => {
      expect(view.container.querySelector("canvas.interactive")).not.toBeNull();
    });
  });

  it("画了东西、关掉、再打开，画和笔模式都还在", async () => {
    // 和 App 里一样的接法，只是多留一个拿接口的口子，好在测试里改画布、看结果。
    let api: ExcalidrawImperativeAPI | null = null;
    const Page = () => {
      const autosave = createAutosave();
      return (
        <div style={{ width: 1000, height: 800 }}>
          <Excalidraw
            onExcalidrawAPI={(next) => {
              api = next ?? api;
            }}
            initialData={loadScene}
            onChange={autosave.onChange}
          />
        </div>
      );
    };

    const first = render(<Page />);
    await waitFor(() => expect(api).not.toBeNull());
    await wait(50);
    act(() => {
      api!.updateScene({
        elements: [rectangle("kept")],
        appState: { penMode: true, penDetected: true, scrollX: 123 },
        captureUpdate: CaptureUpdateAction.IMMEDIATELY,
      });
    });
    await wait(700);
    first.unmount();
    api = null;

    render(<Page />);
    await waitFor(() => expect(api).not.toBeNull());
    await waitFor(() => {
      expect(api!.getSceneElements().map((element) => element.id)).toEqual(["kept"]);
    });
    expect(api!.getAppState().penMode).toBe(true);
    expect(api!.getAppState().scrollX).toBe(123);
  });
});

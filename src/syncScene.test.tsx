/**
 * 两个真实的 Excalidraw，对着真的同步服务同步。
 * 验证的是“接上 Excalidraw 之后”这一段：用它自己的合并函数并进画布、
 * 删除能传出去、关掉再打开之后还能接着同步。
 */
import "fake-indexeddb/auto";

import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { CaptureUpdateAction, Excalidraw } from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

// @ts-expect-error 服务端是纯 JS
import { createSyncServer } from "../server/server.mjs";
import { snapshot } from "./storage";
import type { SavedScene } from "./storage";
import { SyncEngine } from "./sync";
import { excalidrawScene } from "./syncScene";

const TOKEN = "test-token-0123456789abcdef-0123456789";

let dataDir: string;
let server: ReturnType<typeof createSyncServer>;
let baseUrl: string;
let online = true;

const flakyFetch: typeof fetch = (...args) =>
  online ? fetch(...args) : Promise.reject(new TypeError("network down"));

const wait = (ms = 30) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

const rectangle = (id: string, extra: Record<string, unknown> = {}) =>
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
    versionNonce: Math.floor(Math.random() * 1e9),
    isDeleted: false,
    boundElements: null,
    updated: 1,
    link: null,
    locked: false,
    ...extra,
  }) as never;

/** 打开一台“设备”：一个真实的 Excalidraw 加一个同步引擎。saved 是上次存下来的画。 */
async function openDevice(saved: SavedScene | null = null) {
  let api: ExcalidrawImperativeAPI | null = null;
  let ready = false;
  const view = render(
    <div style={{ width: 1000, height: 800 }}>
      <Excalidraw
        onExcalidrawAPI={(next) => {
          api = next ?? api;
        }}
        onInitialize={() => {
          ready = true;
        }}
        initialData={saved}
      />
    </div>,
  );
  await waitFor(() => expect(ready).toBe(true));
  const engine = new SyncEngine({
    baseUrl,
    getToken: () => TOKEN,
    scene: excalidrawScene(() => api),
    meta: saved?.sync,
    fetch: flakyFetch,
  });
  const get = () => api!;
  return {
    api: get,
    engine,
    sync: async () => {
      await act(async () => {
        await engine.syncNow();
      });
      await wait();
    },
    liveIds: () => get().getSceneElements().map((element) => element.id).sort(),
    add(...elements: never[]) {
      act(() => {
        get().updateScene({
          elements: [...get().getSceneElementsIncludingDeleted(), ...elements],
          captureUpdate: CaptureUpdateAction.IMMEDIATELY,
        });
      });
    },
    change(id: string, patch: Record<string, unknown>) {
      act(() => {
        get().updateScene({
          elements: get()
            .getSceneElementsIncludingDeleted()
            .map((element) =>
              element.id === id
                ? ({
                    ...element,
                    ...patch,
                    version: element.version + 1,
                    versionNonce: Math.floor(Math.random() * 1e9),
                  } as never)
                : element,
            ),
          captureUpdate: CaptureUpdateAction.IMMEDIATELY,
        });
      });
    },
    /** 存到本机时会存下的内容。 */
    save: () =>
      structuredClone(
        snapshot(
          get().getSceneElementsIncludingDeleted(),
          get().getAppState(),
          get().getFiles(),
          engine,
        ),
      ),
    close: () => view.unmount(),
  };
}

beforeEach(async () => {
  online = true;
  dataDir = mkdtempSync(join(tmpdir(), "sync-data-"));
  server = createSyncServer({ token: TOKEN, dataDir, saveDelayMs: 0 });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  cleanup();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
  rmSync(dataDir, { recursive: true, force: true });
});

describe("两个真实的 Excalidraw 之间同步", () => {
  it("一边加的图形，另一边同步后出现在画布上", async () => {
    const ipad = await openDevice();
    const laptop = await openDevice();
    ipad.add(rectangle("a"));
    await ipad.sync();
    await laptop.sync();
    expect(laptop.liveIds()).toEqual(["a"]);
  });

  it("各加各的再同步，两边都是全的；同一个图形两边都改，结果一致", async () => {
    const ipad = await openDevice();
    const laptop = await openDevice();
    ipad.add(rectangle("shared", { x: 0 }));
    await ipad.sync();
    await laptop.sync();

    ipad.add(rectangle("from-ipad"));
    laptop.add(rectangle("from-laptop"));
    ipad.change("shared", { x: 1 });
    laptop.change("shared", { x: 2 });
    laptop.change("shared", { x: 3 }); // 改了两次，版本号更高

    await ipad.sync();
    await laptop.sync();
    await ipad.sync();
    const all = ["from-ipad", "from-laptop", "shared"];
    expect(ipad.liveIds()).toEqual(all);
    expect(laptop.liveIds()).toEqual(all);
    const xOn = (device: typeof ipad) =>
      device.api().getSceneElements().find((element) => element.id === "shared")!.x;
    expect(xOn(ipad)).toBe(3);
    expect(xOn(laptop)).toBe(3);
  });

  it("一边删掉的，另一边同步后也没了", async () => {
    const ipad = await openDevice();
    const laptop = await openDevice();
    ipad.add(rectangle("a"), rectangle("b"));
    await ipad.sync();
    await laptop.sync();
    laptop.change("a", { isDeleted: true });
    await laptop.sync();
    await ipad.sync();
    expect(ipad.liveIds()).toEqual(["b"]);
  });

  it("图片跟着图形一起过去", async () => {
    const ipad = await openDevice();
    const laptop = await openDevice();
    const dataURL =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    act(() => {
      ipad.api().addFiles([
        { id: "pic1", mimeType: "image/png", dataURL, created: 1 } as never,
      ]);
    });
    ipad.add(
      rectangle("photo", {
        type: "image",
        fileId: "pic1",
        status: "saved",
        scale: [1, 1],
        crop: null,
      }),
    );
    await ipad.sync();
    await laptop.sync();
    expect(laptop.liveIds()).toEqual(["photo"]);
    expect(laptop.api().getFiles().pic1?.dataURL).toBe(dataURL);
  });

  it("断网时删了东西、又关掉重开，联网后这次删除照样传到另一边", async () => {
    let ipad = await openDevice();
    const laptop = await openDevice();
    ipad.add(rectangle("keep"), rectangle("gone"));
    await ipad.sync();
    await laptop.sync();

    online = false;
    ipad.change("gone", { isDeleted: true });
    ipad.add(rectangle("drawn-offline"));
    await ipad.sync();
    expect(ipad.engine.getStatus()).toBe("offline");

    // 关掉再打开：只剩存在本机的那份
    const saved = ipad.save();
    ipad.close();
    ipad = await openDevice(saved);
    expect(ipad.liveIds()).toEqual(["drawn-offline", "keep"]);

    laptop.add(rectangle("laptop-meanwhile"));
    online = true;
    await laptop.sync();
    await ipad.sync();
    await laptop.sync();
    const all = ["drawn-offline", "keep", "laptop-meanwhile"];
    expect(ipad.liveIds()).toEqual(all);
    expect(laptop.liveIds()).toEqual(all);
  });

  it("已经同步过的删除不再占本机的地方，重开后也不会被服务器发回来", async () => {
    let ipad = await openDevice();
    ipad.add(rectangle("a"), rectangle("b"));
    await ipad.sync();
    ipad.change("a", { isDeleted: true });
    await ipad.sync();

    const saved = ipad.save();
    expect(saved.elements.map((element) => element.id)).toEqual(["b"]);
    ipad.close();
    ipad = await openDevice(saved);
    await ipad.sync();
    expect(ipad.liveIds()).toEqual(["b"]);
  });
});

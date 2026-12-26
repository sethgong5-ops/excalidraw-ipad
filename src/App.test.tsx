// @vitest-environment jsdom
// @vitest-environment-options { "url": "http://localhost:38787/" }
/**
 * 整个页面对着真的同步服务走一遍：
 * 认出服务 → 填口令 → 本机已有的画传上去 → 别的设备的改动出现在画布上 → 同步进度随画存下来。
 *
 * 页面是从自己所在的地址找同步接口的，所以这里让测试环境的页面地址和服务用同一个端口。
 */
import "fake-indexeddb/auto";

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterAll, beforeAll, expect, it } from "vitest";

// @ts-expect-error 服务端是纯 JS
import { createSyncServer } from "../server/server.mjs";
import App from "./App";
import { loadScene, saveScene } from "./storage";
import { SyncEngine } from "./sync";
import type { SceneAdapter, SyncElement, SyncFile } from "./sync";

const TOKEN = "test-token-0123456789abcdef-0123456789";
const PORT = 38787;

let dataDir: string;
let server: ReturnType<typeof createSyncServer>;

const wait = (ms: number) =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });

const rectangle = (id: string) =>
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
    versionNonce: 12345,
    isDeleted: false,
    boundElements: null,
    updated: 1,
    link: null,
    locked: false,
  }) as never;

/** 另一台设备：直接往服务上放一个图形。 */
async function otherDeviceAdds(id: string) {
  const elements: SyncElement[] = [rectangle(id) as unknown as SyncElement];
  const scene: SceneAdapter = {
    getElements: () => elements,
    applyRemote: (remote) => void elements.push(...remote),
    getFiles: () => ({}) as Record<string, SyncFile>,
    addFiles: () => undefined,
  };
  await new SyncEngine({
    baseUrl: `http://localhost:${PORT}`,
    getToken: () => TOKEN,
    scene,
  }).syncNow();
  return elements;
}

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "sync-data-"));
  server = createSyncServer({ token: TOKEN, dataDir, saveDelayMs: 0 });
  await new Promise<void>((resolve) => server.listen(PORT, resolve));
});

afterAll(async () => {
  cleanup();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
  rmSync(dataDir, { recursive: true, force: true });
});

it("填上口令后，本机的画传上去，别的设备的画传下来，进度随画存下来", async () => {
  // 这台设备在开同步之前已经存了一张画
  await saveScene({
    version: 1,
    savedAt: 1,
    elements: [rectangle("already-here")],
    appState: {},
    files: {},
  });
  await otherDeviceAdds("from-other-device");

  render(<App />);

  // 认出同步服务后，右上角出现入口，初始是“未开”
  const badge = await screen.findByTestId("sync-badge", undefined, { timeout: 5000 });
  expect(badge.textContent).toContain("同步未开");

  // 填口令
  fireEvent.click(badge);
  fireEvent.change(screen.getByLabelText("访问口令"), { target: { value: TOKEN } });
  fireEvent.click(screen.getByText("保存"));
  await waitFor(() => expect(screen.getByTestId("sync-badge").textContent).toContain("已同步"), {
    timeout: 5000,
  });

  // 口令没有写进页面，只在这台设备的存储里
  expect(document.documentElement.outerHTML).not.toContain(TOKEN);
  expect(window.localStorage.getItem("excalidraw-ipad.syncToken")).toBe(TOKEN);

  // 本机原有的画到了服务器上：另一台设备能拿到
  const seenByOther = await otherDeviceAdds("second-from-other");
  expect(seenByOther.map((element) => element.id)).toContain("already-here");

  // 另一台设备新加的，回到前台（或恢复联网）时取下来；连同进度一起存到本机
  act(() => {
    window.dispatchEvent(new Event("online"));
  });
  await waitFor(
    async () => {
      const saved = await loadScene();
      expect(saved?.elements.map((element) => element.id).sort()).toEqual([
        "already-here",
        "from-other-device",
        "second-from-other",
      ]);
      expect(saved?.sync?.serverRev).toBeGreaterThan(0);
      expect(Object.keys(saved?.sync?.acked ?? {}).sort()).toEqual([
        "already-here",
        "from-other-device",
        "second-from-other",
      ]);
    },
    { timeout: 5000 },
  );
  await wait(50);
});

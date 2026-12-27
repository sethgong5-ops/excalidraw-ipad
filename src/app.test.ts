// @vitest-environment jsdom
// @vitest-environment-options { "url": "http://localhost:38788/" }
/**
 * 整个页面走一遍：画、存到本机、关掉重开；再对着真的同步服务，和“另一台设备”互相同步。
 *
 * 页面是从自己所在的地址找同步接口的，所以这里让测试环境的页面地址和服务用同一个端口。
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

// @ts-expect-error 服务端是纯 JS
import { createSyncServer } from "../server/server.mjs";
import { startApp } from "./app";
import type { App } from "./app";
import { CONFIG } from "./config";
import { Board, forWire } from "./model";
import { SyncEngine } from "./sync";

const TOKEN = "test-token-0123456789abcdef-0123456789";
const PORT = 38788;

let root: HTMLElement;
let app: App | null = null;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check: () => boolean, what: string, timeout = 3000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeout) {
      throw new Error(`等不到：${what}`);
    }
    await wait(20);
  }
}

function pen(type: string, x: number, y: number) {
  app!.canvas.element.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 50,
      pointerType: "pen",
      clientX: x,
      clientY: y,
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
      pressure: type === "pointerup" ? 0 : 0.5,
    }),
  );
}

function drawLine(y: number) {
  pen("pointerdown", 10, y);
  pen("pointermove", 60, y);
  pen("pointermove", 120, y);
  pen("pointerup", 120, y);
}

const byLabel = (label: string) =>
  root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const badge = () => root.querySelector<HTMLElement>('[data-testid="sync-badge"]');

async function open(): Promise<App> {
  app = await startApp(root);
  await app.ready;
  return app;
}

async function reopen(): Promise<App> {
  await app!.flush();
  app!.destroy();
  return open();
}

/** 另一台设备：只有画的数据和同步，没有界面。 */
function otherDevice() {
  const board = new Board();
  const engine = new SyncEngine({
    baseUrl: `http://localhost:${PORT}`,
    getToken: () => TOKEN,
    scene: {
      getElements: () => board.all().map(forWire),
      applyRemote: (remote) => void board.applyRemote(remote),
      getFiles: () => ({}),
      addFiles: () => {},
    },
  });
  return { board, sync: () => engine.syncNow() };
}

beforeEach(() => {
  root = document.createElement("div");
  document.body.append(root);
});

afterEach(async () => {
  app?.destroy();
  app = null;
  root.remove();
  localStorage.clear();
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase("board");
    request.onsuccess = request.onerror = request.onblocked = () => resolve();
  });
});

describe("只有页面、没有同步服务时", () => {
  it("不显示同步按钮，照常能画", async () => {
    await open();
    expect(badge()).toBeNull();
    drawLine(100);
    expect(app!.board.visible()).toHaveLength(1);
  });

  it("画、颜色、画布位置都存在本机，关掉再打开还在", async () => {
    await open();
    byLabel(`颜色 ${CONFIG.colors[1]}`).click();
    drawLine(100);
    drawLine(200);
    app!.canvas.element.dispatchEvent(
      new WheelEvent("wheel", { deltaX: 40, deltaY: 70, bubbles: true, cancelable: true }),
    );
    const before = app!.board.visible().map((stroke) => stroke.points);

    await reopen();
    expect(app!.board.visible().map((stroke) => stroke.points)).toEqual(before);
    expect(app!.board.visible()[0].color).toBe(CONFIG.colors[1]);
    expect(app!.canvas.getPrefs().color).toBe(CONFIG.colors[1]);
    expect(app!.canvas.getView()).toMatchObject({ scrollX: -40, scrollY: -70 });
  });

  it("擦掉的笔迹，重开之后不会回来", async () => {
    await open();
    drawLine(100);
    drawLine(200);
    app!.board.erase([app!.board.visible()[0].id]);
    await reopen();
    expect(app!.board.visible()).toHaveLength(1);
    expect(app!.board.all()).toHaveLength(1); // 没开同步，删掉的不用留记录
  });

  it("工具栏：换工具、撤销、重做", async () => {
    await open();
    expect(byLabel("笔").classList.contains("on")).toBe(true);
    expect(byLabel("撤销").disabled).toBe(true);

    byLabel("橡皮擦").click();
    expect(app!.canvas.getPrefs().tool).toBe("eraser");
    expect(byLabel("橡皮擦").classList.contains("on")).toBe(true);

    byLabel("粗").click(); // 选粗细会顺手换回笔
    expect(app!.canvas.getPrefs()).toMatchObject({ tool: "pen", size: CONFIG.sizes[2] });

    drawLine(100);
    expect(byLabel("撤销").disabled).toBe(false);
    byLabel("撤销").click();
    expect(app!.board.visible()).toHaveLength(0);
    expect(byLabel("重做").disabled).toBe(false);
    byLabel("重做").click();
    expect(app!.board.visible()).toHaveLength(1);
  });
});

describe("有同步服务时", () => {
  let dataDir: string;
  let server: ReturnType<typeof createSyncServer>;

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "board-app-"));
    server = createSyncServer({ token: TOKEN, dataDir, saveDelayMs: 0 });
    await new Promise<void>((resolve) => server.listen(PORT, "127.0.0.1", resolve));
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function enterToken(token: string) {
    badge()!.click();
    const input = root.querySelector<HTMLInputElement>('input[aria-label="访问口令"]')!;
    input.value = token;
    root.querySelector("form")!.dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true }),
    );
  }

  it("没填口令时显示“同步未开”，口令填错显示“口令不对”", async () => {
    await open();
    expect(badge()!.textContent).toBe("同步未开");
    await enterToken("wrong-token-wrong-token-wrong-token");
    await until(() => badge()!.textContent === "口令不对", "提示口令不对");
  });

  it("填对口令后，本机的画传上去，别的设备画的、擦的都能过来", async () => {
    await open();
    drawLine(100);
    await enterToken(TOKEN);
    await until(() => badge()!.textContent === "已同步", "显示已同步");

    // 另一台设备拿到了这一笔
    const other = otherDevice();
    await other.sync();
    expect(other.board.visible()).toHaveLength(1);
    expect(other.board.visible()[0].points).toEqual(app!.board.visible()[0].points);

    // 另一台设备画一笔，这边出现
    other.board.add({ color: "#e03131", size: 5, pressure: true, points: [0, 0, 0.5, 9, 9, 0.5] });
    await other.sync();
    await app!.getSync()!.syncNow();
    expect(app!.board.visible()).toHaveLength(2);

    // 这边擦掉自己那一笔，另一台设备上也没了
    app!.board.erase([app!.board.visible().find((s) => s.color !== "#e03131")!.id]);
    await app!.getSync()!.syncNow();
    await other.sync();
    expect(other.board.visible()).toHaveLength(1);
    expect(other.board.visible()[0].color).toBe("#e03131");

    // 这边撤销（把擦掉的找回来），另一台设备上又有了，点也都在
    app!.canvas.undo();
    await app!.getSync()!.syncNow();
    await other.sync();
    expect(other.board.visible()).toHaveLength(2);
    expect(other.board.visible().every((s) => s.points.length > 0)).toBe(true);
  });

  it("规整的形状也同步过去，重开之后还在", async () => {
    await open();
    await enterToken(TOKEN);
    await until(() => badge()!.textContent === "已同步", "显示已同步");
    const circle = app!.board.add({
      color: "#1971c2",
      size: 5,
      pressure: false,
      points: [10, 10, 0.5, 90, 90, 0.5],
      shape: "ellipse",
    });
    await app!.getSync()!.syncNow();

    const other = otherDevice();
    await other.sync();
    expect(other.board.get(circle.id)).toMatchObject({
      shape: "ellipse",
      points: [10, 10, 0.5, 90, 90, 0.5],
    });

    await reopen();
    expect(app!.board.get(circle.id)?.shape).toBe("ellipse");
  });

  it("口令和同步进度记在本机：重开不用再填，也不会把画重复取一遍", async () => {
    await open();
    drawLine(100);
    await enterToken(TOKEN);
    await until(() => badge()!.textContent === "已同步", "显示已同步");
    const count = app!.board.visible().length;

    await reopen();
    await until(() => badge()!.textContent === "已同步", "重开后显示已同步");
    expect(app!.board.visible()).toHaveLength(count);
    expect(app!.getSync()!.getMeta().serverRev).toBeGreaterThan(0);
  });

  it("断网时照常画，联网后两边的画合到一起", async () => {
    await open();
    await enterToken(TOKEN);
    await until(() => badge()!.textContent === "已同步", "显示已同步");
    const before = app!.board.visible().length;

    // 另一台设备离线画了一笔（还没同步）
    const other = otherDevice();
    await other.sync();
    other.board.add({ color: "#2f9e44", size: 5, pressure: true, points: [5, 5, 0.5, 50, 5, 0.5] });
    // 这边也画了一笔
    drawLine(400);

    await other.sync();
    await app!.getSync()!.syncNow();
    await other.sync();
    expect(app!.board.visible()).toHaveLength(before + 2);
    expect(other.board.visible().map((s) => s.id).sort()).toEqual(
      app!.board.visible().map((s) => s.id).sort(),
    );
  });

  it("关掉同步后回到只存本机", async () => {
    await open();
    await enterToken(TOKEN);
    await until(() => badge()!.textContent === "已同步", "显示已同步");
    badge()!.click();
    root.querySelector<HTMLButtonElement>('[data-act="off"]')!.click();
    expect(badge()!.textContent).toBe("同步未开");
    expect(localStorage.getItem("board.syncToken")).toBeNull();
  });
});

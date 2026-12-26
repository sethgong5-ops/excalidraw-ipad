// @vitest-environment node
/**
 * 真的把同步服务跑起来，用两个“设备”对着它同步。
 * 这里的设备用一个最简单的假画布（规则和 Excalidraw 的合并一致），
 * 为的是把同步本身测清楚；和真实 Excalidraw 一起的测试在 src/syncScene.test.tsx。
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { SyncEngine, hasSyncService } from "../src/sync";
import type { SceneAdapter, SyncElement, SyncFile, SyncMeta, SyncStatus } from "../src/sync";
// @ts-expect-error 服务端是纯 JS
import { createSyncServer } from "./server.mjs";

const TOKEN = "test-token-0123456789abcdef-0123456789";

/** 假画布：只做同步需要的那几件事。 */
class FakeScene implements SceneAdapter {
  elements = new Map<string, SyncElement & Record<string, unknown>>();
  files: Record<string, SyncFile> = {};

  getElements() {
    return [...this.elements.values()];
  }
  applyRemote(remote: SyncElement[]) {
    for (const incoming of remote) {
      const local = this.elements.get(incoming.id);
      const localWins =
        local &&
        (local.version > incoming.version ||
          (local.version === incoming.version && local.versionNonce <= incoming.versionNonce));
      if (!localWins) {
        this.elements.set(incoming.id, { ...incoming });
      }
    }
  }
  getFiles() {
    return this.files;
  }
  addFiles(files: SyncFile[]) {
    for (const file of files) {
      this.files[file.id] = file;
    }
  }

  // 下面是“用户在这台设备上的操作”
  draw(id: string, extra: Record<string, unknown> = {}) {
    this.elements.set(id, {
      id,
      type: "rectangle",
      version: 1,
      versionNonce: Math.floor(Math.random() * 1e9),
      isDeleted: false,
      ...extra,
    });
  }
  edit(id: string, extra: Record<string, unknown>, versionNonce = Math.floor(Math.random() * 1e9)) {
    const element = this.elements.get(id)!;
    // 和 Excalidraw 一样原地修改，版本号加一
    Object.assign(element, extra, { version: element.version + 1, versionNonce });
  }
  remove(id: string) {
    this.edit(id, { isDeleted: true });
  }
  liveIds() {
    return this.getElements()
      .filter((element) => !element.isDeleted)
      .map((element) => element.id)
      .sort();
  }
}

let dataDir: string;
let staticDir: string;
let server: ReturnType<typeof createSyncServer>;
let baseUrl: string;
let online = true;

/** 可以“断网”的 fetch。 */
const flakyFetch: typeof fetch = (...args) =>
  online ? fetch(...args) : Promise.reject(new TypeError("network down"));

async function startServer() {
  server = createSyncServer({ token: TOKEN, dataDir, staticDir, saveDelayMs: 0 });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const stopServer = () =>
  new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });

function device(options: { token?: string | null; meta?: SyncMeta | null } = {}) {
  const scene = new FakeScene();
  const statuses: SyncStatus[] = [];
  let token = options.token === undefined ? TOKEN : options.token;
  const make = (meta?: SyncMeta | null) =>
    new SyncEngine({
      baseUrl,
      getToken: () => token,
      scene,
      meta,
      fetch: flakyFetch,
      onStatus: (status) => statuses.push(status),
    });
  let engine = make(options.meta);
  return {
    scene,
    statuses,
    get engine() {
      return engine;
    },
    sync: () => engine.syncNow(),
    setToken(next: string | null) {
      token = next;
    },
    /** 模拟关掉再打开：同步进度是随画存下来的那份。 */
    restart() {
      engine = make(structuredClone(engine.getMeta()));
    },
    repoint() {
      engine = make(structuredClone(engine.getMeta()));
    },
  };
}

beforeEach(async () => {
  online = true;
  dataDir = mkdtempSync(join(tmpdir(), "sync-data-"));
  staticDir = mkdtempSync(join(tmpdir(), "sync-static-"));
  writeFileSync(join(staticDir, "index.html"), "<!doctype html><title>page</title>");
  mkdirSync(join(staticDir, "assets"));
  writeFileSync(join(staticDir, "assets", "app-abc123.js"), "console.log(1)");
  await startServer();
});

afterEach(async () => {
  await stopServer();
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(staticDir, { recursive: true, force: true });
});

describe("两台设备", () => {
  it("一台画的，另一台同步后就有", async () => {
    const ipad = device();
    const laptop = device();
    ipad.scene.draw("a");
    await ipad.sync();
    await laptop.sync();
    expect(laptop.scene.liveIds()).toEqual(["a"]);
    expect(ipad.engine.getStatus()).toBe("synced");
  });

  it("各画各的，同步后两边都是两样都有", async () => {
    const ipad = device();
    const laptop = device();
    ipad.scene.draw("from-ipad");
    laptop.scene.draw("from-laptop");
    await ipad.sync();
    await laptop.sync();
    await ipad.sync();
    expect(ipad.scene.liveIds()).toEqual(["from-ipad", "from-laptop"]);
    expect(laptop.scene.liveIds()).toEqual(["from-ipad", "from-laptop"]);
  });

  it("两边改了同一个图形：改得多的（版本号高的）留下，两边结果一致", async () => {
    const ipad = device();
    const laptop = device();
    ipad.scene.draw("a", { x: 0 });
    await ipad.sync();
    await laptop.sync();

    ipad.scene.edit("a", { x: 1 });
    laptop.scene.edit("a", { x: 2 });
    laptop.scene.edit("a", { x: 3 });
    await ipad.sync();
    await laptop.sync();
    await ipad.sync();
    expect(ipad.scene.elements.get("a")!.x).toBe(3);
    expect(laptop.scene.elements.get("a")!.x).toBe(3);
  });

  it("两边各改了一次同一个图形：有固定的规则定谁留下，两边结果一致", async () => {
    const ipad = device();
    const laptop = device();
    ipad.scene.draw("a", { x: 0 });
    await ipad.sync();
    await laptop.sync();

    ipad.scene.edit("a", { x: 1 }, 500);
    laptop.scene.edit("a", { x: 2 }, 100); // versionNonce 小的留下
    await ipad.sync();
    await laptop.sync();
    await ipad.sync();
    expect(ipad.scene.elements.get("a")!.x).toBe(2);
    expect(laptop.scene.elements.get("a")!.x).toBe(2);
  });

  it("一台删掉的，另一台同步后也没了", async () => {
    const ipad = device();
    const laptop = device();
    ipad.scene.draw("a");
    ipad.scene.draw("b");
    await ipad.sync();
    await laptop.sync();
    laptop.scene.remove("a");
    await laptop.sync();
    await ipad.sync();
    expect(ipad.scene.liveIds()).toEqual(["b"]);
  });

  it("画里的图片也同步过去", async () => {
    const ipad = device();
    const laptop = device();
    ipad.scene.draw("photo", { type: "image", fileId: "file1" });
    ipad.scene.files.file1 = {
      id: "file1",
      mimeType: "image/png",
      dataURL: "data:image/png;base64,iVBORw0KGgo=",
      created: 1,
    };
    await ipad.sync();
    await laptop.sync();
    expect(laptop.scene.files.file1?.dataURL).toBe("data:image/png;base64,iVBORw0KGgo=");
  });
});

describe("第一次打开同步", () => {
  it("设备上原来的画和服务器上已有的画合在一起，哪边都不丢", async () => {
    const laptop = device();
    laptop.scene.draw("on-server-1");
    laptop.scene.draw("on-server-2");
    await laptop.sync();

    // 这台 iPad 之前一直没开同步，本机已经画了东西
    const ipad = device({ token: null });
    ipad.scene.draw("local-1");
    ipad.scene.draw("local-2");
    await ipad.sync();
    expect(ipad.engine.getStatus()).toBe("off");
    expect(ipad.scene.liveIds()).toEqual(["local-1", "local-2"]);

    ipad.setToken(TOKEN);
    ipad.engine.tokenChanged();
    await ipad.sync();
    await laptop.sync();
    const all = ["local-1", "local-2", "on-server-1", "on-server-2"];
    expect(ipad.scene.liveIds()).toEqual(all);
    expect(laptop.scene.liveIds()).toEqual(all);
  });
});

describe("断网", () => {
  it("断网时两边照常改，联网后合并，都不丢", async () => {
    const ipad = device();
    const laptop = device();
    ipad.scene.draw("shared");
    await ipad.sync();
    await laptop.sync();

    online = false;
    ipad.scene.draw("drawn-offline");
    ipad.scene.remove("shared");
    await ipad.sync();
    expect(ipad.engine.getStatus()).toBe("offline");
    // 断网期间关掉再打开，没同步出去的“删除”不能丢
    ipad.restart();

    laptop.scene.draw("laptop-meanwhile");
    online = true;
    await laptop.sync();

    await ipad.sync();
    await laptop.sync();
    expect(ipad.engine.getStatus()).toBe("synced");
    expect(ipad.scene.liveIds()).toEqual(["drawn-offline", "laptop-meanwhile"]);
    expect(laptop.scene.liveIds()).toEqual(["drawn-offline", "laptop-meanwhile"]);
  });

  it("请求在路上时画布又改了：这次改动不会被当成已经同步", async () => {
    const laptop = device();
    const scene = new FakeScene();
    scene.draw("a", { x: 0 });
    let first = true;
    const engine = new SyncEngine({
      baseUrl,
      getToken: () => TOKEN,
      scene,
      fetch: async (...args) => {
        const response = await fetch(...args);
        if (first) {
          first = false;
          scene.edit("a", { x: 9 }); // 服务器收到的是 x=0 那一版
        }
        return response;
      },
    });
    await engine.syncNow();
    await engine.syncNow();
    await laptop.sync();
    expect(laptop.scene.elements.get("a")!.x).toBe(9);
  });
});

describe("服务器这一头", () => {
  it("重启后数据还在", async () => {
    const ipad = device();
    ipad.scene.draw("a");
    await ipad.sync();
    await stopServer();
    await startServer();
    const laptop = device();
    await laptop.sync();
    expect(laptop.scene.liveIds()).toEqual(["a"]);
  });

  it("服务器换了一份空数据：设备把自己的画整份再传上去", async () => {
    const ipad = device();
    ipad.scene.draw("a");
    ipad.scene.draw("b");
    await ipad.sync();

    await stopServer();
    rmSync(dataDir, { recursive: true, force: true });
    dataDir = mkdtempSync(join(tmpdir(), "sync-data-"));
    await startServer();
    ipad.repoint();

    await ipad.sync();
    const laptop = device();
    await laptop.sync();
    expect(laptop.scene.liveIds()).toEqual(["a", "b"]);
  });

  it("没有口令或口令不对，什么都拿不到", async () => {
    const owner = device();
    owner.scene.draw("secret");
    await owner.sync();

    const noToken = await fetch(`${baseUrl}/api/sync`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ since: 0, elements: [] }),
    });
    expect(noToken.status).toBe(401);
    expect(JSON.stringify(await noToken.json())).not.toContain("secret");

    const stranger = device({ token: "wrong-token-wrong-token-wrong-token" });
    await stranger.sync();
    expect(stranger.engine.getStatus()).toBe("denied");
    expect(stranger.scene.liveIds()).toEqual([]);

    const file = await fetch(`${baseUrl}/api/files/file1`);
    expect(file.status).toBe(401);
  });

  it("一直猜口令会被挡住一分钟", async () => {
    let last = 0;
    for (let i = 0; i < 12; i++) {
      const response = await fetch(`${baseUrl}/api/sync`, {
        method: "POST",
        headers: { authorization: `Bearer guess-${i}`, "content-type": "application/json" },
        body: "{}",
      });
      last = response.status;
    }
    expect(last).toBe(429);
  });

  it("拒绝格式不对的数据", async () => {
    const bad = await fetch(`${baseUrl}/api/sync`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({ since: 0, elements: [{ id: "x" }] }),
    });
    expect(bad.status).toBe(400);
    const notJson = await fetch(`${baseUrl}/api/sync`, {
      method: "POST",
      headers: { authorization: `Bearer ${TOKEN}` },
      body: "not json",
    });
    expect(notJson.status).toBe(400);
  });

  it("同一个服务也提供页面，并且不让人读到页面目录以外的文件", async () => {
    const page = await fetch(`${baseUrl}/`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-type")).toContain("text/html");
    expect(page.headers.get("cache-control")).toBe("no-cache");

    const asset = await fetch(`${baseUrl}/assets/app-abc123.js`);
    expect(asset.headers.get("cache-control")).toContain("immutable");

    for (const path of ["/../scene.json", "/%2e%2e/%2e%2e/etc/passwd", "/..%2f..%2fetc/passwd"]) {
      const response = await fetch(`${baseUrl}${path}`);
      expect([400, 403, 404]).toContain(response.status);
      expect(await response.text()).not.toContain("root:");
    }
  });

  it("页面能认出这个地址后面有同步服务", async () => {
    expect(await hasSyncService(baseUrl)).toBe(true);
    await stopServer();
    expect(await hasSyncService(baseUrl)).toBe(false);
    await startServer();
  });

  it("口令太短就不启动", () => {
    expect(() => createSyncServer({ token: "short", dataDir, staticDir })).toThrow();
    expect(() => createSyncServer({ token: undefined, dataDir, staticDir })).toThrow();
  });
});

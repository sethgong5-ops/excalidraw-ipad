// 同步服务：一个进程做两件事。
//   1. 提供构建好的页面（dist/）
//   2. /api/ 下的同步接口，只认带口令的请求
//
// 只用 Node 自带的模块，不用装任何依赖。
//
// 环境变量：
//   SYNC_TOKEN  必填。访问口令，至少 24 个字符。生成一个：openssl rand -hex 32
//   PORT        端口，默认 8787
//   HOST        监听地址，默认 127.0.0.1（只让本机的隧道或反向代理来连）
//   DATA_DIR    数据目录，默认 ./data
//   STATIC_DIR  页面目录，默认 ./dist

import { createHash, timingSafeEqual } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { isValidElement, isValidFileId, openStore } from "./store.mjs";

const MAX_SYNC_BYTES = 64 * 1024 * 1024;
const MAX_FILE_BYTES = 24 * 1024 * 1024;
const MAX_FAILED_PER_MINUTE = 10;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

const sha256 = (text) => createHash("sha256").update(text).digest();

/**
 * 建一个同步服务。返回 Node 的 http.Server，还没开始监听。
 * 测试里直接调这个函数；正式运行走文件最下面的入口。
 */
export function createSyncServer({ token, dataDir, staticDir, saveDelayMs }) {
  if (typeof token !== "string" || token.length < 24) {
    throw new Error("SYNC_TOKEN 没设，或者太短（至少 24 个字符）");
  }
  const tokenHash = sha256(token);
  const store = openStore(dataDir, { saveDelayMs });
  const staticRoot = staticDir ? resolve(staticDir) : null;

  /** 来源地址 -> 这一分钟里口令错了几次。挡住一直猜口令的人。 */
  const failures = new Map();

  function clientKey(request) {
    // 走 Cloudflare 隧道时，真实来源在这个请求头里。
    const forwarded = request.headers["cf-connecting-ip"];
    return typeof forwarded === "string" && forwarded
      ? forwarded
      : (request.socket.remoteAddress ?? "unknown");
  }

  /** 返回 200 表示口令对；401 口令不对；429 错太多次，先歇一分钟。 */
  function checkAuth(request) {
    const key = clientKey(request);
    const now = Date.now();
    let entry = failures.get(key);
    if (entry && entry.resetAt <= now) {
      failures.delete(key);
      entry = undefined;
    }
    if (entry && entry.count >= MAX_FAILED_PER_MINUTE) {
      return 429;
    }
    const header = request.headers.authorization ?? "";
    const given = header.startsWith("Bearer ") ? header.slice(7) : "";
    // 比较哈希而不是原文，并且用固定时间的比较，不让人从响应快慢里猜出口令。
    if (given && timingSafeEqual(sha256(given), tokenHash)) {
      return 200;
    }
    if (failures.size > 10_000) {
      failures.clear();
    }
    failures.set(key, {
      count: (entry?.count ?? 0) + 1,
      resetAt: entry?.resetAt ?? now + 60_000,
    });
    return 401;
  }

  function sendJson(response, status, body) {
    const text = typeof body === "string" ? body : JSON.stringify(body);
    response.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    response.end(text);
  }

  function readBody(request, limit) {
    return new Promise((resolveBody, reject) => {
      const chunks = [];
      let size = 0;
      request.on("data", (chunk) => {
        size += chunk.length;
        if (size > limit) {
          reject(Object.assign(new Error("太大了"), { status: 413 }));
          request.destroy();
          return;
        }
        chunks.push(chunk);
      });
      request.on("end", () => resolveBody(Buffer.concat(chunks).toString("utf8")));
      request.on("error", reject);
    });
  }

  async function readJson(request, limit) {
    const text = await readBody(request, limit);
    try {
      return JSON.parse(text);
    } catch {
      throw Object.assign(new Error("不是合法的 JSON"), { status: 400 });
    }
  }

  async function handleApi(request, response, path) {
    if (path === "/api/info" && request.method === "GET") {
      // 不需要口令：页面用它判断“这个地址后面有没有同步服务”。不透露任何数据。
      sendJson(response, 200, { service: "excalidraw-ipad-sync", version: 1 });
      return;
    }

    const auth = checkAuth(request);
    if (auth !== 200) {
      sendJson(response, auth, {
        error: auth === 429 ? "口令错的次数太多，一分钟后再试" : "口令不对",
      });
      return;
    }

    if (path === "/api/sync" && request.method === "POST") {
      const body = await readJson(request, MAX_SYNC_BYTES);
      const since = Number.isInteger(body?.since) && body.since >= 0 ? body.since : 0;
      const incoming = Array.isArray(body?.elements) ? body.elements : [];
      if (!incoming.every(isValidElement)) {
        sendJson(response, 400, { error: "图形数据不对" });
        return;
      }
      // 客户端记的是另一份数据（比如服务器换过数据目录）：当它从头开始。
      const sameStore = !body?.storeId || body.storeId === store.storeId;
      sendJson(response, 200, store.sync(sameStore ? since : 0, incoming));
      return;
    }

    const fileMatch = /^\/api\/files\/([^/]+)$/.exec(path);
    if (fileMatch) {
      const id = fileMatch[1];
      if (!isValidFileId(id)) {
        sendJson(response, 400, { error: "图片编号不对" });
        return;
      }
      if (request.method === "GET") {
        const json = store.readFile(id);
        if (json === null) {
          sendJson(response, 404, { error: "没有这张图片" });
        } else {
          sendJson(response, 200, json);
        }
        return;
      }
      if (request.method === "PUT") {
        const file = await readJson(request, MAX_FILE_BYTES);
        if (
          typeof file?.dataURL !== "string" ||
          !file.dataURL.startsWith("data:") ||
          typeof file?.mimeType !== "string"
        ) {
          sendJson(response, 400, { error: "图片数据不对" });
          return;
        }
        store.writeFile(id, JSON.stringify({ ...file, id }));
        sendJson(response, 200, { ok: true });
        return;
      }
    }

    sendJson(response, 404, { error: "没有这个接口" });
  }

  function handleStatic(request, response, path) {
    if (!staticRoot || (request.method !== "GET" && request.method !== "HEAD")) {
      response.writeHead(404).end();
      return;
    }
    let decoded;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      response.writeHead(400).end();
      return;
    }
    const relative = decoded.endsWith("/") ? `${decoded}index.html` : decoded;
    const target = normalize(join(staticRoot, relative));
    // 不许跳出页面目录。
    if (target !== staticRoot && !target.startsWith(staticRoot + sep)) {
      response.writeHead(403).end();
      return;
    }
    if (!existsSync(target) || !statSync(target).isFile()) {
      response.writeHead(404).end();
      return;
    }
    const name = target.slice(staticRoot.length + 1);
    // assets/ 下的文件名里带内容哈希，可以放心长期缓存；
    // 其余的（index.html、sw.js 等）每次都要确认，否则更新到不了设备上。
    const immutable = name.startsWith(`assets${sep}`) || name.startsWith(`fonts${sep}`);
    response.writeHead(200, {
      "content-type": MIME[extname(target).toLowerCase()] ?? "application/octet-stream",
      "content-length": statSync(target).size,
      "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
      "x-content-type-options": "nosniff",
    });
    if (request.method === "HEAD") {
      response.end();
    } else {
      createReadStream(target).pipe(response);
    }
  }

  const server = createServer((request, response) => {
    const path = (request.url ?? "/").split("?")[0];
    if (path.startsWith("/api/")) {
      handleApi(request, response, path).catch((error) => {
        if (!response.headersSent) {
          sendJson(response, error.status ?? 500, { error: error.status ? error.message : "服务出错了" });
        } else {
          response.destroy();
        }
        if (!error.status) {
          console.error(error);
        }
      });
    } else {
      handleStatic(request, response, path);
    }
  });

  server.on("close", () => store.close());
  return Object.assign(server, { store });
}

// ---------------------------------------------------------------------------
// 直接运行这个文件时：读环境变量，开始监听。
// ---------------------------------------------------------------------------

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const here = resolve(fileURLToPath(import.meta.url), "..", "..");
  const port = Number(process.env.PORT ?? 8787);
  const host = process.env.HOST ?? "127.0.0.1";
  let server;
  try {
    server = createSyncServer({
      token: process.env.SYNC_TOKEN,
      dataDir: resolve(process.env.DATA_DIR ?? join(here, "data")),
      staticDir: resolve(process.env.STATIC_DIR ?? join(here, "dist")),
    });
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  server.listen(port, host, () => {
    console.log(`同步服务已启动：http://${host}:${port}`);
  });
  const stop = () => {
    server.close(() => process.exit(0));
    server.closeAllConnections?.();
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

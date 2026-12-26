// 同步服务的数据部分：存图形、合并、落盘。不碰网络，可以单独测试。
//
// 合并规则和 Excalidraw 自己的一致（它的 reconcileElements）：
// 每个图形带一个版本号 version，每改一次加一。
// 同一个图形两边都有时，版本号高的赢；版本号相同，versionNonce 小的赢。
// 删除不是真的拿掉，而是把图形标成 isDeleted，这样“删了”也能同步到别的设备。

import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const FILE_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** 新来的这份该不该取代已有的那份。 */
export function incomingWins(existing, incoming) {
  if (!existing) {
    return true;
  }
  if (incoming.version !== existing.version) {
    return incoming.version > existing.version;
  }
  return incoming.versionNonce < existing.versionNonce;
}

export function isValidElement(element) {
  return (
    element !== null &&
    typeof element === "object" &&
    typeof element.id === "string" &&
    element.id.length > 0 &&
    element.id.length <= 128 &&
    typeof element.type === "string" &&
    Number.isInteger(element.version) &&
    Number.isInteger(element.versionNonce)
  );
}

export function isValidFileId(id) {
  return typeof id === "string" && FILE_ID.test(id);
}

/**
 * 打开（或新建）一个数据目录。
 *
 * 目录里有：
 *   scene.json      所有图形，连同每个图形最后一次变动时的序号
 *   files/<id>.json 画里的图片，一张一个文件
 */
export function openStore(dir, { saveDelayMs = 300 } = {}) {
  const sceneFile = join(dir, "scene.json");
  const filesDir = join(dir, "files");
  // 只有运行服务的这个用户能读：画是私人的。
  mkdirSync(filesDir, { recursive: true, mode: 0o700 });

  /** storeId：这份数据的身份。换了数据目录它就变，客户端据此知道要重新对一遍。 */
  let state = { storeId: randomUUID(), rev: 0, elements: {} };
  if (existsSync(sceneFile)) {
    state = JSON.parse(readFileSync(sceneFile, "utf8"));
  }
  /** id -> { rev, element }。rev 是这个图形最后一次在服务端变动时的序号。 */
  const elements = new Map(Object.entries(state.elements));
  const fileIds = new Set(
    readdirSync(filesDir)
      .filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -5))
      .filter(isValidFileId),
  );

  let saveTimer = null;
  let dirty = false;

  function saveNow() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!dirty) {
      return;
    }
    dirty = false;
    const body = JSON.stringify({
      storeId: state.storeId,
      rev: state.rev,
      elements: Object.fromEntries(elements),
    });
    // 先写到临时文件再改名：中途断电也不会留下半个文件。
    const tmp = `${sceneFile}.tmp`;
    writeFileSync(tmp, body, { mode: 0o600 });
    renameSync(tmp, sceneFile);
  }

  function scheduleSave() {
    dirty = true;
    if (saveDelayMs <= 0) {
      saveNow();
    } else if (!saveTimer) {
      saveTimer = setTimeout(saveNow, saveDelayMs);
    }
  }

  // 第一次启动时把 storeId 写下来。
  if (!existsSync(sceneFile)) {
    dirty = true;
    saveNow();
  }

  /**
   * 一次同步。
   *
   * since    客户端上次同步到的序号（第一次是 0）
   * incoming 客户端这边改过的图形
   *
   * 返回客户端还没有的图形：序号在 since 之后变动的，加上它发来但没赢的那些
   * （把服务端的那份还给它）。它刚发来并且赢了的不再发回去。
   */
  function sync(since, incoming) {
    const accepted = new Set();
    const rejected = new Set();
    for (const element of incoming) {
      const existing = elements.get(element.id);
      if (incomingWins(existing?.element, element)) {
        state.rev += 1;
        elements.set(element.id, { rev: state.rev, element });
        accepted.add(element.id);
      } else if (
        existing.element.version !== element.version ||
        existing.element.versionNonce !== element.versionNonce
      ) {
        rejected.add(element.id);
      }
    }
    if (accepted.size > 0) {
      scheduleSave();
    }
    const out = [];
    for (const [id, entry] of elements) {
      if (accepted.has(id)) {
        continue;
      }
      if (entry.rev > since || rejected.has(id)) {
        out.push(entry.element);
      }
    }
    return {
      storeId: state.storeId,
      rev: state.rev,
      elements: out,
      files: [...fileIds],
    };
  }

  function hasFile(id) {
    return fileIds.has(id);
  }

  function readFile(id) {
    if (!isValidFileId(id) || !fileIds.has(id)) {
      return null;
    }
    return readFileSync(join(filesDir, `${id}.json`), "utf8");
  }

  /** 图片的编号是按内容算出来的，同一个编号内容不会变，所以已有就不再写。 */
  function writeFile(id, json) {
    if (!isValidFileId(id)) {
      return false;
    }
    if (!fileIds.has(id)) {
      const target = join(filesDir, `${id}.json`);
      const tmp = `${target}.tmp`;
      writeFileSync(tmp, json, { mode: 0o600 });
      renameSync(tmp, target);
      fileIds.add(id);
    }
    return true;
  }

  return {
    get storeId() {
      return state.storeId;
    },
    get rev() {
      return state.rev;
    },
    get size() {
      return elements.size;
    },
    sync,
    hasFile,
    readFile,
    writeFile,
    close: saveNow,
  };
}

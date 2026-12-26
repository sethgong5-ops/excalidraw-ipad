import { Excalidraw } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import { useEffect, useState } from "react";

import { withDeviceDefaults } from "./device";
import { SyncBadge } from "./SyncBadge";
import type { SyncControls, SyncView } from "./SyncBadge";
import { createAutosave, loadScene } from "./storage";
import { SyncEngine, hasSyncService } from "./sync";
import { excalidrawScene } from "./syncScene";
import { connectExcalidraw } from "./touchNav";

const langCode = navigator.language.toLowerCase().startsWith("zh")
  ? "zh-CN"
  : "en";

/**
 * 同步接口的地址：和页面在同一个地方（页面在 https://x/draw/ 就是 https://x/draw/api/…）。
 * 这样页面和服务放在哪个地址、哪个子目录下都不用改配置。
 */
function apiBase(): string {
  try {
    return new URL("./", document.baseURI).href.replace(/\/$/, "");
  } catch {
    return "";
  }
}

/** 访问口令只存在这台设备的浏览器里，不在代码里，也不在构建出来的页面里。 */
const TOKEN_KEY = "excalidraw-ipad.syncToken";

function readToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_KEY) || null;
  } catch {
    return null;
  }
}

function writeToken(token: string | null): void {
  try {
    if (token) {
      window.localStorage.setItem(TOKEN_KEY, token);
    } else {
      window.localStorage.removeItem(TOKEN_KEY);
    }
  } catch {
    // 存不了的话这次填的口令只在关掉页面之前有效。
  }
}

/**
 * 把三样东西接到一起：Excalidraw、本机保存、同步。
 * 写成一个普通对象而不是散在组件里，是因为它们要互相看得到对方的状态。
 */
function createController() {
  let api: ExcalidrawImperativeAPI | null = null;
  let engine: SyncEngine | null = null;
  let autosave: ReturnType<typeof createAutosave> | null = null;
  let token = readToken();
  let view: SyncView = { available: false, hasToken: token !== null, status: "off" };
  const listeners = new Set<() => void>();
  const saved = loadScene();

  const setView = (patch: Partial<SyncView>) => {
    view = { ...view, ...patch };
    listeners.forEach((listener) => listener());
  };

  const controls: SyncControls = {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getView: () => view,
    setToken(next) {
      token = next;
      writeToken(next);
      setView({ hasToken: next !== null });
      engine?.tokenChanged();
    },
  };

  return {
    controls,
    /** 打开时读回上次的画，补上这台设备的默认状态，交给 Excalidraw 当起始内容。 */
    initialData: async () => withDeviceDefaults(await saved),

    mount() {
      autosave = createAutosave(() => engine);
      void hasSyncService(apiBase()).then((available) => setView({ available }));
    },

    unmount() {
      engine?.stop();
      engine = null;
      void autosave?.dispose();
      autosave = null;
    },

    onApi(next: ExcalidrawImperativeAPI | null) {
      api = next;
      connectExcalidraw(next);
    },

    /** Excalidraw 把上次的画装好之后才开始同步，免得同步来的东西被起始内容盖掉。 */
    async onInitialize() {
      const scene = await saved;
      engine?.stop();
      engine = new SyncEngine({
        baseUrl: apiBase(),
        getToken: () => token,
        scene: excalidrawScene(() => api),
        meta: scene?.sync,
        onStatus: (status) => setView({ status }),
      });
      engine.start();
    },

    onChange(...args: Parameters<ReturnType<typeof createAutosave>["onChange"]>) {
      autosave?.onChange(...args);
      engine?.notifyLocalChange();
    },
  };
}

export default function App() {
  const [controller] = useState(createController);

  useEffect(() => {
    controller.mount();
    return () => controller.unmount();
  }, [controller]);

  return (
    <div style={{ height: "100%" }}>
      <Excalidraw
        onExcalidrawAPI={controller.onApi}
        onInitialize={() => void controller.onInitialize()}
        initialData={controller.initialData}
        onChange={controller.onChange}
        renderTopRightUI={() => <SyncBadge controls={controller.controls} />}
        langCode={langCode}
      />
    </div>
  );
}

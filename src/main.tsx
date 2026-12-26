import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import App from "./App";
import { askToKeepData } from "./storage";
import { installTouchNav } from "./touchNav";

// 字体从本站加载（npm run fonts 会把字体复制到 public/fonts）。
// 本站没有的文件，Excalidraw 会退回到它默认的 CDN 去取。
try {
  window.EXCALIDRAW_ASSET_PATH = new URL("./", document.baseURI).href;
} catch {
  // 取不到本页地址就用 Excalidraw 的默认设置。
}

// 要早于 Excalidraw 渲染：先注册的监听先收到事件，才能把手指拦在它前面。
installTouchNav();
askToKeepData();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

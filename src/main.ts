import { startApp } from "./app";
import "./style.css";

void startApp(document.getElementById("root")!);

// 这个地址以前放的是 Excalidraw 版，它在设备上存过一批字体，现在用不着了，清掉。
if (typeof caches !== "undefined") {
  void caches.delete("fonts").catch(() => {});
}

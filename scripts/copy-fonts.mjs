// 把 Excalidraw 自带的字体复制到 public/fonts。
// 这样字体从你自己的服务器加载，不依赖外面的 CDN。
import { cpSync, existsSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const from = resolve(root, "node_modules/@excalidraw/excalidraw/dist/prod/fonts");
const to = resolve(root, "public/fonts");

if (!existsSync(from)) {
  console.error("没找到字体目录，先运行 npm install：", from);
  process.exit(1);
}
rmSync(to, { recursive: true, force: true });
cpSync(from, to, { recursive: true });
console.log("字体已复制到 public/fonts");

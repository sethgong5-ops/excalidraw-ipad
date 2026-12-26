import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // 用相对路径，放在服务器的任何子目录下都能打开
  base: "./",
  plugins: [
    react(),
    // 让页面能“装”到主屏幕，并且装好之后没有网也能打开。
    VitePWA({
      // 服务器上有新版本时，后台悄悄取回来，下次打开生效；不会在你画到一半时刷新页面
      registerType: "autoUpdate",
      manifest: {
        name: "Excalidraw iPad",
        short_name: "Excalidraw",
        lang: "zh-CN",
        display: "standalone",
        start_url: "./",
        scope: "./",
        background_color: "#ffffff",
        theme_color: "#ffffff",
        icons: [
          { src: "icons/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "icons/icon-512.png", sizes: "512x512", type: "image/png" },
          {
            src: "icons/icon-maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        // 第一次打开时就存到设备上的文件：页面、代码、图标、小字体
        globPatterns: ["**/*.{html,js,css,png,webmanifest,woff2}"],
        // 中文手写体有两百多个文件、13 MB，不预先存，用到哪块存哪块（见下）
        globIgnores: ["**/fonts/Xiaolai/**"],
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        navigateFallback: "index.html",
        // 同步接口的请求不归离线缓存管，一律直接走网络
        navigateFallbackDenylist: [/\/api\//],
        cleanupOutdatedCaches: true,
        runtimeCaching: [
          {
            urlPattern: ({ url, sameOrigin }) =>
              sameOrigin && url.pathname.includes("/fonts/"),
            handler: "CacheFirst",
            options: {
              cacheName: "fonts",
              expiration: { maxEntries: 400 },
            },
          },
        ],
      },
    }),
  ],
  server: {
    // 开发时把同步接口转给本机跑着的同步服务（npm run server）
    proxy: { "/api": "http://127.0.0.1:8787" },
  },
  build: {
    target: "es2022",
    chunkSizeWarningLimit: 4000,
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    // 让测试工具像打包时一样处理 Excalidraw 的包，否则它的依赖加载不了
    server: { deps: { inline: [/@excalidraw\//] } },
    css: false,
  },
});

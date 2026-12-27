import { VitePWA } from "vite-plugin-pwa";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // 用相对路径，放在服务器的任何子目录下都能打开
  base: "./",
  plugins: [
    // 让页面能“装”到主屏幕，并且装好之后没有网也能打开。
    VitePWA({
      // 服务器上有新版本时，后台悄悄取回来，下次打开生效；不会在你画到一半时刷新页面
      registerType: "autoUpdate",
      manifest: {
        name: "画板",
        short_name: "画板",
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
        // 第一次打开时就存到设备上的文件：页面、代码、图标
        globPatterns: ["**/*.{html,js,css,png,webmanifest}"],
        navigateFallback: "index.html",
        // 同步接口的请求不归离线缓存管，一律直接走网络
        navigateFallbackDenylist: [/\/api\//],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  server: {
    // 开发时把同步接口转给本机跑着的同步服务（npm run server）
    proxy: { "/api": "http://127.0.0.1:8787" },
  },
  build: {
    target: "es2022",
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    css: false,
  },
});

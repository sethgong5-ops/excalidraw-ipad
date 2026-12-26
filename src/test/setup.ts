// 测试环境的准备。
// 页面这一侧的测试跑在模拟的浏览器里，需要补一些浏览器才有的东西；
// 服务端的测试跑在普通的 Node 里，不需要。
if (typeof window !== "undefined") {
  await import("./browser");
}
export {};

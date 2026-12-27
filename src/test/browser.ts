// 测试跑在模拟的浏览器（jsdom）里，它缺几样真浏览器才有的东西，这里补上最简单的替身。
import "fake-indexeddb/auto";
import "vitest-canvas-mock";
import { vi } from "vitest";

if (!HTMLElement.prototype.setPointerCapture) {
  HTMLElement.prototype.setPointerCapture = () => {};
  HTMLElement.prototype.releasePointerCapture = () => {};
  HTMLElement.prototype.hasPointerCapture = () => false;
}

// jsdom 没有 PointerEvent，补一个够用的。
if (typeof window.PointerEvent === "undefined") {
  class PointerEventStub extends MouseEvent {
    pointerId: number;
    pointerType: string;
    isPrimary: boolean;
    pressure: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? "";
      this.isPrimary = init.isPrimary ?? false;
      this.pressure = init.pressure ?? 0;
    }
  }
  vi.stubGlobal("PointerEvent", PointerEventStub);
  Object.defineProperty(window, "PointerEvent", { value: PointerEventStub });
}

// 真实的 Excalidraw 需要一些浏览器才有的东西，测试环境（jsdom）里补上最简单的替身。
import "vitest-canvas-mock";
import { vi } from "vitest";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverStub);

if (!window.matchMedia) {
  Object.defineProperty(window, "matchMedia", {
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    }),
  });
}

class FontFaceStub {
  family: string;
  status = "loaded";
  unicodeRange = "";
  display = "swap";
  style = "normal";
  weight = "400";
  constructor(family: string) {
    this.family = family;
  }
  load() {
    return Promise.resolve(this);
  }
}
vi.stubGlobal("FontFace", FontFaceStub);

if (!("fonts" in document)) {
  const faces = new Set<unknown>();
  Object.defineProperty(document, "fonts", {
    value: {
      add: (face: unknown) => faces.add(face),
      delete: (face: unknown) => faces.delete(face),
      has: (face: unknown) => faces.has(face),
      check: () => true,
      load: () => Promise.resolve([]),
      ready: Promise.resolve(),
      forEach: (fn: (face: unknown) => void) => faces.forEach(fn),
      [Symbol.iterator]: () => faces[Symbol.iterator](),
      addEventListener() {},
      removeEventListener() {},
    },
  });
}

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
    width: number;
    height: number;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? "";
      this.isPrimary = init.isPrimary ?? false;
      this.pressure = init.pressure ?? 0;
      this.width = init.width ?? 1;
      this.height = init.height ?? 1;
    }
  }
  vi.stubGlobal("PointerEvent", PointerEventStub);
  Object.defineProperty(window, "PointerEvent", { value: PointerEventStub });
}

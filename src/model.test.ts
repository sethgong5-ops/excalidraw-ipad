import { describe, expect, it } from "vitest";

import { Board, forWire, incomingWins, isStroke } from "./model";
import type { Stroke } from "./model";

const line = { color: "#000", size: 4, pressure: true, points: [0, 0, 0.5, 10, 10, 0.5] };

describe("画一笔、擦掉、撤销、重做", () => {
  it("画的笔迹按先后排着", () => {
    const board = new Board();
    const a = board.add(line);
    const b = board.add(line);
    expect(board.visible().map((s) => s.id)).toEqual([a.id, b.id]);
  });

  it("撤销把刚画的一笔拿掉，重做把它放回来", () => {
    const board = new Board();
    const a = board.add(line);
    expect(board.undo()).toBe(true);
    expect(board.visible()).toHaveLength(0);
    // 不是真的删了，只是标成已删除，这样别的设备也能知道
    expect(board.get(a.id)?.isDeleted).toBe(true);
    expect(board.redo()).toBe(true);
    expect(board.visible()).toHaveLength(1);
  });

  it("一次擦掉几笔算一步，撤销一次全回来", () => {
    const board = new Board();
    const a = board.add(line);
    const b = board.add(line);
    board.add(line);
    board.erase([a.id, b.id]);
    expect(board.visible()).toHaveLength(1);
    board.undo();
    expect(board.visible()).toHaveLength(3);
    board.redo();
    expect(board.visible()).toHaveLength(1);
  });

  it("每改一次版本号加一", () => {
    const board = new Board();
    const a = board.add(line);
    expect(a.version).toBe(1);
    board.erase([a.id]);
    expect(board.get(a.id)?.version).toBe(2);
    board.undo();
    expect(board.get(a.id)?.version).toBe(3);
  });

  it("撤销之后又画了新的，就不能再重做", () => {
    const board = new Board();
    board.add(line);
    board.undo();
    board.add(line);
    expect(board.canRedo).toBe(false);
  });

  it("没东西可撤销时什么都不做", () => {
    const board = new Board();
    expect(board.undo()).toBe(false);
    expect(board.redo()).toBe(false);
  });

  it("画变了会通知，并说明是谁改的", () => {
    const board = new Board();
    const seen: string[] = [];
    board.onChange((source) => seen.push(source));
    const a = board.add(line);
    board.applyRemote([{ ...a, version: 5, isDeleted: true }]);
    expect(seen).toEqual(["local", "remote"]);
  });
});

describe("并入别的设备的改动", () => {
  const remote = (patch: Partial<Stroke> = {}): Stroke => ({
    id: "r1",
    type: "stroke",
    version: 1,
    versionNonce: 100,
    isDeleted: false,
    created: 1,
    ...line,
    ...patch,
  });

  it("没见过的笔迹直接收下", () => {
    const board = new Board();
    expect(board.applyRemote([remote()])).toBe(1);
    expect(board.visible()).toHaveLength(1);
  });

  it("版本号高的算数，低的不理", () => {
    const board = new Board();
    board.applyRemote([remote({ version: 3 })]);
    expect(board.applyRemote([remote({ version: 2, isDeleted: true })])).toBe(0);
    expect(board.visible()).toHaveLength(1);
    expect(board.applyRemote([remote({ version: 4, isDeleted: true })])).toBe(1);
    expect(board.visible()).toHaveLength(0);
  });

  it("版本号一样时，versionNonce 小的算数", () => {
    expect(incomingWins({ version: 2, versionNonce: 50 }, { version: 2, versionNonce: 10 })).toBe(true);
    expect(incomingWins({ version: 2, versionNonce: 50 }, { version: 2, versionNonce: 90 })).toBe(false);
  });

  it("别的设备删了这一笔（同步来的不带点），本机留着点，之后恢复时还画得出来", () => {
    const board = new Board();
    board.applyRemote([remote()]);
    board.applyRemote([remote({ version: 2, isDeleted: true, points: [] })]);
    expect(board.get("r1")?.isDeleted).toBe(true);
    expect(board.get("r1")?.points).toEqual(line.points);
  });

  it("别处同步来的改动不进撤销记录", () => {
    const board = new Board();
    board.applyRemote([remote()]);
    expect(board.canUndo).toBe(false);
  });

  it("不是笔迹的东西（比如以前 Excalidraw 版留下的图形）不收", () => {
    const board = new Board();
    const applied = board.applyRemote([
      { id: "x", type: "rectangle", version: 1, versionNonce: 1, isDeleted: false },
      { ...remote({ id: "bad" }), points: [1, 2] },
      { ...remote({ id: "bad2" }), size: -1 },
      null,
    ]);
    expect(applied).toBe(0);
    expect(board.all()).toHaveLength(0);
  });
});

describe("存和传", () => {
  it("删掉的笔迹传出去时不带点", () => {
    const board = new Board();
    const a = board.add(line);
    board.erase([a.id]);
    const wire = forWire(board.get(a.id)!);
    expect(wire.points).toEqual([]);
    expect(wire.isDeleted).toBe(true);
    expect(isStroke(wire)).toBe(true);
    // 本机内存里的点还在，撤销用
    expect(board.get(a.id)?.points).toHaveLength(6);
  });

  it("规整的形状也是一笔：只有两个点，多一个 shape", () => {
    const board = new Board();
    const rect = board.add({ color: "#000", size: 4, pressure: false, points: [0, 0, 0.5, 10, 10, 0.5], shape: "rect" });
    expect(isStroke(rect)).toBe(true);
    expect(isStroke(forWire({ ...rect, isDeleted: true }))).toBe(true); // 删掉后不带点
    expect(isStroke({ ...rect, shape: "star" })).toBe(false);
    expect(isStroke({ ...rect, points: [0, 0, 0.5, 10, 10, 0.5, 20, 20, 0.5] })).toBe(false);
  });

  it("load 只收合格的笔迹，并清空撤销记录", () => {
    const board = new Board();
    const a = board.add(line);
    const fresh = new Board();
    fresh.load([a, { junk: true }, "x"]);
    expect(fresh.all()).toHaveLength(1);
    expect(fresh.canUndo).toBe(false);
  });
});

/**
 * 画的数据：一笔一笔的笔迹，以及撤销和重做。
 * 这个文件不碰页面，可以单独测试。
 *
 * 每一笔带一个版本号 version，每改一次（这里的“改”只有删除和恢复）加一。
 * 两台设备各改了同一笔时，版本号高的算数；版本号一样，versionNonce 小的算数。
 * 服务器用的是同一条规则，所以谁先同步、谁后同步，最后各处看到的都一样。
 *
 * 删除不是真的拿掉，而是标成 isDeleted：这样“删了”也能同步到别的设备，撤销也能找回来。
 */

export interface Stroke {
  id: string;
  type: "stroke";
  version: number;
  versionNonce: number;
  isDeleted: boolean;
  /** 落笔的时刻（毫秒）。决定谁盖在谁上面：后画的在上。 */
  created: number;
  color: string;
  /** 笔迹的直径，画布上的单位。 */
  size: number;
  /** 有没有真实的压感。鼠标画的没有，粗细按运笔快慢模拟。 */
  pressure: boolean;
  /**
   * 一个点三个数：x、y、压力（0 到 1），连着排。
   * 规整的形状（shape 有值）只有两个点：直线是起点和终点，方框和椭圆是外框的左上角和右下角。
   */
  points: number[];
  /** 画完停一下变出来的规整形状。手画的笔迹没有这一项。 */
  shape?: "line" | "rect" | "ellipse";
}

/** 画变了的时候通知出去。local 是本机改的，remote 是别的设备同步来的。 */
export type ChangeSource = "local" | "remote" | "load";

type UndoStep = { kind: "add"; ids: string[] } | { kind: "erase"; ids: string[] };

const nonce = () => Math.floor(Math.random() * 0x7fffffff);

const newId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${nonce().toString(36)}`;

/** 新来的这份该不该取代已有的那份。和服务器 store.mjs 里的是同一条规则。 */
export function incomingWins(
  existing: Pick<Stroke, "version" | "versionNonce"> | undefined,
  incoming: Pick<Stroke, "version" | "versionNonce">,
): boolean {
  if (!existing) {
    return true;
  }
  if (incoming.version !== existing.version) {
    return incoming.version > existing.version;
  }
  return incoming.versionNonce < existing.versionNonce;
}

/** 从服务器或者本机存储里读回来的东西，确认它确实是一笔，免得坏数据把画板弄崩。 */
export function isStroke(value: unknown): value is Stroke {
  if (value === null || typeof value !== "object") {
    return false;
  }
  const s = value as Record<string, unknown>;
  return (
    s.type === "stroke" &&
    typeof s.id === "string" &&
    s.id.length > 0 &&
    Number.isInteger(s.version) &&
    Number.isInteger(s.versionNonce) &&
    typeof s.isDeleted === "boolean" &&
    typeof s.created === "number" &&
    typeof s.color === "string" &&
    typeof s.size === "number" &&
    Number.isFinite(s.size) &&
    s.size > 0 &&
    typeof s.pressure === "boolean" &&
    Array.isArray(s.points) &&
    s.points.length % 3 === 0 &&
    s.points.every((n) => typeof n === "number" && Number.isFinite(n)) &&
    (s.shape === undefined ||
      ((s.shape === "line" || s.shape === "rect" || s.shape === "ellipse") &&
        // 删掉的传过来时不带点，所以也可以是空的
        (s.points.length === 6 || s.points.length === 0)))
  );
}

export class Board {
  private strokes = new Map<string, Stroke>();
  private undoStack: UndoStep[] = [];
  private redoStack: UndoStep[] = [];
  private listeners = new Set<(source: ChangeSource) => void>();
  private sorted: Stroke[] | null = null;
  private lastCreated = 0;

  /** 画变了就调用 listener。返回的函数用来取消。 */
  onChange(listener: (source: ChangeSource) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** 所有的笔迹，包括已经删掉的。同步和存储用。 */
  all(): Stroke[] {
    return [...this.strokes.values()];
  }

  /** 要画出来的笔迹，按落笔先后排好。 */
  visible(): readonly Stroke[] {
    if (!this.sorted) {
      this.sorted = [...this.strokes.values()]
        .filter((stroke) => !stroke.isDeleted)
        .sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : 1));
    }
    return this.sorted;
  }

  get(id: string): Stroke | undefined {
    return this.strokes.get(id);
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  /** 打开页面时，把存着的画放进来。 */
  load(strokes: unknown[]): void {
    this.strokes.clear();
    for (const stroke of strokes) {
      if (isStroke(stroke)) {
        this.strokes.set(stroke.id, stroke);
      }
    }
    this.undoStack = [];
    this.redoStack = [];
    this.changed("load");
  }

  /** 画完一笔。 */
  add(input: Pick<Stroke, "color" | "size" | "pressure" | "points" | "shape">): Stroke {
    // 同一毫秒里画了两笔（正常画不出来，程序里可能）也要分出先后。
    this.lastCreated = Math.max(Date.now(), this.lastCreated + 1);
    const stroke: Stroke = {
      id: newId(),
      type: "stroke",
      version: 1,
      versionNonce: nonce(),
      isDeleted: false,
      created: this.lastCreated,
      ...input,
    };
    this.strokes.set(stroke.id, stroke);
    this.push({ kind: "add", ids: [stroke.id] });
    this.changed("local");
    return stroke;
  }

  /** 擦掉几笔，算一步（撤销一次全回来）。 */
  erase(ids: Iterable<string>): void {
    const erased = [...ids].filter((id) => this.setDeleted(id, true));
    if (erased.length > 0) {
      this.push({ kind: "erase", ids: erased });
      this.changed("local");
    }
  }

  undo(): boolean {
    const step = this.undoStack.pop();
    if (!step) {
      return false;
    }
    // 撤销“画了一笔”就是把它删掉，撤销“擦掉”就是把它们找回来。
    for (const id of step.ids) {
      this.setDeleted(id, step.kind === "add");
    }
    this.redoStack.push(step);
    this.changed("local");
    return true;
  }

  redo(): boolean {
    const step = this.redoStack.pop();
    if (!step) {
      return false;
    }
    for (const id of step.ids) {
      this.setDeleted(id, step.kind === "erase");
    }
    this.undoStack.push(step);
    this.changed("local");
    return true;
  }

  /** 把别的设备同步来的笔迹并进来。返回真的并进来了几笔。 */
  applyRemote(remote: unknown[]): number {
    let applied = 0;
    for (const incoming of remote) {
      if (!isStroke(incoming)) {
        continue; // 不认识的东西（比如以前 Excalidraw 版留下的图形）不碰
      }
      const local = this.strokes.get(incoming.id);
      if (!incomingWins(local, incoming)) {
        continue;
      }
      // 删掉的笔迹同步时不带点（省地方）。本机有点的话留着，撤销时还能找回来。
      const points =
        incoming.isDeleted && incoming.points.length === 0 && local
          ? local.points
          : incoming.points;
      this.strokes.set(incoming.id, { ...incoming, points });
      applied += 1;
    }
    if (applied > 0) {
      this.changed("remote");
    }
    return applied;
  }

  private setDeleted(id: string, isDeleted: boolean): boolean {
    const stroke = this.strokes.get(id);
    if (!stroke || stroke.isDeleted === isDeleted) {
      return false;
    }
    this.strokes.set(id, {
      ...stroke,
      isDeleted,
      version: stroke.version + 1,
      versionNonce: nonce(),
    });
    return true;
  }

  private push(step: UndoStep): void {
    this.undoStack.push(step);
    this.redoStack = [];
  }

  private changed(source: ChangeSource): void {
    this.sorted = null;
    for (const listener of this.listeners) {
      listener(source);
    }
  }
}

/** 发给服务器、存到本机时用的样子：删掉的笔迹不带点。 */
export function forWire(stroke: Stroke): Stroke {
  return stroke.isDeleted && stroke.points.length > 0
    ? { ...stroke, points: [] }
    : stroke;
}

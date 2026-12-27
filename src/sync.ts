/**
 * 和自己服务器上的同步服务对画。
 *
 * 画还是先存在本机（storage.ts），同步是在这之上多做一步：
 * 把本机改过的图形发给服务器，再把服务器上别的设备改过的取回来。
 * 所以没网时照常画，有网了再对。
 *
 * 一轮同步是这样的：
 *
 * 1. 找出“服务器还不知道的”图形。本机为每个图形记着服务器已有的版本，
 *    现在的版本和它不一样，就是要发的。
 * 2. 连同“我上次同步到第几号”一起发给服务器。
 * 3. 服务器把发来的合并进去，回给我第几号之后别的设备改过的图形。
 * 4. 把它们并进画布（规则在 model.ts 的 incomingWins）：
 *    同一个图形两边都改了，版本号高的赢。
 *
 * 这个文件不直接碰画板，画通过 SceneAdapter 接进来，方便单独测试。
 * 接口里“图片”那部分是以前留下的，画板上没有图片，用不上。
 */

/** 同步只关心图形的这几个字段，其余原样传递。 */
export interface SyncElement {
  id: string;
  type: string;
  version: number;
  versionNonce: number;
  isDeleted: boolean;
  fileId?: string | null;
}

export interface SyncFile {
  id: string;
  mimeType: string;
  dataURL: string;
  created: number;
}

/** 画布要提供的四件事。 */
export interface SceneAdapter {
  /** 所有图形，包括已删除（标了 isDeleted）的。 */
  getElements(): readonly SyncElement[];
  /** 把服务器来的图形并进画布。 */
  applyRemote(remote: SyncElement[]): void;
  getFiles(): Record<string, SyncFile>;
  addFiles(files: SyncFile[]): void;
}

/** 要随画一起存下来的同步进度。 */
export interface SyncMeta {
  /** 对的是哪一份服务器数据。 */
  storeId: string | null;
  /** 同步到了服务器的第几号变动。 */
  serverRev: number;
  /** 每个图形，服务器已有的版本：id -> [version, versionNonce]。 */
  acked: Record<string, [number, number]>;
}

export type SyncStatus =
  /** 没填口令，不同步。 */
  | "off"
  | "syncing"
  | "synced"
  /** 连不上服务器，稍后自动重试。 */
  | "offline"
  /** 服务器不认这个口令。 */
  | "denied";

export interface SyncOptions {
  /** 同步服务的地址，页面和服务同源时留空。 */
  baseUrl?: string;
  getToken: () => string | null;
  scene: SceneAdapter;
  meta?: SyncMeta | null;
  onStatus?: (status: SyncStatus) => void;
  /** 多久主动问一次服务器有没有新东西。 */
  pollMs?: number;
  /** 本机有改动后，等多久再发。 */
  debounceMs?: number;
  fetch?: typeof fetch;
}

interface SyncResponse {
  storeId: string;
  rev: number;
  elements: SyncElement[];
  files: string[];
}

const emptyMeta = (): SyncMeta => ({ storeId: null, serverRev: 0, acked: {} });

const MAX_BACKOFF_MS = 30_000;

export class SyncEngine {
  private meta: SyncMeta;
  private status: SyncStatus = "off";
  private running: Promise<void> | null = null;
  private again = false;
  private started = false;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private changeTimer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private readonly pollMs: number;
  private readonly debounceMs: number;
  private readonly doFetch: typeof fetch;

  constructor(private readonly options: SyncOptions) {
    this.meta = options.meta ? structuredClone(options.meta) : emptyMeta();
    this.pollMs = options.pollMs ?? 4000;
    this.debounceMs = options.debounceMs ?? 1200;
    this.doFetch = options.fetch ?? ((...args) => fetch(...args));
  }

  getStatus(): SyncStatus {
    return this.status;
  }

  /** 同步进度，只留画布上还有的图形。随画一起存。 */
  getMeta(): SyncMeta {
    const present = new Set(this.options.scene.getElements().map((el) => el.id));
    const acked: SyncMeta["acked"] = {};
    for (const [id, key] of Object.entries(this.meta.acked)) {
      if (present.has(id)) {
        acked[id] = key;
      }
    }
    return { storeId: this.meta.storeId, serverRev: this.meta.serverRev, acked };
  }

  /**
   * 这个图形服务器是不是还不知道。
   * 存到本机时用：已删除的图形，服务器还不知道的要留着，否则“删了”传不出去。
   */
  isUnsynced = (element: SyncElement): boolean => {
    if (!this.options.getToken()) {
      return false;
    }
    const acked = this.meta.acked[element.id];
    return (
      !acked || acked[0] !== element.version || acked[1] !== element.versionNonce
    );
  };

  /** 开始同步：立刻对一次，之后定时对，回到前台和恢复联网时也对。 */
  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    if (typeof window !== "undefined") {
      window.addEventListener("online", this.onWake);
      document.addEventListener("visibilitychange", this.onWake);
    }
    void this.syncNow();
  }

  stop(): void {
    this.started = false;
    this.clearTimers();
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.onWake);
      document.removeEventListener("visibilitychange", this.onWake);
    }
  }

  /** 口令改了（填了、换了、清了）之后调用。 */
  tokenChanged(): void {
    this.failures = 0;
    if (!this.options.getToken()) {
      this.clearTimers();
      this.setStatus("off");
      return;
    }
    void this.syncNow();
  }

  /** 画布有改动时调用。会等一小会儿，把连续的改动攒成一次。 */
  notifyLocalChange(): void {
    if (!this.started || this.changeTimer || !this.options.getToken()) {
      return;
    }
    this.changeTimer = setTimeout(() => {
      this.changeTimer = null;
      if (this.dirtyElements().length > 0) {
        void this.syncNow();
      }
    }, this.debounceMs);
  }

  /** 现在就对一次。已经在对的话，等它结束后再对一次。 */
  syncNow(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.loop().finally(() => {
      this.running = null;
      this.schedulePoll();
    });
    return this.running;
  }

  // -------------------------------------------------------------------------

  private onWake = (): void => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      return;
    }
    this.failures = 0;
    void this.syncNow();
  };

  private clearTimers(): void {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.changeTimer) {
      clearTimeout(this.changeTimer);
      this.changeTimer = null;
    }
  }

  private schedulePoll(): void {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
    if (!this.started || this.status === "off" || this.status === "denied") {
      return;
    }
    // 连不上时越等越久，最多半分钟一次。
    const delay =
      this.status === "offline"
        ? Math.min(this.pollMs * 2 ** Math.min(this.failures, 6), MAX_BACKOFF_MS)
        : this.pollMs;
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        return; // 在后台就不问了，回到前台时 onWake 会再对
      }
      void this.syncNow();
    }, delay);
  }

  private setStatus(status: SyncStatus): void {
    if (this.status !== status) {
      this.status = status;
      this.options.onStatus?.(status);
    }
  }

  private dirtyElements(): SyncElement[] {
    const acked = this.meta.acked;
    return this.options.scene.getElements().filter((element) => {
      const known = acked[element.id];
      return (
        !known ||
        known[0] !== element.version ||
        known[1] !== element.versionNonce
      );
    });
  }

  private async loop(): Promise<void> {
    // 对完一轮后如果又有新的改动（或者换了服务器数据要重对），接着再对，最多连着几轮。
    for (let round = 0; round < 5; round++) {
      this.again = false;
      const token = this.options.getToken();
      if (!token) {
        this.setStatus("off");
        return;
      }
      if (this.status !== "synced") {
        this.setStatus("syncing");
      }
      let more: boolean;
      try {
        more = await this.round(token);
      } catch (error) {
        if (error instanceof DeniedError) {
          this.setStatus("denied");
        } else {
          this.failures += 1;
          this.setStatus("offline");
        }
        return;
      }
      this.failures = 0;
      if (!more && !this.again) {
        break;
      }
    }
    this.setStatus("synced");
  }

  /** 一轮同步。返回 true 表示应该马上再来一轮。 */
  private async round(token: string): Promise<boolean> {
    const { scene } = this.options;
    const sent = this.dirtyElements();
    // 先把要发的版本记下来。请求在路上的时候画布可能又变了，
    // 等回来时不能拿“现在的版本”当成“服务器收下的版本”。
    const sentKeys = sent.map(
      (element) => [element.id, element.version, element.versionNonce] as const,
    );
    const response = await this.request<SyncResponse>(token, "POST", "/api/sync", {
      storeId: this.meta.storeId,
      since: this.meta.serverRev,
      elements: sent,
    });

    // 服务器那边换了一份数据（比如换了数据目录）：之前记的进度作废。
    // 这时服务器是按“从头开始”回的，本机没发过的图形下一轮会整份发上去，不会丢。
    const storeChanged =
      this.meta.storeId !== null && this.meta.storeId !== response.storeId;
    if (storeChanged) {
      this.meta = emptyMeta();
    }
    this.meta.storeId = response.storeId;
    this.meta.serverRev = response.rev;

    // 发出去、服务器又没把自己的版本还回来的，就是它收下了。
    const returned = new Set(response.elements.map((element) => element.id));
    for (const [id, version, versionNonce] of sentKeys) {
      if (!returned.has(id)) {
        this.meta.acked[id] = [version, versionNonce];
      }
    }
    for (const element of response.elements) {
      this.meta.acked[element.id] = [element.version, element.versionNonce];
    }
    if (response.elements.length > 0) {
      scene.applyRemote(response.elements);
    }

    await this.syncFiles(token, new Set(response.files));

    return storeChanged;
  }

  /** 图片：画布上用到的，本机没有就取，服务器没有就传。 */
  private async syncFiles(token: string, onServer: Set<string>): Promise<void> {
    const { scene } = this.options;
    const needed = new Set<string>();
    for (const element of scene.getElements()) {
      if (!element.isDeleted && element.fileId) {
        needed.add(element.fileId);
      }
    }
    const local = scene.getFiles();
    for (const id of needed) {
      const file = local[id];
      if (file && !onServer.has(id)) {
        await this.request(token, "PUT", `/api/files/${encodeURIComponent(id)}`, {
          id: file.id,
          mimeType: file.mimeType,
          dataURL: file.dataURL,
          created: file.created,
        });
      } else if (!file && onServer.has(id)) {
        const fetched = await this.request<SyncFile>(
          token,
          "GET",
          `/api/files/${encodeURIComponent(id)}`,
        );
        scene.addFiles([fetched]);
      }
    }
  }

  private async request<T>(
    token: string,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const response = await this.doFetch(`${this.options.baseUrl ?? ""}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
    });
    if (response.status === 401 || response.status === 429) {
      throw new DeniedError();
    }
    if (!response.ok) {
      throw new Error(`同步服务返回 ${response.status}`);
    }
    return (await response.json()) as T;
  }
}

class DeniedError extends Error {}

/** 这个地址后面有没有同步服务。只放静态文件的服务器上没有，那就不显示同步的入口。 */
export async function hasSyncService(
  baseUrl = "",
  doFetch: typeof fetch = (...args) => fetch(...args),
): Promise<boolean> {
  try {
    const response = await doFetch(`${baseUrl}/api/info`, { cache: "no-store" });
    if (!response.ok) {
      return false;
    }
    const info = (await response.json()) as { service?: string };
    return info.service === "excalidraw-ipad-sync";
  } catch {
    return false;
  }
}

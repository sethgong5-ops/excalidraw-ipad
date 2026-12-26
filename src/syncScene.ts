/**
 * 把 Excalidraw 接到同步上：告诉同步“画布上有什么”，以及“怎么把别处的改动并进来”。
 */
import {
  CaptureUpdateAction,
  reconcileElements,
  restoreElements,
} from "@excalidraw/excalidraw";
import type {
  BinaryFileData,
  ExcalidrawImperativeAPI,
} from "@excalidraw/excalidraw/types";

import type { SceneAdapter, SyncElement, SyncFile } from "./sync";

type LocalElements = Parameters<typeof reconcileElements>[0];
type RemoteElements = Parameters<typeof reconcileElements>[1];

export function excalidrawScene(
  getApi: () => ExcalidrawImperativeAPI | null,
): SceneAdapter {
  return {
    getElements() {
      return (getApi()?.getSceneElementsIncludingDeleted() ??
        []) as unknown as readonly SyncElement[];
    },

    applyRemote(remote) {
      const api = getApi();
      if (!api) {
        return;
      }
      const local = api.getSceneElementsIncludingDeleted() as LocalElements;
      // 合并用的是 Excalidraw 自己的规则，和它多人协作时用的是同一个函数：
      // 同一个图形两边都有，版本号高的留下；正在拖着改的那个图形先不动。
      const merged = reconcileElements(
        local,
        restoreElements(remote as never, null) as unknown as RemoteElements,
        api.getAppState(),
      );
      api.updateScene({
        elements: merged,
        // 别处来的改动不进本机的撤销记录：撤销只撤自己画的。
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    },

    getFiles() {
      return (getApi()?.getFiles() ?? {}) as unknown as Record<string, SyncFile>;
    },

    addFiles(files) {
      getApi()?.addFiles(files as unknown as BinaryFileData[]);
    },
  };
}

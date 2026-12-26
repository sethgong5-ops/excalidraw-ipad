/**
 * 按设备定起始状态。
 *
 * 手指只管平移缩放、笔管画和选，这套分工只在“笔模式”下生效。
 * 而 Excalidraw 要等笔第一次碰到画布才打开笔模式，在那之前手指还是原版的行为：
 * 用选择工具时拖动是框选，想平移得先换成抓手工具。
 *
 * 在 iPad 上不等这一下：一打开就是笔模式。这样手指一滑就是平移，不用在抓手和选择之间切换。
 */
import type { AppState } from "@excalidraw/excalidraw/types";

import type { SavedScene } from "./storage";

interface NavigatorLike {
  platform?: string;
  userAgent?: string;
  maxTouchPoints?: number;
}

/**
 * 是不是 iPad。
 * iPadOS 的 Safari 默认把自己报成 Mac（platform 是 MacIntel），
 * 区别在于它有触摸屏，Mac 没有。
 */
export function isIPad(nav: NavigatorLike = navigator): boolean {
  const platform = nav.platform ?? "";
  return (
    /iPad/.test(platform) ||
    /iPad/.test(nav.userAgent ?? "") ||
    (platform === "MacIntel" && (nav.maxTouchPoints ?? 0) > 1)
  );
}

type InitialScene = Partial<Omit<SavedScene, "appState">> & {
  appState?: Partial<AppState>;
};

/**
 * 给读回来的画补上这台设备的默认状态。
 *
 * 只在“从没进过笔模式”时补（penDetected 还是假）。
 * 进过之后，笔模式开还是关就按上次留下的来：
 * 没有笔、想用手指画的人，在工具栏上把笔模式关掉一次，以后都是关的。
 */
export function withDeviceDefaults(
  saved: SavedScene | null,
  device: { iPad: boolean } = { iPad: isIPad() },
): InitialScene | null {
  if (!device.iPad || saved?.appState?.penDetected) {
    return saved;
  }
  return {
    ...(saved ?? {}),
    appState: {
      ...saved?.appState,
      penMode: true,
      // 让工具栏上出现笔模式的开关
      penDetected: true,
      // Excalidraw 第一次认出笔时会把笔迹设成随压力变粗细，这里保持一致
      currentItemStrokeVariability: "variable",
    },
  };
}

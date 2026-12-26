/**
 * 右上角的同步入口：一个显示当前状态的小按钮，点开可以填或清掉访问口令。
 */
import { useState, useSyncExternalStore } from "react";

import type { SyncStatus } from "./sync";

export interface SyncView {
  /** 这个地址后面有没有同步服务。没有的话整个入口都不显示。 */
  available: boolean;
  hasToken: boolean;
  status: SyncStatus;
}

export interface SyncControls {
  subscribe(listener: () => void): () => void;
  getView(): SyncView;
  /** 填 null 是关掉同步。 */
  setToken(token: string | null): void;
}

const LABEL: Record<SyncStatus, string> = {
  off: "同步未开",
  syncing: "同步中…",
  synced: "已同步",
  offline: "离线，稍后重试",
  denied: "口令不对",
};

const DOT: Record<SyncStatus, string> = {
  off: "var(--color-gray-40, #adb5bd)",
  syncing: "var(--color-primary, #6965db)",
  synced: "var(--color-success, #2f9e44)",
  offline: "var(--color-warning, #f08c00)",
  denied: "var(--color-danger, #e03131)",
};

const pill: React.CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 6,
  height: "2.25rem",
  padding: "0 0.75rem",
  border: "none",
  borderRadius: "var(--border-radius-lg, 12px)",
  background: "var(--island-bg-color, #fff)",
  boxShadow: "var(--shadow-island, 0 0 0 1px rgba(0,0,0,.08))",
  color: "var(--text-primary-color, #1b1b1f)",
  font: "inherit",
  fontSize: 13,
  cursor: "pointer",
  pointerEvents: "auto",
  whiteSpace: "nowrap",
};

const button: React.CSSProperties = {
  height: "2.25rem",
  padding: "0 1rem",
  borderRadius: "var(--border-radius-lg, 12px)",
  border: "1px solid var(--default-border-color, #dee2e6)",
  background: "transparent",
  color: "inherit",
  font: "inherit",
  fontSize: 14,
  cursor: "pointer",
};

export function SyncBadge({ controls }: { controls: SyncControls }) {
  const view = useSyncExternalStore(controls.subscribe, controls.getView);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");

  if (!view.available && !view.hasToken) {
    return null;
  }

  const close = () => {
    setOpen(false);
    setDraft("");
  };

  return (
    <>
      <button
        type="button"
        style={pill}
        data-testid="sync-badge"
        onClick={() => setOpen(true)}
      >
        <span
          aria-hidden
          style={{
            width: 8,
            height: 8,
            borderRadius: "50%",
            background: DOT[view.status],
          }}
        />
        {LABEL[view.status]}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="同步"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 1000,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "rgba(0,0,0,0.3)",
            pointerEvents: "auto",
          }}
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              close();
            }
          }}
        >
          <form
            style={{
              width: "min(26rem, calc(100vw - 2rem))",
              padding: "1.25rem",
              borderRadius: "var(--border-radius-lg, 12px)",
              background: "var(--island-bg-color, #fff)",
              color: "var(--text-primary-color, #1b1b1f)",
              boxShadow: "0 8px 32px rgba(0,0,0,0.25)",
              fontSize: 14,
              lineHeight: 1.6,
            }}
            onSubmit={(event) => {
              event.preventDefault();
              const token = draft.trim();
              if (token) {
                controls.setToken(token);
                close();
              }
            }}
          >
            <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 8 }}>
              同步
            </div>
            <p style={{ margin: "0 0 12px" }}>
              {view.hasToken
                ? `现在：${LABEL[view.status]}。画会和你服务器上的那一份自动对齐。`
                : "填上你服务器的访问口令，这台设备上的画就会和服务器上的那一份合在一起，之后自动同步。两边已有的画都会保留。"}
            </p>
            <input
              type="password"
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder={view.hasToken ? "换一个口令" : "访问口令"}
              aria-label="访问口令"
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              style={{
                width: "100%",
                boxSizing: "border-box",
                height: "2.5rem",
                padding: "0 0.75rem",
                marginBottom: 12,
                borderRadius: 8,
                border: "1px solid var(--default-border-color, #dee2e6)",
                background: "var(--input-bg-color, #fff)",
                color: "inherit",
                font: "inherit",
                fontSize: 16, // 小于 16 的话 iOS 会在聚焦时放大整个页面
              }}
            />
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
              {view.hasToken && (
                <button
                  type="button"
                  style={{ ...button, marginRight: "auto", color: "var(--color-danger, #e03131)" }}
                  onClick={() => {
                    controls.setToken(null);
                    close();
                  }}
                >
                  关掉同步
                </button>
              )}
              <button type="button" style={button} onClick={close}>
                取消
              </button>
              <button
                type="submit"
                disabled={!draft.trim()}
                style={{
                  ...button,
                  border: "none",
                  background: "var(--color-primary, #6965db)",
                  color: "#fff",
                  opacity: draft.trim() ? 1 : 0.5,
                }}
              >
                保存
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}

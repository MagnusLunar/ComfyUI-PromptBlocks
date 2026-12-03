/**
 * ComfyUI-PromptBlocks 交互界面（仅依赖 DOM 与 model.js，不 import ComfyUI）。
 *
 * 接口：createEditor(root, { onChange, translate, search, lookup, storage })
 */

import {
  analyzeCleanup,
  canWeight,
  CATEGORIES,
  CATEGORY_KEY_SET,
  countWords,
  detectWarnings,
  duplicates,
  formatWeight,
  hasChinese,
  nextBlockId,
  normalize,
  normalizeCatKey,
  normalizeEn,
  parse,
  parseWeightedSpans,
  roundWeight,
  serialize,
  shouldBeSentence,
  unwrapWholeWeight,
  weightRange,
} from "./model.js";

const STYLE_ID = "pb-editor-styles-v1";
const MAX_HISTORY = 100;
const WEIGHT_MIN = -3;
const WEIGHT_MAX = 3;

function injectStyles() {
  if (typeof document === "undefined") return;
  if (document.getElementById(STYLE_ID)) return;

  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.pb-root {
  --pb-bg: var(--comfy-menu-bg, #1c1d22);
  --pb-surface: var(--comfy-input-bg, #141519);
  --pb-card: #24262e;
  --pb-card-hover: #2c2f3a;
  --pb-text: var(--input-text, #e6e7ec);
  --pb-muted: var(--descrip-text, #969ba8);
  --pb-border: var(--border-color, #333642);
  --pb-accent: var(--primary-bg, #3b82f6);
  --pb-accent-soft: rgba(59, 130, 246, 0.22);
  --pb-warn-bg: #3b2f12;
  --pb-warn-border: #b5861a;
  --pb-warn-text: #fde68a;
  --pb-danger: #ef4444;
  --pb-weight-pos: #f59e0b;
  --pb-weight-neg: #60a5fa;

  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 240px;
  box-sizing: border-box;
  color-scheme: dark;
  background: var(--pb-bg);
  color: var(--pb-text);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
  font-size: 13px;
  line-height: 1.4;
  border-radius: 6px;
  overflow: hidden;
  user-select: none;
}

.pb-root * {
  box-sizing: border-box;
}

/* 1. 新草稿黄条 */
.pb-banner {
  display: none;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  background: var(--pb-warn-bg);
  border-bottom: 1px solid var(--pb-warn-border);
  color: var(--pb-warn-text);
  font-size: 12px;
  flex-shrink: 0;
}
.pb-banner.pb-show {
  display: flex;
}
.pb-banner-btn {
  padding: 3px 10px;
  border: 1px solid var(--pb-warn-border);
  border-radius: 4px;
  background: #5c4514;
  color: #fff7d6;
  cursor: pointer;
  font-size: 12px;
  white-space: nowrap;
}
.pb-banner-btn:hover {
  background: #785a19;
}

/* 2. 最终提示词文本框 */
.pb-output-area {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 8px 10px 6px;
  border-bottom: 1px solid var(--pb-border);
  flex-shrink: 0;
}
.pb-output-text {
  width: 100%;
  min-height: 76px;
  max-height: 180px;
  resize: vertical;
  padding: 7px 9px;
  background: var(--pb-surface);
  color: var(--pb-text);
  border: 1px solid var(--pb-border);
  border-radius: 5px;
  font-family: ui-monospace, SFMono-Regular, Consolas, "Microsoft YaHei", monospace;
  font-size: 12px;
  line-height: 1.45;
  outline: none;
  user-select: text;
}
.pb-output-text:focus {
  border-color: var(--pb-accent);
}
.pb-status-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 18px;
  font-size: 11px;
  color: var(--pb-muted);
}
.pb-notice {
  color: #93c5fd;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pb-notice.pb-notice-warn {
  color: var(--pb-warn-text);
}
.pb-notice.pb-notice-err {
  color: #fca5a5;
}
.pb-dup-bar {
  display: none;
  padding: 4px 8px;
  border-radius: 4px;
  background: rgba(181, 134, 26, 0.16);
  border: 1px solid rgba(181, 134, 26, 0.45);
  color: var(--pb-warn-text);
  font-size: 11px;
  line-height: 1.35;
}
.pb-dup-bar.pb-show {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.pb-dup-dedup-btn {
  padding: 1px 7px;
  background: rgba(181, 134, 26, 0.25);
  color: #fde68a;
  border: 1px solid rgba(245, 158, 11, 0.55);
  border-radius: 3px;
  font-size: 11px;
  line-height: 1.3;
  cursor: pointer;
}
.pb-dup-dedup-btn:hover {
  background: rgba(245, 158, 11, 0.35);
}

/* 3. 工具条 */
.pb-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  border-bottom: 1px solid var(--pb-border);
  background: rgba(255, 255, 255, 0.02);
  flex-shrink: 0;
}
.pb-cleanup-bar {
  display: none;
  flex: 1 0 100%;
  font-size: 11px;
  line-height: 1.35;
  color: var(--pb-muted);
  cursor: help;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pb-cleanup-bar.pb-show {
  display: block;
}
.pb-btn-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}
.pb-btn {
  padding: 4px 9px;
  background: var(--pb-card);
  color: var(--pb-text);
  border: 1px solid var(--pb-border);
  border-radius: 4px;
  font-size: 12px;
  cursor: pointer;
  line-height: 1.3;
  white-space: nowrap;
}
.pb-btn:hover:not(:disabled) {
  background: var(--pb-card-hover);
  border-color: #4b5063;
}
.pb-btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}
.pb-btn-primary {
  background: #254880;
  border-color: #3b6fc2;
}
.pb-btn-primary:hover:not(:disabled) {
  background: #2f5aa0;
}
.pb-btn-clean-off {
  color: #f87171;
  border-color: rgba(239, 68, 68, 0.65);
  background: rgba(239, 68, 68, 0.14);
}
.pb-btn-clean-off:hover:not(:disabled) {
  background: rgba(239, 68, 68, 0.24);
  border-color: #ef4444;
}
.pb-btn-lock-on {
  color: #fde68a;
  border-color: rgba(245, 158, 11, 0.65);
  background: rgba(181, 134, 26, 0.24);
}
.pb-btn-lock-on:hover:not(:disabled) {
  background: rgba(245, 158, 11, 0.34);
  border-color: #f59e0b;
}

.pb-add-wrap {
  position: relative;
  flex: 1 1 220px;
  min-width: 170px;
}
.pb-add-input {
  width: 100%;
  padding: 5px 9px;
  background: var(--pb-surface);
  color: var(--pb-text);
  border: 1px solid var(--pb-border);
  border-radius: 4px;
  font-size: 12px;
  outline: none;
  user-select: text;
}
.pb-add-input:focus {
  border-color: var(--pb-accent);
}
.pb-dropdown {
  display: none;
  position: absolute;
  top: calc(100% + 3px);
  left: 0;
  right: 0;
  max-height: 240px;
  overflow-y: auto;
  background: #1b1d24;
  border: 1px solid #45495a;
  border-radius: 5px;
  box-shadow: 0 8px 22px rgba(0, 0, 0, 0.55);
  z-index: 40;
}
.pb-dropdown.pb-show {
  display: block;
}
.pb-dd-item {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 9px;
  cursor: pointer;
  border-bottom: 1px solid rgba(255, 255, 255, 0.04);
}
.pb-dd-item:last-child {
  border-bottom: none;
}
.pb-dd-item:hover,
.pb-dd-item.pb-dd-active {
  background: var(--pb-accent-soft);
}
.pb-dd-zh {
  color: var(--pb-text);
  font-size: 12px;
}
.pb-dd-en {
  color: var(--pb-muted);
  font-size: 11px;
  font-family: ui-monospace, Consolas, monospace;
}

/* 4. 内容滚动区 */
.pb-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 8px 10px 28px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.pb-section-head {
  font-size: 11px;
  color: var(--pb-muted);
  margin-bottom: 6px;
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.pb-empty-hint {
  color: #6b7280;
  font-size: 12px;
  padding: 6px 2px;
}

/* 标签区 */
.pb-tags-list {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 7px 6px;
}
.pb-tag-item {
  display: inline-flex;
  flex-direction: column;
  align-items: flex-start;
  max-width: 100%;
  position: relative;
  border-radius: 5px;
  transition: opacity 0.12s;
}
.pb-tag-item.pb-dragging {
  opacity: 0.35;
}
.pb-tag-item.pb-drop-before::before {
  content: "";
  position: absolute;
  left: -4px;
  top: 2px;
  bottom: 2px;
  width: 2px;
  background: var(--pb-accent);
  border-radius: 2px;
}
.pb-tag-item.pb-drop-after::after {
  content: "";
  position: absolute;
  right: -4px;
  top: 2px;
  bottom: 2px;
  width: 2px;
  background: var(--pb-accent);
  border-radius: 2px;
}

.pb-tag-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 6px 3px 8px;
  background: var(--pb-card);
  border: 1px solid var(--pb-border);
  border-radius: 4px;
  cursor: grab;
  max-width: 100%;
}
.pb-tag-pill:hover {
  background: var(--pb-card-hover);
  border-color: #4f5568;
}
.pb-tag-item.pb-weighted .pb-tag-pill {
  border-color: rgba(245, 158, 11, 0.65);
}
.pb-tag-item.pb-weighted-neg .pb-tag-pill {
  border-color: rgba(96, 165, 250, 0.65);
}
${CATEGORIES.map((c) => `.pb-cat-${c.key} { --pb-cat: ${c.color}; }`).join("\n")}
.pb-tag-item[class*="pb-cat-"] .pb-tag-pill {
  background: color-mix(in srgb, var(--pb-cat) 16%, var(--pb-card));
  box-shadow: inset 3px 0 0 var(--pb-cat);
}
.pb-tag-item[class*="pb-cat-"] .pb-tag-pill:hover {
  background: color-mix(in srgb, var(--pb-cat) 24%, var(--pb-card));
}
.pb-tag-item.pb-off .pb-tag-pill {
  opacity: 0.45;
  text-decoration: line-through;
  background: #1a1b20;
  box-shadow: none;
}
.pb-tag-item.pb-off .pb-tag-zh {
  opacity: 0.4;
  text-decoration: line-through;
}

.pb-tag-en {
  font-size: 12.5px;
  color: var(--pb-text);
  word-break: break-word;
}
.pb-weight-badge {
  font-size: 10.5px;
  font-weight: 600;
  padding: 0 4px;
  border-radius: 3px;
  background: rgba(245, 158, 11, 0.22);
  color: var(--pb-weight-pos);
  font-family: ui-monospace, Consolas, monospace;
}
.pb-weighted-neg .pb-weight-badge {
  background: rgba(96, 165, 250, 0.22);
  color: var(--pb-weight-neg);
}
.pb-state-badge {
  font-size: 10px;
  padding: 0 4px;
  border-radius: 3px;
  background: rgba(59, 130, 246, 0.2);
  color: #93c5fd;
  white-space: nowrap;
}
.pb-state-badge.pb-badge-untrans {
  background: rgba(239, 68, 68, 0.2);
  color: #fca5a5;
}
.pb-state-badge.pb-badge-pending {
  background: rgba(245, 158, 11, 0.2);
  color: #fde68a;
}
.pb-del-btn {
  border: none;
  background: transparent;
  color: var(--pb-muted);
  cursor: pointer;
  padding: 0 2px;
  font-size: 13px;
  line-height: 1;
  border-radius: 3px;
}
.pb-del-btn:hover {
  color: #fca5a5;
  background: rgba(239, 68, 68, 0.18);
}
.pb-tag-zh {
  font-size: 11px;
  color: var(--pb-muted);
  padding: 1px 4px 0;
  min-height: 15px;
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pb-inline-edit {
  min-width: 80px;
  max-width: 100%;
  padding: 2px 5px;
  background: var(--pb-surface);
  color: var(--pb-text);
  border: 1px solid var(--pb-accent);
  border-radius: 3px;
  font-size: 12.5px;
  font-family: inherit;
  outline: none;
  user-select: text;
}

/* 句子区 */
.pb-sentences-list {
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.pb-sent-item {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 7px 9px;
  background: var(--pb-card);
  border: 1px solid var(--pb-border);
  border-radius: 5px;
  box-shadow: inset 3px 0 0 #d4d4d8;
  transition: opacity 0.12s;
}
.pb-sent-item:hover {
  background: var(--pb-card-hover);
  border-color: #4f5568;
}
.pb-sent-item.pb-weighted {
  border-color: rgba(245, 158, 11, 0.65);
}
.pb-sent-item.pb-weighted-neg {
  border-color: rgba(96, 165, 250, 0.65);
}
.pb-sent-item.pb-off {
  opacity: 0.45;
  background: #1a1b20;
  box-shadow: none;
}
.pb-sent-item.pb-off .pb-sent-en,
.pb-sent-item.pb-off .pb-sent-zh {
  text-decoration: line-through;
}
.pb-sent-item.pb-dragging {
  opacity: 0.35;
}
.pb-sent-item.pb-drop-before::before {
  content: "";
  position: absolute;
  left: 2px;
  right: 2px;
  top: -4px;
  height: 2px;
  background: var(--pb-accent);
  border-radius: 2px;
}
.pb-sent-item.pb-drop-after::after {
  content: "";
  position: absolute;
  left: 2px;
  right: 2px;
  bottom: -4px;
  height: 2px;
  background: var(--pb-accent);
  border-radius: 2px;
}
.pb-drag-handle {
  color: #6b7280;
  cursor: grab;
  font-size: 13px;
  padding: 1px 2px;
  line-height: 1.3;
  flex-shrink: 0;
  user-select: none;
}
.pb-drag-handle:hover {
  color: var(--pb-text);
}
.pb-sent-content {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.pb-sent-en {
  font-size: 12.5px;
  color: var(--pb-text);
  line-height: 1.5;
  word-break: break-word;
  user-select: text;
  cursor: text;
}
.pb-sent-zh {
  font-size: 11.5px;
  color: var(--pb-muted);
  line-height: 1.4;
  word-break: break-word;
}
.pb-sent-meta {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.pb-wspan {
  display: inline;
  padding: 0 3px;
  border-radius: 3px;
  background: rgba(245, 158, 11, 0.22);
  border: 1px solid rgba(245, 158, 11, 0.45);
  color: #fde68a;
  cursor: pointer;
}
.pb-wspan.pb-wspan-neg {
  background: rgba(96, 165, 250, 0.22);
  border-color: rgba(96, 165, 250, 0.45);
  color: #bfdbfe;
}
.pb-wspan-num {
  display: inline-block;
  margin-left: 3px;
  font-size: 10px;
  font-weight: 600;
  opacity: 0.9;
  font-family: ui-monospace, Consolas, monospace;
  user-select: none;
}
.pb-sent-edit {
  width: 100%;
  min-height: 44px;
  padding: 4px 6px;
  background: var(--pb-surface);
  color: var(--pb-text);
  border: 1px solid var(--pb-accent);
  border-radius: 4px;
  font-size: 12.5px;
  font-family: inherit;
  resize: vertical;
  outline: none;
  user-select: text;
}

/* 5. 浮动操作条 */
.pb-popover {
  display: none;
  position: absolute;
  top: 0;
  left: 0;
  z-index: 60;
  flex-direction: column;
  gap: 3px;
  padding: 4px 6px;
  background: #171920;
  border: 1px solid #4c5166;
  border-radius: 6px;
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.65);
  white-space: nowrap;
}
.pb-popover.pb-show {
  display: flex;
}
.pb-pop-row {
  display: flex;
  align-items: center;
  gap: 4px;
}
.pb-pop-btn {
  padding: 2px 6px;
  background: #272a35;
  color: var(--pb-text);
  border: 1px solid #3f4354;
  border-radius: 3px;
  font-size: 11.5px;
  cursor: pointer;
  line-height: 1.3;
}
.pb-pop-btn:hover:not(:disabled) {
  background: #353949;
}
.pb-pop-btn:disabled {
  opacity: 0.38;
  cursor: not-allowed;
}
.pb-pop-num {
  width: 52px;
  padding: 2px 4px;
  background: var(--pb-surface);
  color: var(--pb-text);
  border: 1px solid #45495c;
  border-radius: 3px;
  font-size: 11.5px;
  text-align: center;
  font-family: ui-monospace, Consolas, monospace;
  outline: none;
  user-select: text;
  -moz-appearance: textfield;
  appearance: textfield;
}
.pb-pop-num::-webkit-outer-spin-button,
.pb-pop-num::-webkit-inner-spin-button {
  -webkit-appearance: none;
  margin: 0;
}
.pb-pop-num:disabled {
  opacity: 0.4;
}
.pb-pop-reason {
  display: none;
  font-size: 11px;
  color: var(--pb-warn-text);
  white-space: normal;
  max-width: 280px;
}
.pb-pop-reason.pb-show {
  display: block;
}

/* 6. 右键改译名弹出框 */
.pb-rename-pop {
  display: none;
  position: absolute;
  top: 0;
  left: 0;
  z-index: 70;
  width: 240px;
  flex-direction: column;
  gap: 5px;
  padding: 7px 8px;
  background: #171920;
  border: 1px solid #4c5166;
  border-radius: 6px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.7);
}
.pb-rename-pop.pb-show {
  display: flex;
}
.pb-rename-title {
  font-size: 11px;
  color: var(--pb-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pb-rename-input {
  width: 100%;
  padding: 4px 7px;
  background: var(--pb-surface);
  color: var(--pb-text);
  border: 1px solid var(--pb-accent);
  border-radius: 4px;
  font-size: 12px;
  font-family: inherit;
  outline: none;
  user-select: text;
}
.pb-rename-hint {
  font-size: 10.5px;
  color: #7c8396;
}
.pb-rename-cats {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  padding-top: 2px;
}
.pb-cat-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 6px;
  border-radius: 4px;
  border: 1px solid var(--pb-border);
  background: var(--pb-surface);
  color: var(--pb-text);
  font-size: 11px;
  cursor: pointer;
}
.pb-cat-btn:hover {
  border-color: #6b7280;
  background: var(--pb-card-hover);
}
.pb-cat-btn.pb-active {
  border-color: var(--pb-accent);
  background: rgba(96, 165, 250, 0.18);
  font-weight: 600;
}
.pb-cat-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
}
.pb-legend-bar {
  display: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 5px 10px;
  border-bottom: 1px solid var(--pb-border);
  background: var(--pb-surface);
  flex-shrink: 0;
}
.pb-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: rgba(255, 255, 255, 0.04);
  color: var(--pb-muted);
  font-size: 11px;
  cursor: pointer;
  user-select: none;
}
.pb-legend-item:hover {
  color: var(--pb-text);
  background: rgba(255, 255, 255, 0.08);
}
.pb-legend-item.pb-active {
  color: var(--pb-text);
  border-color: var(--pb-accent);
  background: rgba(96, 165, 250, 0.18);
}
.pb-focus-cat .pb-tag-item,
.pb-focus-cat .pb-sent-item {
  opacity: 0.3;
  transition: opacity 0.12s;
}
${CATEGORIES.map((c) => `.pb-focus-cat[data-focus="${c.key}"] .pb-tag-item.pb-cat-${c.key} { opacity: 1; }`).join("\n")}
.pb-focus-cat[data-focus="sentence"] .pb-sent-item {
  opacity: 1;
}
`;
  document.head.appendChild(style);
}

function cloneBlocks(blocks) {
  return (blocks || []).map((b) => ({
    id: b.id || nextBlockId(),
    kind: b.kind === "sentence" ? "sentence" : "tag",
    en: String(b.en ?? ""),
    zh: String(b.zh ?? ""),
    w: roundWeight(b.w ?? 1),
    off: Boolean(b.off),
    translating: Boolean(b.translating),
    untranslated: Boolean(b.untranslated),
  }));
}

function stripTransient(blocks) {
  return (blocks || []).map((b) => ({
    id: b.id || nextBlockId(),
    kind: b.kind === "sentence" ? "sentence" : "tag",
    en: String(b.en ?? ""),
    zh: String(b.zh ?? ""),
    w: roundWeight(b.w ?? 1),
    off: Boolean(b.off),
    ...(b.untranslated ? { untranslated: true } : {}),
  }));
}

function clampWeight(val) {
  const n = roundWeight(val);
  return Math.max(WEIGHT_MIN, Math.min(WEIGHT_MAX, n));
}

function copyToClipboard(text) {
  if (typeof navigator !== "undefined" && navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
  }
  return Promise.resolve(fallbackCopy(text));
}

function fallbackCopy(text) {
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
  } catch {
    // ignore
  }
}

/**
 * 创建提示词积木编辑器。
 * @param {HTMLElement} root 挂载容器
 * @param {object} opts { onChange, translate, search, lookup, lookupZh, rename, hasAnnotateNode, storage }
 */
export function createEditor(root, opts = {}) {
  injectStyles();

  const onChangeCb = typeof opts.onChange === "function" ? opts.onChange : () => {};
  const translateFn = typeof opts.translate === "function" ? opts.translate : null;
  const searchFn = typeof opts.search === "function" ? opts.search : null;
  const rawLookupFn = typeof opts.lookup === "function" ? opts.lookup : null;
  const lookupZhFn = typeof opts.lookupZh === "function" ? opts.lookupZh : null;
  const renameFn = typeof opts.rename === "function" ? opts.rename : null;
  const setCatFn = typeof opts.setCat === "function" ? opts.setCat : null;
  const hasAnnotateNodeFn = typeof opts.hasAnnotateNode === "function" ? opts.hasAnnotateNode : null;

  // 分类表（仅放内存，不写进 state）
  const catMap = new Map();
  const pendingCatKeys = new Set();
  let focusCat = "";
  let catRenderRaf = null;

  function mergeCategories(map) {
    if (!map || typeof map !== "object") return 0;
    let updated = 0;
    for (const [rawKey, rawCat] of Object.entries(map)) {
      const nk = normalizeCatKey(rawKey);
      if (!nk) continue;
      if (typeof rawCat === "string" && CATEGORY_KEY_SET.has(rawCat)) {
        if (catMap.get(nk) !== rawCat) {
          catMap.set(nk, rawCat);
          updated++;
        }
      }
    }
    return updated;
  }

  function scheduleCatRender() {
    if (destroyed || catRenderRaf !== null) return;
    const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (fn) => setTimeout(fn, 0);
    catRenderRaf = raf(() => {
      catRenderRaf = null;
      if (!destroyed) renderBlocks();
    });
  }

  const lookupFn = rawLookupFn
    ? async (texts) => {
        const res = await rawLookupFn(texts);
        if (!destroyed && res && res.categories && typeof res.categories === "object") {
          if (mergeCategories(res.categories) > 0) {
            scheduleCatRender();
          }
        }
        return res;
      }
    : null;

  function getBlockCat(block) {
    if (!block || block.kind === "sentence") return "";
    const nk = normalizeCatKey(block.en);
    return nk ? catMap.get(nk) || "" : "";
  }

  function lookupMissingCategories(blocks) {
    if (!lookupFn || !blocks || blocks.length === 0) return;
    const texts = [];
    const seen = new Set();
    for (const b of blocks) {
      if (!b || b.kind === "sentence" || hasChinese(b.en)) continue;
      const t = String(b.en || "").trim();
      const nk = normalizeCatKey(t);
      if (!t || !nk || catMap.has(nk) || pendingCatKeys.has(nk) || seen.has(nk)) continue;
      seen.add(nk);
      pendingCatKeys.add(nk);
      texts.push(t);
    }
    if (texts.length === 0) return;
    lookupFn(texts)
      .catch(() => {})
      .finally(() => {
        for (const nk of seen) pendingCatKeys.delete(nk);
      });
  }

  // 核心状态
  let state = {
    dirty: false,
    clean: true,
    lock: false,
    draft: "",
    pendingDraft: null,
    prevGroup: null,
    blocks: [],
    out: "",
  };

  let undoStack = [];
  let redoStack = [];
  let editingId = null;
  let textareaTimer = null;
  let pendingTranslated = null;
  let searchTimer = null;
  let searchGen = 0;
  let draftGen = 0;
  let noticeTimer = null;
  let isComposing = false;
  let renameComposing = false;
  let translatingZhBatch = false;
  let ddItems = [];
  let ddActiveIdx = -1;
  let destroyed = false;

  // 右键改译名弹出框状态
  let renameState = {
    visible: false,
    blockId: null,
    en: "",
  };

  // 浮动条状态
  // mode: "block" | "range"
  let popState = {
    visible: false,
    mode: "block",
    blockId: null,
    rangeStart: 0,
    rangeEnd: 0,
    anchorRect: null,
    hideTimer: null,
    hoveringPop: false,
    editingNum: false,
  };

  // 拖动排序状态 & 句子划选状态
  let dragState = null;
  let selectingInSentence = false;

  // ---------- 构建 DOM（全部使用 createElement + textContent，不拼 innerHTML） ----------
  root.textContent = "";
  const wrap = document.createElement("div");
  wrap.className = "pb-root";
  wrap.tabIndex = -1;
  wrap.style.outline = "none";

  // 1. 黄条
  const banner = document.createElement("div");
  banner.className = "pb-banner";
  const bannerText = document.createElement("span");
  bannerText.textContent = "插件出了新草稿，你改过的内容还留着";
  const bannerBtn = document.createElement("button");
  bannerBtn.type = "button";
  bannerBtn.className = "pb-banner-btn";
  bannerBtn.textContent = "载入新草稿";
  banner.appendChild(bannerText);
  banner.appendChild(bannerBtn);
  wrap.appendChild(banner);

  // 2. 最终提示词区
  const outArea = document.createElement("div");
  outArea.className = "pb-output-area";
  const outTextarea = document.createElement("textarea");
  outTextarea.className = "pb-output-text";
  outTextarea.placeholder = "最终提示词将显示在这里，可直接编辑（停手 0.6 秒后自动重新分块）";
  outTextarea.spellcheck = false;

  const dupBar = document.createElement("div");
  dupBar.className = "pb-dup-bar";

  const statusRow = document.createElement("div");
  statusRow.className = "pb-status-row";
  const countLabel = document.createElement("span");
  countLabel.textContent = "0 个标签 · 0 句";
  const noticeEl = document.createElement("span");
  noticeEl.className = "pb-notice";
  statusRow.appendChild(countLabel);
  statusRow.appendChild(noticeEl);

  outArea.appendChild(outTextarea);
  outArea.appendChild(dupBar);
  outArea.appendChild(statusRow);
  wrap.appendChild(outArea);

  // 3. 工具条
  const toolbar = document.createElement("div");
  toolbar.className = "pb-toolbar";
  const btnGroup = document.createElement("div");
  btnGroup.className = "pb-btn-group";

  function makeBtn(label, cls = "pb-btn") {
    const b = document.createElement("button");
    b.type = "button";
    b.className = cls;
    b.textContent = label;
    return b;
  }

  const btnTranslateAll = makeBtn("全局翻译", "pb-btn pb-btn-primary");
  btnTranslateAll.title =
    "一键翻译所有积木：英文积木补上中文对照，手打的中文积木译成英文。先查词库，查不到再用接入的文本编码器翻译，要排一个几秒的小任务。不点也行，出图时会自动翻。";
  const btnCopyAll = makeBtn("复制");
  btnCopyAll.title = "把最终提示词全文复制到剪贴板，也就是实际送去出图的那一段。";
  const btnResetDraft = makeBtn("恢复原稿");
  btnResetDraft.title = "丢掉你在积木里做的所有修改，回到插件送来的原始提示词。点错了可以按“撤销”找回来。";
  const btnClearAll = makeBtn("清空");
  btnClearAll.title = "删掉所有积木，最终提示词变成空的。要连点两次确认，点错了可以按“撤销”找回来。";
  const btnUndo = makeBtn("撤销");
  btnUndo.title = "撤销上一步（Ctrl+Z）。";
  const btnRedo = makeBtn("重做");
  btnRedo.title = "恢复刚撤销的那一步（Ctrl+Y 或 Ctrl+Shift+Z）。";
  btnUndo.disabled = true;
  btnRedo.disabled = true;
  const btnToggleClean = makeBtn("自动整理：开");
  btnToggleClean.title =
    "自动修正全角标点、多余的空格和逗号，删掉 <lora:…>、BREAK，把 ((词)) 换成 (词:1.21)。只改格式，不改词序。点一下关闭。";
  const btnToggleLock = makeBtn("📌 锁定：关");
  btnToggleLock.title = "开着时，上游换了新提示词也不载入，出图一直用积木里的内容";

  btnGroup.appendChild(btnTranslateAll);
  btnGroup.appendChild(btnCopyAll);
  btnGroup.appendChild(btnResetDraft);
  btnGroup.appendChild(btnClearAll);
  btnGroup.appendChild(btnUndo);
  btnGroup.appendChild(btnRedo);
  btnGroup.appendChild(btnToggleClean);
  btnGroup.appendChild(btnToggleLock);

  const addWrap = document.createElement("div");
  addWrap.className = "pb-add-wrap";
  const addInput = document.createElement("input");
  addInput.type = "text";
  addInput.className = "pb-add-input";
  addInput.placeholder = "输入中文或英文，回车添加";
  addInput.title =
    "英文直接加成积木；中文先查词库，查不到就标上“出图时翻译”，出图时自动译成英文。用逗号隔开可以一次加多个。";
  addInput.autocomplete = "off";
  const dropdown = document.createElement("div");
  dropdown.className = "pb-dropdown";
  addWrap.appendChild(addInput);
  addWrap.appendChild(dropdown);

  const cleanupBar = document.createElement("div");
  cleanupBar.className = "pb-cleanup-bar";

  toolbar.appendChild(btnGroup);
  toolbar.appendChild(addWrap);
  toolbar.appendChild(cleanupBar);
  wrap.appendChild(toolbar);

  // 3.5 分类图例条（工具条下方，无任何分类时隐藏）
  const legendBar = document.createElement("div");
  legendBar.className = "pb-legend-bar";
  wrap.appendChild(legendBar);

  // 4. 内容滚动区
  const body = document.createElement("div");
  body.className = "pb-body";

  const tagsSection = document.createElement("div");
  tagsSection.className = "pb-section";
  const tagsHead = document.createElement("div");
  tagsHead.className = "pb-section-head";
  const tagsTitle = document.createElement("span");
  tagsTitle.textContent = "标签";
  tagsHead.appendChild(tagsTitle);
  const tagsList = document.createElement("div");
  tagsList.className = "pb-tags-list";
  tagsSection.appendChild(tagsHead);
  tagsSection.appendChild(tagsList);

  const sentSection = document.createElement("div");
  sentSection.className = "pb-section";
  const sentHead = document.createElement("div");
  sentHead.className = "pb-section-head";
  const sentTitle = document.createElement("span");
  sentTitle.textContent = "句子（可划选短语单独调权重）";
  sentHead.appendChild(sentTitle);
  const sentList = document.createElement("div");
  sentList.className = "pb-sentences-list";
  sentSection.appendChild(sentHead);
  sentSection.appendChild(sentList);

  body.appendChild(tagsSection);
  body.appendChild(sentSection);
  wrap.appendChild(body);

  // 5. 浮动操作条（位于编辑器内部，绝对定位适配画布缩放）
  const popover = document.createElement("div");
  popover.className = "pb-popover";
  const popRow = document.createElement("div");
  popRow.className = "pb-pop-row";

  const popMinus = makeBtn("－", "pb-pop-btn");
  const popNum = document.createElement("input");
  popNum.type = "number";
  popNum.className = "pb-pop-num";
  popNum.step = "0.1";
  popNum.min = String(WEIGHT_MIN);
  popNum.max = String(WEIGHT_MAX);
  const popPlus = makeBtn("＋", "pb-pop-btn");
  const popReset = makeBtn("复位", "pb-pop-btn");
  const popToggle = makeBtn("停用", "pb-pop-btn");
  const popCopy = makeBtn("复制", "pb-pop-btn");

  popRow.appendChild(popMinus);
  popRow.appendChild(popNum);
  popRow.appendChild(popPlus);
  popRow.appendChild(popReset);
  popRow.appendChild(popToggle);
  popRow.appendChild(popCopy);

  const popReason = document.createElement("div");
  popReason.className = "pb-pop-reason";

  popover.appendChild(popRow);
  popover.appendChild(popReason);
  wrap.appendChild(popover);

  // 6. 右键改译名小输入框（不依赖 window.prompt）
  const renamePop = document.createElement("div");
  renamePop.className = "pb-rename-pop";
  const renameTitle = document.createElement("div");
  renameTitle.className = "pb-rename-title";
  const renameInput = document.createElement("input");
  renameInput.type = "text";
  renameInput.className = "pb-rename-input";
  renameInput.placeholder = "输入中文译名，留空恢复自动译名";
  const renameCatRow = document.createElement("div");
  renameCatRow.className = "pb-rename-cats";
  const renameCatBtns = new Map();
  for (const cat of CATEGORIES) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "pb-cat-btn";
    btn.dataset.cat = cat.key;
    btn.title = `设为“${cat.zh}”`;
    const dot = document.createElement("span");
    dot.className = "pb-cat-dot";
    dot.style.background = cat.color;
    const lbl = document.createElement("span");
    lbl.textContent = cat.zh;
    btn.appendChild(dot);
    btn.appendChild(lbl);
    renameCatRow.appendChild(btn);
    renameCatBtns.set(cat.key, btn);
  }
  const renameCatResetBtn = document.createElement("button");
  renameCatResetBtn.type = "button";
  renameCatResetBtn.className = "pb-cat-btn pb-cat-btn-reset";
  renameCatResetBtn.dataset.cat = "";
  renameCatResetBtn.textContent = "恢复自动";
  renameCatRow.appendChild(renameCatResetBtn);

  const renameHint = document.createElement("div");
  renameHint.className = "pb-rename-hint";
  renameHint.textContent = "回车保存 · Esc 取消 · 留空恢复自动译名";
  renamePop.appendChild(renameTitle);
  renamePop.appendChild(renameInput);
  renamePop.appendChild(renameCatRow);
  renamePop.appendChild(renameHint);
  wrap.appendChild(renamePop);

  root.appendChild(wrap);

  // ---------- 辅助函数 ----------
  function setNotice(msg, kind = "info", durationMs = 4500) {
    if (noticeTimer) {
      clearTimeout(noticeTimer);
      noticeTimer = null;
    }
    noticeEl.textContent = msg || "";
    noticeEl.className =
      kind === "warn"
        ? "pb-notice pb-notice-warn"
        : kind === "error"
          ? "pb-notice pb-notice-err"
          : "pb-notice";
    if (msg && durationMs > 0) {
      noticeTimer = setTimeout(() => {
        noticeEl.textContent = "";
      }, durationMs);
    }
  }

  function findBlock(id) {
    return state.blocks.find((b) => b.id === id) || null;
  }

  function pushHistory() {
    undoStack.push({
      dirty: state.dirty,
      draft: state.draft,
      blocks: cloneBlocks(state.blocks),
    });
    if (undoStack.length > MAX_HISTORY) {
      undoStack.shift();
    }
    redoStack = [];
    updateHistoryButtons();
  }

  function updateHistoryButtons() {
    btnUndo.disabled = undoStack.length === 0;
    btnRedo.disabled = redoStack.length === 0;
  }

  function updateCleanButton() {
    btnToggleClean.textContent = state.clean ? "自动整理：开" : "自动整理：关";
    btnToggleClean.title = state.clean
      ? "自动修正全角标点、多余的空格和逗号，删掉 <lora:…>、BREAK，把 ((词)) 换成 (词:1.21)。只改格式，不改词序。点一下关闭。"
      : "已关闭：提示词原样输出，不做任何整理。点一下打开。";
    btnToggleClean.classList.toggle("pb-btn-clean-off", !state.clean);
  }

  function updateLockButton() {
    btnToggleLock.textContent = state.lock ? "📌 锁定：开" : "📌 锁定：关";
    btnToggleLock.title = "开着时，上游换了新提示词也不载入，出图一直用积木里的内容";
    btnToggleLock.classList.toggle("pb-btn-lock-on", state.lock);
  }

  function emitChange() {
    onChangeCb({
      dirty: state.dirty,
      clean: state.clean,
      lock: state.lock,
      draft: state.draft,
      blocks: stripTransient(state.blocks),
      out: state.out,
    });
  }

  function renderCleanupInfo(notes, extraTags = 0, cleanEnabled = state.clean) {
    const list = Array.isArray(notes) ? notes : [];
    const parts = [];
    const warnParts = [];
    const details = [];

    if (!cleanEnabled) {
      details.push("自动整理已关闭（仅分块显示，不改标点/语法/句号）");
    }

    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      if (cleanEnabled && item.type === "punct" && item.n > 0) {
        parts.push(`标点 ${item.n} 处`);
        details.push(`标点与空格规范化：${item.n} 处`);
      } else if (cleanEnabled && item.type === "lora" && Array.isArray(item.items) && item.items.length > 0) {
        parts.push(`删 LoRA 语法 ${item.items.length} 个`);
        details.push(`已删 LoRA/模型语法：${item.items.join("、")}`);
      } else if (cleanEnabled && item.type === "break" && item.n > 0) {
        parts.push(`删 BREAK ${item.n} 个`);
        details.push(`已删 BREAK：${item.n} 个`);
      } else if (cleanEnabled && item.type === "sd_weight" && Array.isArray(item.items) && item.items.length > 0) {
        parts.push(`换算权重 ${item.items.length} 个`);
        details.push(
          `已换算 SD 权重：${item.items.map((x) => `${x.from} → ${x.to}`).join("；")}`
        );
      } else if (
        item.type === "sd_unsupported" &&
        Array.isArray(item.items) &&
        item.items.length > 0
      ) {
        const msg = `未处理 SD 写法 ${item.items.length} 处`;
        if (cleanEnabled) parts.push(msg);
        else warnParts.push(msg);
        details.push(`SD 专用写法（Krea2 不认，已保留）：${item.items.join("、")}`);
      } else if (
        item.type === "fake_weight" &&
        Array.isArray(item.items) &&
        item.items.length > 0
      ) {
        warnParts.push(`⚠ 疑似比例被当成权重 ${item.items.length} 处`);
        for (const raw of item.items) {
          const m = /:(\d+(?:\.\d+)?)\)$/.exec(String(raw));
          const wNum = m ? m[1] : "";
          details.push(`${raw} 会被当成权重 ${wNum}，写比例请去掉括号`);
        }
      } else if (
        item.type === "unbalanced" &&
        Array.isArray(item.items) &&
        item.items.length > 0
      ) {
        warnParts.push(`⚠ 括号没闭合 ${item.items.length} 处`);
        details.push(`括号没闭合：${item.items.join("、")}（已照常按逗号拆分，建议补上右括号）`);
      }
    }

    if (cleanEnabled && extraTags > 0) {
      // 放在标点之后或首位
      const insertAt = parts.length > 0 && parts[0].startsWith("标点 ") ? 1 : 0;
      parts.splice(insertAt, 0, `拆出标签 ${extraTags} 个`);
      details.splice(insertAt, 0, `拆出标签：${extraTags} 个（按新规则从长句中拆出）`);
    }

    const segments = [];
    if (!cleanEnabled) {
      segments.push("自动整理已关闭");
    } else if (parts.length > 0) {
      segments.push(`已自动整理：${parts.join("、")}`);
    }
    if (warnParts.length > 0) segments.push(warnParts.join("、"));

    if (segments.length === 0) {
      cleanupBar.classList.remove("pb-show");
      cleanupBar.textContent = "";
      cleanupBar.title = "";
    } else {
      cleanupBar.classList.add("pb-show");
      cleanupBar.textContent = segments.join(" · ");
      cleanupBar.title = details.join("\n");
    }
  }

  function syncOutputAndDuplicates(updateTextarea = true) {
    state.out = state.dirty
      ? serialize(state.blocks, { clean: state.clean })
      : state.clean
        ? normalize(state.draft).text
        : state.draft;
    if (updateTextarea && document.activeElement !== outTextarea) {
      outTextarea.value = state.out;
    } else if (updateTextarea) {
      outTextarea.value = state.out;
    }
    renderDuplicates();
    updateCounts();
  }

  function getDuplicateTagGroups() {
    const groups = new Map();
    for (const blk of state.blocks) {
      if (!blk || blk.off || blk.kind === "sentence") continue;
      const key = normalizeEn(blk.en);
      if (!key) continue;
      let list = groups.get(key);
      if (!list) {
        list = [];
        groups.set(key, list);
      }
      list.push(blk);
    }
    const result = [];
    for (const [key, list] of groups.entries()) {
      if (list.length >= 2) {
        result.push({
          key,
          label: String(list[0].en || key).trim() || key,
          blocks: list,
        });
      }
    }
    return result;
  }

  function deduplicateTags() {
    const dupGroups = getDuplicateTagGroups();
    if (dupGroups.length === 0) return;
    const removeIds = new Set();
    for (const grp of dupGroups) {
      const weighted = grp.blocks.find((b) => b.w !== 1);
      const keep = weighted || grp.blocks[0];
      for (const blk of grp.blocks) {
        if (blk !== keep) removeIds.add(blk.id);
      }
    }
    if (removeIds.size === 0) return;
    pushHistory();
    state.blocks = state.blocks.filter((b) => !removeIds.has(b.id));
    commitMutation({ markDirty: true });
  }

  function renderDuplicates() {
    const warns = duplicates(state.blocks);
    const dupTagGroups = getDuplicateTagGroups();
    dupBar.textContent = "";
    if (warns.length === 0 && dupTagGroups.length === 0) {
      dupBar.classList.remove("pb-show");
      return;
    }
    dupBar.classList.add("pb-show");
    const textParts = [];
    if (warns.length > 0) {
      textParts.push("⚠ " + warns.map((w) => w.message).join("；"));
    }
    if (dupTagGroups.length > 0) {
      textParts.push(
        "⚠ 重复标签：" + dupTagGroups.map((g) => `${g.label} ×${g.blocks.length}`).join("、")
      );
    }
    const textSpan = document.createElement("span");
    textSpan.textContent = textParts.join("；");
    dupBar.appendChild(textSpan);
    if (dupTagGroups.length > 0) {
      const dedupBtn = document.createElement("button");
      dedupBtn.type = "button";
      dedupBtn.className = "pb-dup-dedup-btn";
      dedupBtn.textContent = "去重";
      dedupBtn.title = "每组保留第一个（优先保留带权重的），删除其余重复标签";
      dedupBtn.addEventListener("click", deduplicateTags);
      dupBar.appendChild(dedupBtn);
    }
  }

  function hasOwn(obj, key) {
    return Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key));
  }

  function getPendingZhBlocks() {
    return state.blocks.filter((b) => !b.off && hasChinese(b.en) && !b.translating);
  }

  /**
   * 将中译英结果应用到指定块：
   * - 标签去掉译文两端句号，句子保留
   * - 块带权重时去掉译文中的 () 和 :，确保权重括号合法
   * - 标签译成 >=6 词时不改 kind（避免顺序变化）
   */
  function applyZh2EnToBlock(blk, origZh, rawTranslated) {
    if (!blk || !rawTranslated) return false;
    let s = String(rawTranslated).trim();
    if (!s) return false;

    const unwrapped = unwrapWholeWeight(s);
    if (unwrapped.en) {
      s = unwrapped.en;
      if (blk.w === 1 && unwrapped.w !== 1) {
        blk.w = unwrapped.w;
      }
    }

    if (blk.kind !== "sentence") {
      s = s.replace(/^[.。\s]+|[.。\s]+$/g, "").trim();
    }
    if (blk.w !== 1 && (s.includes("(") || s.includes(")") || s.includes(":"))) {
      s = s.replace(/[():]+/g, "").replace(/\s+/g, " ").trim();
    }
    if (!s) return false;

    blk.en = s;
    blk.zh = origZh;
    blk.translating = false;
    blk.untranslated = false;
    if (blk.kind !== "sentence") lookupMissingCategories([blk]);
    return true;
  }

  function updateCounts() {
    let tags = 0;
    let sents = 0;
    for (const b of state.blocks) {
      if (b.kind === "sentence") sents++;
      else tags++;
    }
    countLabel.textContent = `${tags} 个标签 · ${sents} 句${state.dirty ? " · 已修改" : ""}`;
    tagsTitle.textContent = `标签 (${tags})`;
    sentTitle.textContent = `句子 (${sents}) — 可划选短语单独调权重`;
    if (state.lock && state.dirty && state.pendingDraft !== null) {
      bannerText.textContent = "上游有新提示词（已锁定，未载入）";
      bannerBtn.textContent = "载入";
      banner.classList.add("pb-show");
    } else if (state.prevGroup !== null) {
      bannerText.textContent = "已载入新提示词";
      bannerBtn.textContent = "回到上一组修改";
      banner.classList.add("pb-show");
    } else {
      banner.classList.remove("pb-show");
    }
  }

  function commitMutation({ markDirty = true, recordHistory = true, updateTextarea = true } = {}) {
    if (markDirty) {
      state.dirty = true;
      state.prevGroup = null;
    }
    syncOutputAndDuplicates(updateTextarea);
    renderBlocks();
    emitChange();
    if (!recordHistory) updateHistoryButtons();
  }

  // ---------- 渲染块（DocumentFragment，纯 textContent，事件委托） ----------
  function renderSentenceEnContent(container, block) {
    container.textContent = "";
    const en = block.en;
    const spans = parseWeightedSpans(en);
    if (spans.length === 0) {
      const node = document.createTextNode(en);
      container.appendChild(node);
      return;
    }

    let cursor = 0;
    for (const sp of spans) {
      if (sp.start > cursor) {
        const plainSpan = document.createElement("span");
        plainSpan.dataset.enStart = String(cursor);
        plainSpan.dataset.enEnd = String(sp.start);
        plainSpan.textContent = en.slice(cursor, sp.start);
        container.appendChild(plainSpan);
      }

      const wEl = document.createElement("span");
      wEl.className = sp.weight < 1 ? "pb-wspan pb-wspan-neg" : "pb-wspan";
      wEl.dataset.spanStart = String(sp.start);
      wEl.dataset.spanEnd = String(sp.end);
      wEl.dataset.blockId = block.id;

      const phraseNode = document.createElement("span");
      phraseNode.dataset.enStart = String(sp.start);
      phraseNode.dataset.enEnd = String(sp.end);
      phraseNode.dataset.isPhrase = "1";
      phraseNode.textContent = sp.phrase;

      const numBadge = document.createElement("span");
      numBadge.className = "pb-wspan-num";
      numBadge.dataset.ignoreOffset = "1";
      numBadge.textContent = formatWeight(sp.weight);

      wEl.appendChild(phraseNode);
      wEl.appendChild(numBadge);
      container.appendChild(wEl);
      cursor = sp.end;
    }

    if (cursor < en.length) {
      const tailSpan = document.createElement("span");
      tailSpan.dataset.enStart = String(cursor);
      tailSpan.dataset.enEnd = String(en.length);
      tailSpan.textContent = en.slice(cursor);
      container.appendChild(tailSpan);
    }
  }

  // 焦点留在编辑器里：点过编辑器后，输入框被重建 / 关闭时焦点会掉到 body，
  // 接着打的字母就成了 ComfyUI 快捷键（H = 锁定画布，鼠标变抓手、什么都点不了）。
  let pointerInside = false;
  function holdFocus() {
    if (destroyed || !pointerInside || !wrap.isConnected) return;
    const a = document.activeElement;
    if (!a || a === document.body) wrap.focus({ preventScroll: true });
  }
  function onDocPointerDownFocus(e) {
    pointerInside = wrap.contains(e.target);
    if (pointerInside) setTimeout(holdFocus, 0);
  }
  document.addEventListener("pointerdown", onDocPointerDownFocus, true);
  wrap.addEventListener("focusin", () => {
    pointerInside = true;
  });
  wrap.addEventListener("focusout", (e) => {
    // 正在切到别的输入框（relatedTarget 有值）就别插手，否则会把焦点抢回来、打不了字
    if (e.relatedTarget) return;
    setTimeout(holdFocus, 0);
  });

  function renderBlocks() {
    // 正在改字时不重建（全局翻译、译文回来都会触发重画），否则输入框会被换掉、打的字丢失；改完会再画一次
    if (editingId) {
      const live = wrap.querySelector(`[data-edit-id="${editingId}"]`);
      if (live && document.activeElement === live) return;
    }
    const tagFrag = document.createDocumentFragment();
    const sentFrag = document.createDocumentFragment();
    let tagCount = 0;
    let sentCount = 0;

    for (const block of state.blocks) {
      if (block.kind === "sentence") {
        sentCount++;
        const item = document.createElement("div");
        item.className = "pb-sent-item";
        item.dataset.id = block.id;
        item.dataset.kind = "sentence";
        if (block.w > 1) item.classList.add("pb-weighted");
        else if (block.w < 1) item.classList.add("pb-weighted-neg");
        if (block.off) item.classList.add("pb-off");

        const handle = document.createElement("span");
        handle.className = "pb-drag-handle";
        handle.title = "按住拖动排序";
        handle.textContent = "⋮⋮";

        const content = document.createElement("div");
        content.className = "pb-sent-content";

        if (editingId === block.id) {
          const ta = document.createElement("textarea");
          ta.className = "pb-sent-edit";
          ta.value = block.en;
          ta.dataset.editId = block.id;
          content.appendChild(ta);
        } else {
          const enDiv = document.createElement("div");
          enDiv.className = "pb-sent-en";
          enDiv.dataset.blockId = block.id;
          renderSentenceEnContent(enDiv, block);
          content.appendChild(enDiv);
        }

        const zhDiv = document.createElement("div");
        zhDiv.className = "pb-sent-zh";
        zhDiv.textContent = block.translating ? "翻译中…" : block.zh || "";
        content.appendChild(zhDiv);

        const meta = document.createElement("div");
        meta.className = "pb-sent-meta";

        if (block.w !== 1) {
          const wb = document.createElement("span");
          wb.className = "pb-weight-badge";
          wb.textContent = formatWeight(block.w);
          meta.appendChild(wb);
        }
        if (block.translating) {
          const sb = document.createElement("span");
          sb.className = "pb-state-badge";
          sb.textContent = "翻译中";
          meta.appendChild(sb);
        } else if (block.untranslated) {
          const sb = document.createElement("span");
          sb.className = "pb-state-badge pb-badge-untrans";
          sb.textContent = "未翻译";
          meta.appendChild(sb);
        } else if (hasChinese(block.en)) {
          const sb = document.createElement("span");
          sb.className = "pb-state-badge pb-badge-pending";
          sb.textContent = "出图时翻译";
          meta.appendChild(sb);
        }

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "pb-del-btn";
        delBtn.dataset.action = "delete";
        delBtn.dataset.id = block.id;
        delBtn.title = "删除";
        delBtn.textContent = "×";
        meta.appendChild(delBtn);

        item.appendChild(handle);
        item.appendChild(content);
        item.appendChild(meta);
        sentFrag.appendChild(item);
      } else {
        tagCount++;
        const item = document.createElement("div");
        item.className = "pb-tag-item";
        item.dataset.id = block.id;
        item.dataset.kind = "tag";
        const catKey = getBlockCat(block);
        if (catKey) item.classList.add(`pb-cat-${catKey}`);
        if (block.w > 1) item.classList.add("pb-weighted");
        else if (block.w < 1) item.classList.add("pb-weighted-neg");
        if (block.off) item.classList.add("pb-off");

        const pill = document.createElement("div");
        pill.className = "pb-tag-pill";

        if (editingId === block.id) {
          const inp = document.createElement("input");
          inp.type = "text";
          inp.className = "pb-inline-edit";
          inp.value = block.en;
          inp.dataset.editId = block.id;
          pill.appendChild(inp);
        } else {
          const enSpan = document.createElement("span");
          enSpan.className = "pb-tag-en";
          enSpan.textContent = block.en;
          pill.appendChild(enSpan);
        }

        if (block.w !== 1) {
          const wb = document.createElement("span");
          wb.className = "pb-weight-badge";
          wb.textContent = formatWeight(block.w);
          pill.appendChild(wb);
        }
        if (block.translating) {
          const sb = document.createElement("span");
          sb.className = "pb-state-badge";
          sb.textContent = "翻译中";
          pill.appendChild(sb);
        } else if (block.untranslated) {
          const sb = document.createElement("span");
          sb.className = "pb-state-badge pb-badge-untrans";
          sb.textContent = "未翻译";
          pill.appendChild(sb);
        } else if (hasChinese(block.en)) {
          const sb = document.createElement("span");
          sb.className = "pb-state-badge pb-badge-pending";
          sb.textContent = "出图时翻译";
          pill.appendChild(sb);
        }

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "pb-del-btn";
        delBtn.dataset.action = "delete";
        delBtn.dataset.id = block.id;
        delBtn.title = "删除";
        delBtn.textContent = "×";
        pill.appendChild(delBtn);

        const zhDiv = document.createElement("div");
        zhDiv.className = "pb-tag-zh";
        zhDiv.title = block.zh || "";
        zhDiv.textContent = block.translating ? "翻译中…" : block.zh || "";

        item.appendChild(pill);
        item.appendChild(zhDiv);
        tagFrag.appendChild(item);
      }
    }

    tagsList.textContent = "";
    if (tagCount === 0) {
      const hint = document.createElement("div");
      hint.className = "pb-empty-hint";
      hint.textContent = "暂无标签";
      tagsList.appendChild(hint);
    } else {
      tagsList.appendChild(tagFrag);
    }

    sentList.textContent = "";
    if (sentCount === 0) {
      const hint = document.createElement("div");
      hint.className = "pb-empty-hint";
      hint.textContent = "暂无句子";
      sentList.appendChild(hint);
    } else {
      sentList.appendChild(sentFrag);
    }

    renderLegend();

    // 如果处于内联编辑，自动聚焦
    if (editingId) {
      const editEl = wrap.querySelector(`[data-edit-id="${editingId}"]`);
      if (editEl) {
        editEl.focus();
        if (typeof editEl.select === "function") editEl.select();
      }
    }
    holdFocus(); // 立刻收回，不能等定时器：空当里按的键会漏成快捷键
  }

  // ---------- 内联编辑英文 ----------
  function startInlineEdit(blockId) {
    hidePopoverImmediate();
    editingId = blockId;
    renderBlocks();
  }

  function finishInlineEdit(blockId, save) {
    if (editingId !== blockId) return;
    const editEl = wrap.querySelector(`[data-edit-id="${blockId}"]`);
    const newVal = editEl ? editEl.value.trim() : "";
    editingId = null;

    const block = findBlock(blockId);
    if (!save || !block || !newVal || newVal === block.en) {
      renderBlocks();
      return;
    }

    pushHistory();
    const unwrapped = unwrapWholeWeight(newVal);
    block.en = unwrapped.en || newVal;
    if (unwrapped.w !== 1) block.w = unwrapped.w;
    block.untranslated = false;
    block.translating = false;
    block.zh = "";
    if (hasChinese(block.en)) {
      const origEn = block.en;
      const gen = draftGen;
      commitMutation({ markDirty: true });
      lookupZhForSingleBlock(block.id, origEn, gen);
      return;
    }
    commitMutation({ markDirty: true });

    // 改后重查译文：先词库，没有 PromptBlocksAnnotate 节点时再用模型
    fillTranslationsForDraft([block], { autoModel: true });
  }

  async function lookupZhForSingleBlock(blockId, origEn, gen) {
    if (!lookupZhFn) return;
    try {
      const res = await lookupZhFn([origEn]);
      if (destroyed || gen !== draftGen) return;
      const blk = findBlock(blockId);
      if (!blk || blk.en !== origEn) return;
      const map = res && res.translations ? res.translations : res || {};
      const hit = hasOwn(map, origEn) ? map[origEn] : hasOwn(map, origEn.trim()) ? map[origEn.trim()] : "";
      if (hit && applyZh2EnToBlock(blk, origEn.trim(), hit)) {
        commitMutation({ markDirty: true, recordHistory: false });
      }
    } catch {
      // 查不到保持中文待出图翻译
    }
  }

  wrap.addEventListener("keydown", (e) => {
    const target = e.target;
    if (target && target.dataset && target.dataset.editId) {
      if (e.key === "Escape") {
        e.preventDefault();
        finishInlineEdit(target.dataset.editId, false);
      } else if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        finishInlineEdit(target.dataset.editId, true);
      }
    }
  });

  wrap.addEventListener(
    "blur",
    (e) => {
      const target = e.target;
      if (target && target.dataset && target.dataset.editId) {
        finishInlineEdit(target.dataset.editId, true);
      }
    },
    true
  );

  // ---------- 浮动条定位与操作（画布缩放感知） ----------
  function clearPopHideTimer() {
    if (popState.hideTimer) {
      clearTimeout(popState.hideTimer);
      popState.hideTimer = null;
    }
  }

  function scheduleHidePopover(delay = 240) {
    clearPopHideTimer();
    popState.hideTimer = setTimeout(() => {
      if (!popState.hoveringPop && !popState.editingNum) {
        hidePopoverImmediate();
      }
    }, delay);
  }

  function hidePopoverImmediate() {
    clearPopHideTimer();
    popState.visible = false;
    popover.classList.remove("pb-show");
  }

  function positionPopover(anchorRect) {
    if (!anchorRect) return;
    const wrapRect = wrap.getBoundingClientRect();
    const scaleX = wrap.offsetWidth > 0 ? wrapRect.width / wrap.offsetWidth : 1;
    const scaleY = wrap.offsetHeight > 0 ? wrapRect.height / wrap.offsetHeight : 1;

    const relLeft = (anchorRect.left - wrapRect.left) / scaleX;
    const relTop = (anchorRect.top - wrapRect.top) / scaleY;
    const relBottom = (anchorRect.bottom - wrapRect.top) / scaleY;
    const relWidth = anchorRect.width / scaleX;

    // 先显示以测量宽高
    popover.classList.add("pb-show");
    const popW = popover.offsetWidth || 220;
    const popH = popover.offsetHeight || 34;
    const maxW = wrap.offsetWidth || 600;
    const maxH = wrap.offsetHeight || 400;

    // 默认在上方；靠上边缘放不下时翻到下方
    let top = relTop - popH - 5;
    if (top < 4) {
      top = relBottom + 5;
    }
    if (top + popH > maxH - 4) {
      top = Math.max(4, maxH - popH - 4);
    }

    // 水平居中并钳位在节点左右边界内
    let left = relLeft + relWidth / 2 - popW / 2;
    left = Math.max(4, Math.min(left, maxW - popW - 4));

    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
  }

  function refreshPopoverContent() {
    const block = findBlock(popState.blockId);
    if (!block) {
      hidePopoverImmediate();
      return;
    }

    if (popState.mode === "block") {
      popToggle.style.display = "";
      popToggle.textContent = block.off ? "启用" : "停用";

      const chk = canWeight(block.en);
      popMinus.disabled = !chk.ok;
      popPlus.disabled = !chk.ok;
      popNum.disabled = !chk.ok;
      popReset.disabled = !chk.ok;
      popNum.value = formatWeight(block.w);

      if (!chk.ok) {
        popReason.textContent = chk.reason;
        popReason.classList.add("pb-show");
      } else {
        popReason.textContent = "";
        popReason.classList.remove("pb-show");
      }
    } else {
      // 句中选区模式
      popToggle.style.display = "none";
      const spans = parseWeightedSpans(block.en);
      const hitSpan = spans.find(
        (sp) => popState.rangeStart >= sp.start && popState.rangeEnd <= sp.end
      );
      const currentW = hitSpan ? hitSpan.weight : 1;

      // 预演一次判断该选区是否允许加权
      const probe = weightRange(block.en, popState.rangeStart, popState.rangeEnd, currentW === 1 ? 1.1 : currentW);
      popMinus.disabled = !probe.ok;
      popPlus.disabled = !probe.ok;
      popNum.disabled = !probe.ok;
      popReset.disabled = !probe.ok;
      popNum.value = formatWeight(currentW);

      if (!probe.ok) {
        popReason.textContent = probe.reason || "该选区不能加权";
        popReason.classList.add("pb-show");
      } else {
        popReason.textContent = "";
        popReason.classList.remove("pb-show");
      }
    }
  }

  function showBlockPopover(blockId, targetEl) {
    if (editingId || dragState || selectingInSentence) return;
    if (popState.visible && (popState.hoveringPop || popState.editingNum)) return;
    const block = findBlock(blockId);
    if (!block) return;
    clearPopHideTimer();
    const rect = targetEl.getBoundingClientRect();
    popState.visible = true;
    popState.mode = "block";
    popState.blockId = blockId;
    popState.anchorRect = rect;
    refreshPopoverContent();
    positionPopover(rect);
  }

  function showRangePopover(blockId, start, end, rect) {
    if (editingId || dragState) return;
    if (popState.visible && (popState.hoveringPop || popState.editingNum)) return;
    const block = findBlock(blockId);
    if (!block) return;
    clearPopHideTimer();
    popState.visible = true;
    popState.mode = "range";
    popState.blockId = blockId;
    popState.rangeStart = start;
    popState.rangeEnd = end;
    popState.anchorRect = rect;
    refreshPopoverContent();
    positionPopover(rect);
  }

  function applyPopoverWeight(newW) {
    const block = findBlock(popState.blockId);
    if (!block) return;
    const clamped = clampWeight(newW);

    if (popState.mode === "block") {
      if (!canWeight(block.en).ok) return;
      if (block.w === clamped) return;
      pushHistory();
      block.w = clamped;
      commitMutation({ markDirty: true });
      // 鼠标位于条内期间绝不移动浮动条，仅刷新数字与提示
      refreshPopoverContent();
    } else {
      const res = weightRange(block.en, popState.rangeStart, popState.rangeEnd, clamped);
      if (!res.ok) {
        popReason.textContent = res.reason || "无法加权";
        popReason.classList.add("pb-show");
        return;
      }
      if (res.text !== block.en) {
        pushHistory();
        block.en = res.text;
        popState.rangeStart = res.start;
        popState.rangeEnd = res.end;
        commitMutation({ markDirty: true });
      }
      // 鼠标位于条内期间绝不移动浮动条，仅刷新数字与提示
      refreshPopoverContent();
    }
  }

  popover.addEventListener("mouseenter", () => {
    popState.hoveringPop = true;
    clearPopHideTimer();
  });
  popover.addEventListener("mouseleave", () => {
    popState.hoveringPop = false;
    scheduleHidePopover(180);
  });

  popMinus.addEventListener("click", (e) => {
    e.stopPropagation();
    const cur = parseFloat(popNum.value);
    applyPopoverWeight((Number.isFinite(cur) ? cur : 1) - 0.1);
  });
  popPlus.addEventListener("click", (e) => {
    e.stopPropagation();
    const cur = parseFloat(popNum.value);
    applyPopoverWeight((Number.isFinite(cur) ? cur : 1) + 0.1);
  });
  popReset.addEventListener("click", (e) => {
    e.stopPropagation();
    applyPopoverWeight(1);
  });
  popNum.addEventListener("focus", () => {
    popState.editingNum = true;
    clearPopHideTimer();
  });
  popNum.addEventListener("change", () => {
    const v = parseFloat(popNum.value);
    if (Number.isFinite(v)) applyPopoverWeight(v);
  });
  popNum.addEventListener("blur", () => {
    popState.editingNum = false;
    const v = parseFloat(popNum.value);
    if (Number.isFinite(v)) applyPopoverWeight(v);
    if (!popState.hoveringPop) scheduleHidePopover(240);
  });
  popNum.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const v = parseFloat(popNum.value);
      if (Number.isFinite(v)) applyPopoverWeight(v);
      popNum.blur();
    } else if (e.key === "Escape") {
      hidePopoverImmediate();
    }
  });
  popToggle.addEventListener("click", (e) => {
    e.stopPropagation();
    const block = findBlock(popState.blockId);
    if (!block) return;
    pushHistory();
    block.off = !block.off;
    commitMutation({ markDirty: true });
    refreshPopoverContent();
  });
  popCopy.addEventListener("click", (e) => {
    e.stopPropagation();
    const block = findBlock(popState.blockId);
    if (!block) return;
    let txt = block.en;
    if (popState.mode === "range") {
      txt = block.en.slice(popState.rangeStart, popState.rangeEnd);
    } else if (block.w !== 1 && canWeight(block.en).ok) {
      txt = `(${block.en}:${formatWeight(block.w)})`;
    }
    copyToClipboard(txt);
    setNotice("已复制到剪贴板", "info", 1800);
  });

  // ---------- 句中选区 offset 映射 ----------
  function domPointToEnOffset(enEl, container, offset) {
    // 遍历 enEl 的直接子节点（纯文本或带 data-en-start 的 span）
    if (container === enEl) {
      const child = enEl.childNodes[offset];
      if (!child) {
        return parseInt(
          enEl.lastChild?.dataset?.enEnd ??
            enEl.lastChild?.dataset?.spanEnd ??
            String(enEl.textContent.length),
          10
        );
      }
      if (child.nodeType === Node.TEXT_NODE) return 0;
      if (child.dataset && child.dataset.enStart != null) return parseInt(child.dataset.enStart, 10);
      if (child.dataset && child.dataset.spanStart != null) return parseInt(child.dataset.spanStart, 10);
      return 0;
    }

    // 纯文本直接挂在 enEl 下（没有高亮 span 的句子）
    if (container.nodeType === Node.TEXT_NODE && container.parentNode === enEl) {
      return offset;
    }

    // 落在某个 span 子节点内部
    let cur = container.nodeType === Node.TEXT_NODE ? container.parentNode : container;
    while (cur && cur !== enEl) {
      if (cur.dataset) {
        if (cur.dataset.ignoreOffset === "1") {
          const parentSpan = cur.closest(".pb-wspan");
          return parentSpan ? parseInt(parentSpan.dataset.spanEnd, 10) : 0;
        }
        if (cur.dataset.enStart != null) {
          const base = parseInt(cur.dataset.enStart, 10);
          const end = parseInt(cur.dataset.enEnd, 10);
          if (cur.dataset.isPhrase === "1") {
            // (phrase:w) 中 phrase 从 base+1 开始
            return Math.min(end, base + 1 + offset);
          }
          return Math.min(end, base + offset);
        }
        if (cur.dataset.spanStart != null) {
          return parseInt(cur.dataset.spanStart, 10);
        }
      }
      cur = cur.parentNode;
    }
    return 0;
  }

  function handleSentenceSelection() {
    const sel = typeof window !== "undefined" ? window.getSelection() : null;
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return false;
    const range = sel.getRangeAt(0);
    const common = range.commonAncestorContainer;
    const commonEl = common.nodeType === Node.ELEMENT_NODE ? common : common.parentElement;
    if (!commonEl) return false;
    const enEl = commonEl.closest(".pb-sent-en");
    if (!enEl || !wrap.contains(enEl)) return false;

    const blockId = enEl.dataset.blockId;
    const start = domPointToEnOffset(enEl, range.startContainer, range.startOffset);
    const end = domPointToEnOffset(enEl, range.endContainer, range.endOffset);
    if (start === end) return false;

    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) return false;
    showRangePopover(blockId, Math.min(start, end), Math.max(start, end), rect);
    return true;
  }

  // ---------- 事件委托：悬停、点击、删除、句内高亮点击、拖动排序 ----------
  function handleBodyMouseOver(e) {
    if (dragState || editingId || selectingInSentence) return;
    if (popState.visible && (popState.hoveringPop || popState.editingNum)) return;
    // 如果当前处于句中划选浮动条，不要被普通悬停抢走
    if (popState.visible && popState.mode === "range") return;

    const tagPill = e.target.closest(".pb-tag-pill");
    if (tagPill && wrap.contains(tagPill)) {
      const item = tagPill.closest(".pb-tag-item");
      if (item && item.dataset.id) {
        showBlockPopover(item.dataset.id, tagPill);
      }
      return;
    }

    const sentItem = e.target.closest(".pb-sent-item");
    if (sentItem && wrap.contains(sentItem) && sentItem.dataset.id) {
      showBlockPopover(sentItem.dataset.id, sentItem);
    }
  }

  function handleBodyMouseOut(e) {
    const fromBlock = e.target.closest(".pb-tag-pill, .pb-sent-item");
    if (!fromBlock) return;
    const to = e.relatedTarget;
    if (to && (fromBlock.contains(to) || popover.contains(to))) return;
    if (popState.visible && popState.mode === "block") {
      scheduleHidePopover(180);
    }
  }

  body.addEventListener("mouseover", handleBodyMouseOver);
  body.addEventListener("mouseout", handleBodyMouseOut);

  body.addEventListener("click", (e) => {
    // 1. 删除按钮
    const delBtn = e.target.closest("[data-action='delete']");
    if (delBtn && delBtn.dataset.id) {
      e.stopPropagation();
      const idx = state.blocks.findIndex((b) => b.id === delBtn.dataset.id);
      if (idx !== -1) {
        pushHistory();
        state.blocks.splice(idx, 1);
        hidePopoverImmediate();
        commitMutation({ markDirty: true });
      }
      return;
    }

    // 2. 点击句子中已加权的高亮短语
    const wspan = e.target.closest(".pb-wspan");
    if (wspan && wspan.dataset.blockId) {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        e.stopPropagation();
        const start = parseInt(wspan.dataset.spanStart, 10);
        const end = parseInt(wspan.dataset.spanEnd, 10);
        showRangePopover(wspan.dataset.blockId, start, end, wspan.getBoundingClientRect());
        return;
      }
    }
  });

  // 句子划选抬起时弹选区条；点击其他地方隐藏选区条
  function onDocMouseUp(e) {
    if (destroyed) return;
    selectingInSentence = false;
    if (popover.contains(e.target)) return;
    if (e.target && e.target.closest && e.target.closest(".pb-sent-en")) {
      if (handleSentenceSelection()) return;
    }
    if (popState.visible && popState.mode === "range") {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) {
        if (!e.target.closest?.(".pb-wspan")) {
          hidePopoverImmediate();
        }
      }
    }
  }
  document.addEventListener("mouseup", onDocMouseUp);

  // 拖动排序（>= 6px 才算拖动；< 6px 且点在标签主体或句子双/单击编辑）
  function clearDropIndicators() {
    wrap.querySelectorAll(".pb-drop-before, .pb-drop-after, .pb-dragging").forEach((el) => {
      el.classList.remove("pb-drop-before", "pb-drop-after", "pb-dragging");
    });
  }

  function reorderBlockInKind(sourceId, targetId, insertAfter) {
    if (!sourceId || !targetId || sourceId === targetId) return;
    const srcIdx = state.blocks.findIndex((b) => b.id === sourceId);
    const dstIdx = state.blocks.findIndex((b) => b.id === targetId);
    if (srcIdx === -1 || dstIdx === -1) return;
    if (state.blocks[srcIdx].kind !== state.blocks[dstIdx].kind) return;

    pushHistory();
    const [moved] = state.blocks.splice(srcIdx, 1);
    let newDstIdx = state.blocks.findIndex((b) => b.id === targetId);
    if (insertAfter) newDstIdx += 1;
    state.blocks.splice(newDstIdx, 0, moved);
    commitMutation({ markDirty: true });
  }

  body.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || editingId) return;
    if (e.target.closest("[data-action='delete'], .pb-inline-edit, .pb-sent-edit, .pb-wspan")) {
      return;
    }

    // 标签块：整个 pill 可按住拖动，单击编辑
    const tagPill = e.target.closest(".pb-tag-pill");
    if (tagPill) {
      const item = tagPill.closest(".pb-tag-item");
      if (!item || !item.dataset.id) return;
      dragState = {
        id: item.dataset.id,
        kind: "tag",
        startX: e.clientX,
        startY: e.clientY,
        active: false,
        canClickEdit: true,
        targetId: null,
        insertAfter: false,
        sourceEl: item,
      };
      return;
    }

    // 句子块：按在拖动手柄上拖动排序；按在句子文字上优先划选（单击无选区也可编辑）
    const handle = e.target.closest(".pb-drag-handle");
    if (handle) {
      const item = handle.closest(".pb-sent-item");
      if (!item || !item.dataset.id) return;
      e.preventDefault();
      dragState = {
        id: item.dataset.id,
        kind: "sentence",
        startX: e.clientX,
        startY: e.clientY,
        active: false,
        canClickEdit: false,
        targetId: null,
        insertAfter: false,
        sourceEl: item,
      };
      return;
    }

    const sentEn = e.target.closest(".pb-sent-en");
    if (sentEn && sentEn.dataset.blockId) {
      // 按下鼠标准备在句子里划选时，立即隐藏块浮动条，松手有选区再弹选区条
      selectingInSentence = true;
      hidePopoverImmediate();
      // 允许划选；记录起点，如果没划选且移动 < 6px 则单击编辑
      dragState = {
        id: sentEn.dataset.blockId,
        kind: "sentence",
        startX: e.clientX,
        startY: e.clientY,
        active: false,
        selectOnly: true,
        canClickEdit: true,
      };
    }
  });

  function onDocPointerMove(e) {
    if (!dragState || destroyed) return;
    if (dragState.selectOnly) return;

    const dx = e.clientX - dragState.startX;
    const dy = e.clientY - dragState.startY;
    if (!dragState.active) {
      if (Math.hypot(dx, dy) < 6) return;
      dragState.active = true;
      hidePopoverImmediate();
      if (dragState.sourceEl) dragState.sourceEl.classList.add("pb-dragging");
    }

    e.preventDefault();
    clearDropIndicators();
    if (dragState.sourceEl) dragState.sourceEl.classList.add("pb-dragging");

    const selector = dragState.kind === "tag" ? ".pb-tag-item" : ".pb-sent-item";
    const under = document.elementFromPoint(e.clientX, e.clientY);
    const overItem = under && under.closest ? under.closest(selector) : null;

    if (overItem && wrap.contains(overItem) && overItem.dataset.kind === dragState.kind && overItem.dataset.id !== dragState.id) {
      const r = overItem.getBoundingClientRect();
      const after =
        dragState.kind === "tag"
          ? e.clientX > r.left + r.width / 2
          : e.clientY > r.top + r.height / 2;
      overItem.classList.add(after ? "pb-drop-after" : "pb-drop-before");
      dragState.targetId = overItem.dataset.id;
      dragState.insertAfter = after;
    } else {
      dragState.targetId = null;
    }
  }

  function onDocPointerUp(e) {
    if (!dragState || destroyed) return;
    const st = dragState;
    dragState = null;

    if (st.active) {
      clearDropIndicators();
      if (st.targetId) {
        reorderBlockInKind(st.id, st.targetId, st.insertAfter);
      }
      return;
    }

    // 未拖动（移动 < 6px）且允许单击编辑
    const dist = Math.hypot(e.clientX - st.startX, e.clientY - st.startY);
    if (st.canClickEdit && dist < 6) {
      if (st.selectOnly) {
        // 如果产生了划选文字，不进入编辑
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed) return;
      }
      startInlineEdit(st.id);
    }
  }

  document.addEventListener("pointermove", onDocPointerMove);
  document.addEventListener("pointerup", onDocPointerUp);

  function syncFocusUI() {
    wrap.classList.toggle("pb-focus-cat", Boolean(focusCat));
    if (focusCat) wrap.dataset.focus = focusCat;
    else delete wrap.dataset.focus;
    for (const el of legendBar.querySelectorAll(".pb-legend-item")) {
      el.classList.toggle("pb-active", el.dataset.cat === focusCat);
    }
  }

  function renderLegend() {
    const counts = new Map();
    let totalCatTags = 0;
    let sentCount = 0;
    for (const b of state.blocks) {
      if (b.kind === "sentence") {
        sentCount++;
      } else {
        const ck = getBlockCat(b);
        if (ck) {
          counts.set(ck, (counts.get(ck) || 0) + 1);
          totalCatTags++;
        }
      }
    }

    if (totalCatTags === 0) {
      legendBar.style.display = "none";
      legendBar.textContent = "";
      if (focusCat) {
        focusCat = "";
        syncFocusUI();
      }
      return;
    }

    if (focusCat) {
      const alive = focusCat === "sentence" ? sentCount > 0 : (counts.get(focusCat) || 0) > 0;
      if (!alive) focusCat = "";
    }

    const frag = document.createDocumentFragment();
    for (const cat of CATEGORIES) {
      const n = counts.get(cat.key) || 0;
      if (n === 0) continue;
      const item = document.createElement("button");
      item.type = "button";
      item.className = "pb-legend-item";
      item.dataset.cat = cat.key;
      item.title = "点一下只看这一组，再点取消；不会改动提示词";
      const dot = document.createElement("span");
      dot.className = "pb-cat-dot";
      dot.style.background = cat.color;
      const txt = document.createElement("span");
      txt.textContent = `${cat.zh} ${n}`;
      item.appendChild(dot);
      item.appendChild(txt);
      frag.appendChild(item);
    }
    if (sentCount > 0) {
      const item = document.createElement("button");
      item.type = "button";
      item.className = "pb-legend-item";
      item.dataset.cat = "sentence";
      item.title = "点一下只看这一组，再点取消；不会改动提示词";
      const dot = document.createElement("span");
      dot.className = "pb-cat-dot";
      dot.style.background = "#d4d4d8";
      const txt = document.createElement("span");
      txt.textContent = `句子 ${sentCount}`;
      item.appendChild(dot);
      item.appendChild(txt);
      frag.appendChild(item);
    }

    legendBar.textContent = "";
    legendBar.appendChild(frag);
    legendBar.style.display = "flex";
    syncFocusUI();
  }

  legendBar.addEventListener("click", (e) => {
    const btn = e.target.closest(".pb-legend-item");
    if (!btn) return;
    const key = btn.dataset.cat || "";
    focusCat = focusCat === key ? "" : key;
    syncFocusUI();
  });

  body.addEventListener("click", (e) => {
    if (!focusCat) return;
    if (e.target.closest(".pb-tag-item, .pb-sent-item")) return;
    focusCat = "";
    syncFocusUI();
  });

  // ---------- 右键改译名（不改 dirty、不进撤销、屏蔽 ComfyUI 画布右键菜单） ----------
  function closeRenamePopover() {
    renameState.visible = false;
    renameState.blockId = null;
    renameState.en = "";
    renamePop.classList.remove("pb-show");
    if (renamePop.contains(document.activeElement)) wrap.focus({ preventScroll: true });
  }

  function openRenamePopover(block, clientX, clientY, anchorEl) {
    hidePopoverImmediate();
    renameState.visible = true;
    renameState.blockId = block.id;
    renameState.en = block.en.trim();

    const preview = block.en.length > 36 ? block.en.slice(0, 36) + "…" : block.en;
    renameTitle.textContent = `改译名：${preview}`;
    renameTitle.title = block.en;
    renameInput.value = block.zh || "";
    const isSent = block.kind === "sentence";
    renameCatRow.style.display = isSent ? "none" : "flex";
    if (!isSent) {
      const curCat = getBlockCat(block);
      for (const [k, btn] of renameCatBtns) {
        btn.classList.toggle("pb-active", k === curCat);
      }
      renameCatResetBtn.classList.toggle("pb-active", !curCat);
    }
    renamePop.classList.add("pb-show");

    const wrapRect = wrap.getBoundingClientRect();
    const scaleX = wrap.offsetWidth > 0 ? wrapRect.width / wrap.offsetWidth : 1;
    const scaleY = wrap.offsetHeight > 0 ? wrapRect.height / wrap.offsetHeight : 1;
    const anchorRect = anchorEl ? anchorEl.getBoundingClientRect() : null;

    let relX = clientX != null ? (clientX - wrapRect.left) / scaleX : anchorRect ? (anchorRect.left - wrapRect.left) / scaleX : 12;
    let relY = clientY != null ? (clientY - wrapRect.top) / scaleY : anchorRect ? (anchorRect.bottom - wrapRect.top) / scaleY + 4 : 12;

    const popW = renamePop.offsetWidth || 240;
    const popH = renamePop.offsetHeight || 82;
    const maxW = wrap.offsetWidth || 600;
    const maxH = wrap.offsetHeight || 400;

    relX = Math.max(4, Math.min(relX, maxW - popW - 4));
    if (relY + popH > maxH - 4) {
      relY = Math.max(4, relY - popH - 6);
    }
    renamePop.style.left = `${Math.round(relX)}px`;
    renamePop.style.top = `${Math.round(relY)}px`;

    renameInput.focus();
    renameInput.select();
  }

  async function commitRename() {
    if (!renameState.visible) return;
    const en = renameState.en;
    const newZh = renameInput.value.trim();
    closeRenamePopover();
    if (!en) return;

    let finalZh = newZh;
    try {
      if (renameFn) {
        const res = await renameFn(en, newZh);
        if (destroyed) return;
        if (res && typeof res.zh === "string") {
          finalZh = res.zh.trim();
        }
      } else if (!newZh && lookupFn) {
        const res = await lookupFn([en]);
        if (destroyed) return;
        const map = res && res.translations ? res.translations : res || {};
        finalZh = (hasOwn(map, en) ? map[en] : "") || "";
      }
    } catch {
      if (destroyed) return;
      setNotice("保存译名失败", "warn", 3000);
      return;
    }

    const normTarget = normalizeEn(en);
    let updated = 0;
    for (const blk of state.blocks) {
      if (normalizeEn(blk.en) === normTarget) {
        blk.zh = finalZh;
        updated++;
      }
    }
    if (updated > 0) {
      renderBlocks();
      emitChange();
    }
    setNotice(
      newZh ? "已更新自定义译名" : finalZh ? "已恢复自动译名" : "已清除自定义译名",
      "info",
      2200
    );
  }

  body.addEventListener("contextmenu", (e) => {
    const tag = e.target && e.target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    const item = e.target.closest(".pb-tag-item, .pb-sent-item");
    if (!item || !wrap.contains(item) || !item.dataset.id) return;
    e.preventDefault();
    e.stopPropagation();

    const block = findBlock(item.dataset.id);
    if (!block) return;
    if (hasChinese(block.en)) {
      setNotice("中文块译成英文后再改译名", "info", 2200);
      return;
    }
    openRenamePopover(block, e.clientX, e.clientY, item);
  });

  renameInput.addEventListener("compositionstart", () => {
    renameComposing = true;
  });
  renameInput.addEventListener("compositionend", () => {
    renameComposing = false;
  });
  renameInput.addEventListener("keydown", (e) => {
    if (renameComposing || e.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      commitRename();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeRenamePopover();
    }
  });

  function onDocPointerDownRename(e) {
    if (destroyed || !renameState.visible) return;
    if (renamePop.contains(e.target)) return;
    closeRenamePopover();
  }
  document.addEventListener("pointerdown", onDocPointerDownRename, true);

  renameCatRow.addEventListener("click", async (e) => {
    const btn = e.target.closest(".pb-cat-btn");
    if (!btn || !renameState.visible) return;
    const en = renameState.en;
    const key = btn.dataset.cat || "";
    if (!en) return;

    let finalCat = key;
    if (setCatFn) {
      try {
        const res = await setCatFn(en, key);
        if (destroyed) return;
        if (res && typeof res.cat === "string") {
          finalCat = res.cat.trim();
        }
      } catch {
        if (destroyed) return;
        setNotice("保存分类失败", "warn", 3000);
        return;
      }
    }

    const nk = normalizeCatKey(en);
    if (nk) {
      if (finalCat && CATEGORY_KEY_SET.has(finalCat)) {
        catMap.set(nk, finalCat);
      } else {
        catMap.delete(nk);
      }
    }
    for (const [k, b] of renameCatBtns) {
      b.classList.toggle("pb-active", k === finalCat);
    }
    renameCatResetBtn.classList.toggle("pb-active", !finalCat);
    renderBlocks();
    setNotice(finalCat ? "已更新分类" : "已恢复自动分类", "info", 2000);
  });

  // ---------- 最终提示词文本框直接编辑（600ms 防抖重新分块，保留译文与停用） ----------
  outTextarea.addEventListener("input", () => {
    state.dirty = true;
    state.out = outTextarea.value;
    updateCounts();
    emitChange();

    if (textareaTimer) clearTimeout(textareaTimer);
    textareaTimer = setTimeout(() => {
      textareaTimer = null;
      reparseFromTextarea();
    }, 600);
  });

  outTextarea.addEventListener("blur", () => {
    if (textareaTimer) {
      clearTimeout(textareaTimer);
      textareaTimer = null;
      reparseFromTextarea();
    }
    if (outTextarea.value !== state.out) {
      outTextarea.value = state.out;
    }
  });

  function reparseFromTextarea() {
    const text = outTextarea.value;
    // 记录已有译文映射与原停用块
    const zhMap = new Map();
    const offEntries = [];
    state.blocks.forEach((b, idx) => {
      const key = normalizeEn(b.en);
      if (key && b.zh) zhMap.set(key, b.zh);
      if (b.off) {
        offEntries.push({ idx, key, block: { ...b } });
      }
    });

    pushHistory();
    const info = analyzeCleanup(text, { clean: state.clean });
    const parsed = info.blocks;
    const activeKeys = new Set();
    for (const b of parsed) {
      const key = normalizeEn(b.en);
      activeKeys.add(key);
      if (zhMap.has(key)) {
        b.zh = zhMap.get(key);
      }
    }

    // 保留未重新手打进文本框的原停用块，使停用状态不丢失
    for (const entry of offEntries) {
      if (!activeKeys.has(entry.key)) {
        const pos = Math.min(entry.idx, parsed.length);
        parsed.splice(pos, 0, entry.block);
      }
    }

    state.blocks = parsed;
    state.dirty = true;
    state.out = serialize(state.blocks, { clean: state.clean });
    // 文本框有焦点时不改写内容，避免打断输入与光标跳动；失焦时再同步回写
    if (document.activeElement !== outTextarea && outTextarea.value !== state.out) {
      outTextarea.value = state.out;
    }
    renderCleanupInfo(info.notes, info.extraTags, state.clean);
    renderDuplicates();
    updateCounts();
    renderBlocks();
    emitChange();

    const missingZh = state.blocks.filter((b) => !b.zh && !b.off && !hasChinese(b.en));
    if (missingZh.length > 0) {
      lookupBlocks(missingZh);
    }
    const missingCat = state.blocks.filter((b) => b.zh && b.kind !== "sentence" && !hasChinese(b.en));
    if (missingCat.length > 0) {
      lookupMissingCategories(missingCat);
    }

    if (pendingTranslated !== null) {
      const queued = pendingTranslated;
      pendingTranslated = null;
      applyTranslatedNow(queued);
    }
  }

  // ---------- 工具条操作 ----------
  bannerBtn.addEventListener("click", () => {
    if (state.lock && state.dirty && state.pendingDraft !== null) {
      const nextDraft = state.pendingDraft;
      state.pendingDraft = null;
      autoReloadDraft(nextDraft);
      return;
    }
    if (state.prevGroup !== null) {
      pushHistory();
      state.blocks = cloneBlocks(state.prevGroup.blocks);
      state.dirty = true;
      state.prevGroup = null;
      hidePopoverImmediate();
      closeRenamePopover();
      syncOutputAndDuplicates(true);
      renderBlocks();
      emitChange();
    }
  });

  btnCopyAll.addEventListener("click", () => {
    copyToClipboard(state.out);
    const old = btnCopyAll.textContent;
    btnCopyAll.textContent = "已复制";
    setTimeout(() => {
      btnCopyAll.textContent = old;
    }, 1200);
  });

  btnResetDraft.addEventListener("click", () => {
    pushHistory();
    state.dirty = false;
    state.pendingDraft = null;
    state.prevGroup = null;
    const info = analyzeCleanup(state.draft, { clean: state.clean });
    state.blocks = info.blocks;
    renderCleanupInfo(info.notes, info.extraTags, state.clean);
    syncOutputAndDuplicates(true);
    renderBlocks();
    emitChange();
    fillTranslationsForDraft(state.blocks, { autoModel: false });
    setNotice("已恢复原稿");
  });

  let clearConfirmArmed = false;
  let clearConfirmTimer = null;

  function resetClearButton() {
    clearConfirmArmed = false;
    if (clearConfirmTimer) {
      clearTimeout(clearConfirmTimer);
      clearConfirmTimer = null;
    }
    btnClearAll.textContent = "清空";
    btnClearAll.classList.remove("pb-btn-clean-off");
  }

  btnClearAll.addEventListener("click", () => {
    if (!clearConfirmArmed) {
      clearConfirmArmed = true;
      btnClearAll.textContent = "确认清空？";
      btnClearAll.classList.add("pb-btn-clean-off");
      clearConfirmTimer = setTimeout(() => {
        clearConfirmTimer = null;
        if (!destroyed) resetClearButton();
      }, 3000);
      return;
    }
    resetClearButton();
    pushHistory();
    hidePopoverImmediate();
    closeRenamePopover();
    closeDropdown();
    state.blocks = [];
    commitMutation({ markDirty: true, recordHistory: true });
    setNotice("已清空（可撤销）");
  });

  btnToggleClean.addEventListener("click", () => {
    state.clean = !state.clean;
    updateCleanButton();
    if (!state.dirty) {
      const zhMap = new Map();
      for (const b of state.blocks) {
        const key = normalizeEn(b.en);
        if (key && b.zh) zhMap.set(key, b.zh);
      }
      const info = analyzeCleanup(state.draft, { clean: state.clean });
      for (const b of info.blocks) {
        const key = normalizeEn(b.en);
        if (key && zhMap.has(key)) b.zh = zhMap.get(key);
      }
      state.blocks = info.blocks;
      renderCleanupInfo(info.notes, info.extraTags, state.clean);
      hidePopoverImmediate();
      closeRenamePopover();
      syncOutputAndDuplicates(true);
      renderBlocks();
      emitChange();
      const missingZh = state.blocks.filter((b) => !b.zh && !b.off && !hasChinese(b.en));
      if (missingZh.length > 0) {
        lookupBlocks(missingZh);
      }
    } else {
      syncOutputAndDuplicates(true);
      renderCleanupInfo(detectWarnings(state.out), 0, state.clean);
      emitChange();
    }
  });

  btnToggleLock.addEventListener("click", () => {
    state.lock = !state.lock;
    updateLockButton();
    if (state.lock) {
      if (!state.dirty) {
        state.dirty = true;
        updateCounts();
      }
      emitChange();
      return;
    }
    if (state.dirty && state.pendingDraft !== null) {
      const nextDraft = state.pendingDraft;
      state.pendingDraft = null;
      autoReloadDraft(nextDraft);
    } else {
      updateCounts();
      emitChange();
    }
  });

  function doUndo() {
    if (undoStack.length === 0) return;
    redoStack.push({
      dirty: state.dirty,
      draft: state.draft,
      blocks: cloneBlocks(state.blocks),
    });
    const prev = undoStack.pop();
    state.dirty = prev.dirty;
    state.draft = prev.draft;
    state.blocks = prev.blocks;
    state.prevGroup = null;
    hidePopoverImmediate();
    syncOutputAndDuplicates(true);
    renderBlocks();
    updateHistoryButtons();
    emitChange();
  }

  function doRedo() {
    if (redoStack.length === 0) return;
    undoStack.push({
      dirty: state.dirty,
      draft: state.draft,
      blocks: cloneBlocks(state.blocks),
    });
    const next = redoStack.pop();
    state.dirty = next.dirty;
    state.draft = next.draft;
    state.blocks = next.blocks;
    state.prevGroup = null;
    hidePopoverImmediate();
    syncOutputAndDuplicates(true);
    renderBlocks();
    updateHistoryButtons();
    emitChange();
  }

  btnUndo.addEventListener("click", doUndo);
  btnRedo.addEventListener("click", doRedo);

  wrap.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && focusCat && !renameState.visible && !popState.visible && !editingId) {
      focusCat = "";
      syncFocusUI();
      return;
    }
    // 输入框原生撤销保留给输入框自己
    const tag = e.target && e.target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey) {
      if (e.key.toLowerCase() === "z" && !e.shiftKey) {
        e.preventDefault();
        doUndo();
      } else if (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey)) {
        e.preventDefault();
        doRedo();
      }
    }
  });

  btnTranslateAll.addEventListener("click", async () => {
    const enTargets = state.blocks.filter((b) => !b.zh && !b.translating && !hasChinese(b.en));
    const zhTargets = getPendingZhBlocks();
    if (enTargets.length === 0 && zhTargets.length === 0) {
      setNotice("所有积木都已翻译");
      return;
    }
    btnTranslateAll.disabled = true;
    try {
      if (enTargets.length > 0) {
        await fillTranslationsForDraft(enTargets, { autoModel: true, forceUserAction: true });
      }
      if (zhTargets.length > 0 && !destroyed) {
        btnTranslateAll.disabled = true;
        await translateAllPendingZh();
      }
    } finally {
      if (!destroyed) btnTranslateAll.disabled = false;
    }
  });

  async function translateAllPendingZh() {
    if (translatingZhBatch) return;
    const pending = getPendingZhBlocks();
    if (pending.length === 0) return;

    const gen = draftGen;
    const snapshots = [];
    const uniqueItems = [];
    const seen = new Set();
    for (const b of pending) {
      const t = b.en.trim();
      if (!t) continue;
      snapshots.push({ id: b.id, en: b.en, key: t });
      b.translating = true;
      b.untranslated = false;
      if (!seen.has(t)) {
        seen.add(t);
        uniqueItems.push(t);
      }
    }
    if (uniqueItems.length === 0) return;

    translatingZhBatch = true;
    renderBlocks();
    setNotice(`正在翻译 ${uniqueItems.length} 项中文积木…`, "info", 0);

    try {
      const resolved = {};
      if (lookupZhFn) {
        try {
          const lRes = await lookupZhFn(uniqueItems);
          const lMap = lRes && lRes.translations ? lRes.translations : lRes || {};
          for (const k of uniqueItems) {
            if (hasOwn(lMap, k) && lMap[k]) resolved[k] = lMap[k];
          }
        } catch {
          // ignore lookup failure, fallback to model
        }
      }
      if (destroyed || gen !== draftGen) return;

      const needModel = uniqueItems.filter((k) => !resolved[k]);
      let noClip = false;
      let unsupportedClip = false;
      let modelErrMsg = "";

      if (needModel.length > 0) {
        if (!translateFn) {
          modelErrMsg = "未配置翻译服务，已保留中文原文";
        } else {
          try {
            const tRes = await translateFn(needModel, "zh2en", { interactive: true });
            if (destroyed || gen !== draftGen) return;
            if (tRes && tRes.noClip) {
              noClip = true;
            } else {
              if (tRes && tRes.unsupportedClip) unsupportedClip = true;
              const tMap = tRes && tRes.translations ? tRes.translations : {};
              for (const k of needModel) {
                if (hasOwn(tMap, k) && tMap[k]) resolved[k] = tMap[k];
              }
            }
          } catch (err) {
            if (destroyed || gen !== draftGen) return;
            modelErrMsg = `翻译失败：${err && err.message ? err.message : "请重试"}`;
          }
        }
      }

      let successCount = 0;
      let failCount = 0;
      for (const snap of snapshots) {
        const blk = findBlock(snap.id);
        if (!blk || blk.en !== snap.en) continue;
        const hit = resolved[snap.key];
        if (hit && applyZh2EnToBlock(blk, snap.key, hit)) {
          successCount++;
        } else {
          blk.translating = false;
          blk.untranslated = true;
          failCount++;
        }
      }

      commitMutation({ markDirty: true, recordHistory: false });

      if (noClip) {
        setNotice("接上 CLIP 才能翻译中文积木", "warn", 4500);
      } else if (unsupportedClip && successCount === 0) {
        // index.js 已通过 setNotice 提示编码器不支持翻译（8 秒），不覆盖
      } else if (modelErrMsg && successCount === 0) {
        setNotice(modelErrMsg, "warn", 4500);
      } else if (failCount > 0) {
        setNotice(`已翻译 ${successCount} 项，${failCount} 项未翻译（下次出图再试）`, "warn", 4500);
      } else if (successCount > 0) {
        setNotice(`已翻译 ${successCount} 项中文积木`, "info", 2800);
      } else {
        setNotice("", "info", 0);
      }
    } finally {
      translatingZhBatch = false;
    }
  }

  // ---------- 添加输入框 + 中文下拉词库候选 + IME 处理 ----------
  function closeDropdown() {
    ddItems = [];
    ddActiveIdx = -1;
    dropdown.classList.remove("pb-show");
    dropdown.textContent = "";
  }

  function renderDropdown(items) {
    ddItems = items || [];
    ddActiveIdx = -1;
    dropdown.textContent = "";
    if (ddItems.length === 0) {
      dropdown.classList.remove("pb-show");
      return;
    }
    const frag = document.createDocumentFragment();
    ddItems.forEach((it, idx) => {
      const row = document.createElement("div");
      row.className = "pb-dd-item";
      row.dataset.ddIdx = String(idx);
      const zhSpan = document.createElement("span");
      zhSpan.className = "pb-dd-zh";
      zhSpan.textContent = it.zh;
      const enSpan = document.createElement("span");
      enSpan.className = "pb-dd-en";
      enSpan.textContent = it.en;
      row.appendChild(zhSpan);
      row.appendChild(enSpan);
      frag.appendChild(row);
    });
    dropdown.appendChild(frag);
    dropdown.classList.add("pb-show");
  }

  function updateDropdownActive() {
    const rows = dropdown.querySelectorAll(".pb-dd-item");
    rows.forEach((row, idx) => {
      row.classList.toggle("pb-dd-active", idx === ddActiveIdx);
      if (idx === ddActiveIdx && typeof row.scrollIntoView === "function") {
        row.scrollIntoView({ block: "nearest" });
      }
    });
  }

  /**
   * 按块类型插入到正确位置：
   * - 标签：插到最后一个标签块之后（没有标签则插到最前）
   * - 句子：加到末尾
   */
  function insertBlockByKind(block) {
    if (block.kind === "sentence") {
      state.blocks.push(block);
      return;
    }
    let lastTagIdx = -1;
    for (let i = state.blocks.length - 1; i >= 0; i--) {
      if (state.blocks[i].kind !== "sentence") {
        lastTagIdx = i;
        break;
      }
    }
    if (lastTagIdx !== -1) {
      state.blocks.splice(lastTagIdx + 1, 0, block);
    } else {
      state.blocks.unshift(block);
    }
  }

  function pickDropdownItem(item) {
    if (!item) return;
    closeDropdown();
    addInput.value = "";
    pushHistory();
    const kind = shouldBeSentence(item.en, item.en) ? "sentence" : "tag";
    const blk = {
      id: nextBlockId(),
      kind,
      en: item.en,
      zh: item.zh,
      w: 1,
      off: false,
      translating: false,
      untranslated: false,
    };
    insertBlockByKind(blk);
    commitMutation({ markDirty: true });
    if (kind === "tag") lookupMissingCategories([blk]);
  }

  dropdown.addEventListener("mousedown", (e) => {
    // 阻止 blur 先触发关闭
    e.preventDefault();
    const row = e.target.closest(".pb-dd-item");
    if (!row) return;
    const idx = parseInt(row.dataset.ddIdx, 10);
    if (ddItems[idx]) pickDropdownItem(ddItems[idx]);
  });

  addInput.addEventListener("compositionstart", () => {
    isComposing = true;
  });
  addInput.addEventListener("compositionend", () => {
    isComposing = false;
    triggerSearch();
  });

  function triggerSearch() {
    const q = addInput.value.trim();
    if (!q || !hasChinese(q) || !searchFn) {
      closeDropdown();
      return;
    }
    if (searchTimer) clearTimeout(searchTimer);
    const gen = ++searchGen;
    searchTimer = setTimeout(async () => {
      try {
        const res = await searchFn(q, 12);
        if (gen !== searchGen || destroyed) return;
        const list = Array.isArray(res) ? res : Array.isArray(res?.items) ? res.items : [];
        renderDropdown(list);
      } catch {
        if (gen === searchGen) closeDropdown();
      }
    }, 100);
  }

  addInput.addEventListener("input", () => {
    if (!isComposing) triggerSearch();
  });

  addInput.addEventListener("blur", () => {
    setTimeout(closeDropdown, 120);
  });

  addInput.addEventListener("keydown", (e) => {
    // 严防中文输入法组字时的回车触发添加
    if (isComposing || e.isComposing || e.keyCode === 229) {
      return;
    }

    if (ddItems.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        ddActiveIdx = (ddActiveIdx + 1) % ddItems.length;
        updateDropdownActive();
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        ddActiveIdx = ddActiveIdx <= 0 ? ddItems.length - 1 : ddActiveIdx - 1;
        updateDropdownActive();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        closeDropdown();
        return;
      }
      if (e.key === "Enter" && ddActiveIdx >= 0 && ddItems[ddActiveIdx]) {
        e.preventDefault();
        pickDropdownItem(ddItems[ddActiveIdx]);
        return;
      }
    }

    if (e.key === "Enter") {
      e.preventDefault();
      const raw = addInput.value.trim();
      closeDropdown();
      if (!raw) return;
      addInput.value = "";
      addManualInput(raw);
    }
  });

  async function addManualInput(raw) {
    if (!hasChinese(raw)) {
      const info = analyzeCleanup(raw, { clean: state.clean });
      const parsed = info.blocks;
      if (parsed.length === 0) return;
      pushHistory();
      for (const blk of parsed) {
        insertBlockByKind(blk);
      }
      if (info.notes.length > 0 || info.extraTags > 0 || !state.clean) {
        renderCleanupInfo(info.notes, info.extraTags, state.clean);
      }
      commitMutation({ markDirty: true });
      fillTranslationsForDraft(parsed, { autoModel: true });
      return;
    }

    // 逗号 / 顿号隔开的多个中文词：各成一块
    let rawItems = [raw];
    if (!/[!?。！？]|\.(?!\d)/.test(raw)) {
      const splitItems = raw
        .split(/[,，、]/)
        .map((t) => t.trim())
        .filter(Boolean);
      if (splitItems.length > 1) {
        rawItems = splitItems;
      }
    }

    const gen = draftGen;
    const prepared = rawItems
      .map((item) => {
        const unwrapped = unwrapWholeWeight(item);
        const text = (unwrapped.en || item).trim();
        return {
          text,
          w: unwrapped.w,
          kind: shouldBeSentence(text, "") ? "sentence" : "tag",
        };
      })
      .filter((x) => x.text);

    if (prepared.length === 0) return;

    // 先查 zh2en 缓存 + 词库完全相等反查，不 POST 模型翻译任务
    let cachedMap = {};
    if (lookupZhFn) {
      try {
        const uniqueZh = [...new Set(prepared.map((p) => p.text))];
        const res = await lookupZhFn(uniqueZh);
        if (destroyed || gen !== draftGen) return;
        cachedMap = res && res.translations ? res.translations : res || {};
      } catch {
        if (destroyed || gen !== draftGen) return;
        cachedMap = {};
      }
    }

    pushHistory();
    for (const item of prepared) {
      const blk = {
        id: nextBlockId(),
        kind: item.kind,
        en: item.text,
        zh: "",
        w: item.w,
        off: false,
        translating: false,
        untranslated: false,
      };
      const hit = hasOwn(cachedMap, item.text) ? cachedMap[item.text] : "";
      if (hit) {
        applyZh2EnToBlock(blk, item.text, hit);
      }
      insertBlockByKind(blk);
    }
    commitMutation({ markDirty: true });
  }

  // ---------- 词库查词与批量模型翻译 ----------
  async function lookupBlocks(targetBlocks) {
    if (!lookupFn || !targetBlocks || targetBlocks.length === 0) return [];
    const gen = draftGen;
    const snapshots = [];
    const texts = [];
    const seen = new Set();
    for (const b of targetBlocks) {
      const t = b.en.trim();
      if (!t) continue;
      snapshots.push({ id: b.id, en: b.en });
      if (!seen.has(t)) {
        seen.add(t);
        texts.push(t);
      }
    }
    if (texts.length === 0) return [];

    let map = {};
    try {
      const res = await lookupFn(texts);
      map = res && res.translations ? res.translations : res || {};
    } catch {
      map = {};
    }
    if (destroyed || gen !== draftGen) return [];

    let changed = false;
    const stillMissing = [];
    for (const snap of snapshots) {
      const blk = findBlock(snap.id);
      if (!blk || blk.en !== snap.en) continue;
      const hit = map[blk.en] || map[blk.en.trim()];
      if (hit) {
        if (blk.zh !== hit) {
          blk.zh = hit;
          changed = true;
        }
      } else if (!blk.zh && !hasChinese(blk.en)) {
        stillMissing.push({ id: blk.id, en: blk.en });
      }
    }
    if (changed) {
      renderBlocks();
      emitChange();
    }
    return stillMissing;
  }

  async function fillTranslationsForDraft(targetBlocks, { autoModel = true, forceUserAction = false } = {}) {
    const gen = draftGen;
    const missingSnaps = await lookupBlocks(targetBlocks);
    if (destroyed || gen !== draftGen) return;
    if (!autoModel || missingSnaps.length === 0 || !translateFn) return;
    // 图中接有能追到本节点的 PromptBlocksAnnotate 节点时，不再自动 POST 翻译（用户手点“全局翻译”仍可执行）
    if (!forceUserAction && hasAnnotateNodeFn && hasAnnotateNodeFn()) return;

    const uniqueTexts = [];
    const seen = new Set();
    for (const snap of missingSnaps) {
      const t = snap.en.trim();
      if (t && !seen.has(t)) {
        seen.add(t);
        uniqueTexts.push(t);
      }
    }
    if (uniqueTexts.length === 0) return;

    setNotice(`正在翻译 ${uniqueTexts.length} 项未命中词库的条目…`, "info", 0);
    btnTranslateAll.disabled = true;
    try {
      const res = await translateFn(uniqueTexts, "en2zh", {
        waitForIdleQueue: !forceUserAction,
      });
      if (destroyed || gen !== draftGen) return;
      if (res && res.noClip) {
        setNotice("接上 CLIP 才能翻译句子", "warn", 5000);
        return;
      }
      const map = res && res.translations ? res.translations : {};
      let updated = 0;
      for (const snap of missingSnaps) {
        const blk = findBlock(snap.id);
        // 按 id + 当时的 en 严格校验，用户已删/已改则丢弃
        if (!blk || blk.en !== snap.en) continue;
        const hit = map[snap.en] || map[snap.en.trim()];
        if (hit && !blk.zh) {
          blk.zh = hit;
          updated++;
        }
      }
      if (updated > 0) {
        renderBlocks();
        emitChange();
        setNotice(`已补充 ${updated} 条译文`, "info", 3000);
      } else if (!(res && res.unsupportedClip)) {
        setNotice("", "info", 0);
      }
    } catch (err) {
      if (!destroyed && gen === draftGen) {
        setNotice(`翻译未完成：${err && err.message ? err.message : "请重试"}`, "warn", 5000);
      }
    } finally {
      btnTranslateAll.disabled = false;
    }
  }

  function applyNewDraft(text, recordHistory = false) {
    const draftStr = text == null ? "" : String(text);
    if (recordHistory) pushHistory();
    draftGen++;
    pendingTranslated = null;
    state.draft = draftStr;
    state.pendingDraft = null;
    state.dirty = false;
    const info = analyzeCleanup(draftStr, { clean: state.clean });
    state.blocks = info.blocks;
    renderCleanupInfo(info.notes, info.extraTags, state.clean);
    hidePopoverImmediate();
    closeRenamePopover();
    syncOutputAndDuplicates(true);
    renderBlocks();
    emitChange();
    if (state.blocks.length > 0) {
      fillTranslationsForDraft(state.blocks, { autoModel: true });
    }
  }

  /**
   * 应用 PromptBlocksAnnotate 返回的译文映射（精确匹配 en，只补 zh 为空的块，
   * 不算修改、不进撤销、不改 dirty）。
   */
  function applyAnnotations(annotMap) {
    if (destroyed || !annotMap || typeof annotMap !== "object") return 0;
    let updated = 0;
    for (const blk of state.blocks) {
      if (String(blk.zh || "").trim()) continue;
      if (hasChinese(blk.en)) continue;
      const rawEn = blk.en;
      const trimmedEn = rawEn.trim();
      const hit = hasOwn(annotMap, rawEn)
        ? annotMap[rawEn]
        : hasOwn(annotMap, trimmedEn)
          ? annotMap[trimmedEn]
          : "";
      if (typeof hit === "string" && hit.trim()) {
        blk.zh = hit.trim();
        updated++;
      }
    }
    if (updated > 0) {
      renderBlocks();
      emitChange();
    }
    return updated;
  }

  /**
   * 应用 PromptBlocksAnnotate / lookup 返回的分类映射（仅放内存，不算修改、不进撤销、不改 dirty）。
   */
  function applyCategories(catObj) {
    if (destroyed || !catObj || typeof catObj !== "object") return 0;
    const updated = mergeCategories(catObj);
    if (updated > 0) {
      renderBlocks();
    }
    return updated;
  }

  function applyTranslatedNow(map) {
    if (destroyed || !map || typeof map !== "object") return 0;
    let changed = false;
    let updated = 0;
    for (const blk of state.blocks) {
      if (blk.off || !hasChinese(blk.en)) continue;
      const origZh = blk.en.trim();
      const hit = hasOwn(map, blk.en)
        ? map[blk.en]
        : hasOwn(map, origZh)
          ? map[origZh]
          : "";
      if (typeof hit === "string" && hit.trim()) {
        if (applyZh2EnToBlock(blk, origZh, hit)) {
          changed = true;
          updated++;
        }
      } else if (!blk.untranslated || blk.translating) {
        blk.translating = false;
        blk.untranslated = true;
        changed = true;
      }
    }
    if (changed) {
      commitMutation({ markDirty: state.dirty, recordHistory: false, updateTextarea: true });
    }
    return updated;
  }

  /**
   * 应用 PromptBlocks.run 返回的中译英映射；不进撤销历史。
   * 若用户此刻正在文本框打字（有焦点且 600ms 防抖未到），等防抖结束后再应用。
   */
  function applyTranslated(translatedMap) {
    if (destroyed || !translatedMap || typeof translatedMap !== "object") return 0;
    const isTypingInTextarea =
      typeof document !== "undefined" &&
      document.activeElement === outTextarea &&
      textareaTimer !== null;
    if (isTypingInTextarea) {
      pendingTranslated = Object.assign(pendingTranslated || {}, translatedMap);
      return 0;
    }
    return applyTranslatedNow(translatedMap);
  }

  function autoReloadDraft(draftStr) {
    state.prevGroup = { blocks: cloneBlocks(state.blocks), dirty: true };
    applyNewDraft(draftStr, true);
    updateCounts();
  }

  // ---------- 外部 API ----------
  function setDraft(text, { force = false } = {}) {
    const draftStr = text == null ? "" : String(text);
    if (!state.dirty || force) {
      state.prevGroup = null;
      applyNewDraft(draftStr, false);
      return;
    }
    if (draftStr === state.draft) return;
    if (state.lock) {
      state.pendingDraft = draftStr;
      updateCounts();
    } else {
      autoReloadDraft(draftStr);
    }
  }

  function loadState(saved) {
    if (!saved || typeof saved !== "object") return;
    draftGen++;
    pendingTranslated = null;
    state.dirty = Boolean(saved.dirty);
    state.clean = saved.clean === false || saved.opts?.clean === false ? false : true;
    state.lock = Boolean(saved.lock || saved.opts?.lock);
    updateCleanButton();
    updateLockButton();
    state.draft = typeof saved.draft === "string" ? saved.draft : "";
    state.pendingDraft = null;
    state.prevGroup = null;
    const draftInfo = !state.dirty && state.draft ? analyzeCleanup(state.draft, { clean: state.clean }) : null;
    if (Array.isArray(saved.blocks) && saved.blocks.length > 0) {
      // 重新编号：页面刷新后编号计数从头开始，沿用旧编号会和新块撞号
      state.blocks = cloneBlocks(saved.blocks.map((b) => ({ ...b, id: "" })));
    } else if (typeof saved.out === "string" && saved.out) {
      state.blocks = parse(saved.out, { clean: state.clean });
    } else if (draftInfo) {
      state.blocks = draftInfo.blocks;
    } else if (state.draft) {
      state.blocks = parse(state.draft, { clean: state.clean });
    } else {
      state.blocks = [];
    }
    undoStack = [];
    redoStack = [];
    hidePopoverImmediate();
    closeRenamePopover();
    syncOutputAndDuplicates(true);
    if (draftInfo) {
      renderCleanupInfo(draftInfo.notes, draftInfo.extraTags, state.clean);
    } else {
      renderCleanupInfo(detectWarnings(state.out), 0, state.clean);
    }
    renderBlocks();
    updateHistoryButtons();
    lookupMissingCategories(state.blocks);
  }

  function getState() {
    return {
      dirty: state.dirty,
      clean: state.clean,
      lock: state.lock,
      draft: state.draft,
      blocks: stripTransient(state.blocks),
      out: state.out,
    };
  }

  function destroy() {
    destroyed = true;
    pendingTranslated = null;
    clearPopHideTimer();
    closeRenamePopover();
    if (textareaTimer) clearTimeout(textareaTimer);
    if (searchTimer) clearTimeout(searchTimer);
    if (noticeTimer) clearTimeout(noticeTimer);
    if (catRenderRaf !== null) {
      const caf = typeof cancelAnimationFrame === "function" ? cancelAnimationFrame : clearTimeout;
      caf(catRenderRaf);
      catRenderRaf = null;
    }
    if (clearConfirmTimer) clearTimeout(clearConfirmTimer);
    document.removeEventListener("pointerdown", onDocPointerDownFocus, true);
    document.removeEventListener("mouseup", onDocMouseUp);
    document.removeEventListener("pointermove", onDocPointerMove);
    document.removeEventListener("pointerup", onDocPointerUp);
    document.removeEventListener("pointerdown", onDocPointerDownRename, true);
  }

  // 初始渲染
  syncOutputAndDuplicates(true);
  renderBlocks();

  return {
    getState,
    setDraft,
    loadState,
    setNotice,
    applyAnnotations,
    applyCategories,
    applyTranslated,
    renderCleanupInfo,
    destroy,
  };
}

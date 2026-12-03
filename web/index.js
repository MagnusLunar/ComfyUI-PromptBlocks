/**
 * ComfyUI-PromptBlocks 前端适配层（薄封装）。
 *
 * 负责：
 * - 通过 addDOMWidget 在 PromptBlocks 节点中嵌入 ui.js 编辑器
 * - 管理隐藏 state 控件序列化与 node.properties.pb_view 视图恢复
 * - 处理 onExecuted 新草稿、队列空闲等待与局部祖先子图翻译（/prompt，不改随机种子）
 */

import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { createEditor } from "./ui.js";
import { draftFingerprint } from "./model.js";

const DEFAULT_WIDTH = 760;
const DEFAULT_HEIGHT = 700;
const TRANSLATE_EXEC_TIMEOUT_MS = 120000;
const TRANSLATE_TOTAL_TIMEOUT_MS = 30 * 60 * 1000;
const QUEUE_WAIT_TIMEOUT_MS = 300000;

const activeEditors = new Set();
const unsupportedClipNotified = new WeakSet();
const UNSUPPORTED_CLIP_MSG =
  "接的文本编码器不支持翻译（需要 Krea2 / Qwen 这类能生成文字的编码器），只用词库翻译";
let annotateListenerBound = false;

function notifyUnsupportedClip(editor) {
  if (!editor || unsupportedClipNotified.has(editor)) return;
  unsupportedClipNotified.add(editor);
  editor.setNotice?.(UNSUPPORTED_CLIP_MSG, "warn", 8000);
}

function ensureAnnotateListener() {
  if (annotateListenerBound) return;
  annotateListenerBound = true;
  api.addEventListener("executed", (ev) => {
    const out = ev?.detail?.output;
    if (!out) return;
    if (Array.isArray(out.pb_error) && out.pb_error.includes("unsupported_clip")) {
      for (const ed of activeEditors) {
        try {
          notifyUnsupportedClip(ed);
        } catch {
          // ignore single editor failure
        }
      }
    }
    let annotMap = null;
    if (Array.isArray(out.annot) && out.annot.length > 0) {
      const raw = out.annot[0];
      if (typeof raw === "string") {
        try {
          annotMap = JSON.parse(raw);
        } catch {
          annotMap = null;
        }
      } else if (raw && typeof raw === "object") {
        annotMap = raw;
      }
    }
    let catsMap = null;
    if (Array.isArray(out.cats) && out.cats.length > 0) {
      const rawCats = out.cats[0];
      if (typeof rawCats === "string") {
        try {
          catsMap = JSON.parse(rawCats);
        } catch {
          catsMap = null;
        }
      } else if (rawCats && typeof rawCats === "object") {
        catsMap = rawCats;
      }
    }
    if ((!annotMap || typeof annotMap !== "object") && (!catsMap || typeof catsMap !== "object")) return;
    for (const ed of activeEditors) {
      try {
        if (annotMap && typeof annotMap === "object") ed.applyAnnotations?.(annotMap);
        if (catsMap && typeof catsMap === "object") ed.applyCategories?.(catsMap);
      } catch {
        // ignore single editor failure
      }
    }
  });
}

function getGraphLink(graph, linkId) {
  if (!graph || linkId == null || !graph.links) return null;
  if (graph.links instanceof Map) {
    return graph.links.get(linkId) || graph.links.get(Number(linkId)) || null;
  }
  return graph.links[linkId] || graph.links[String(linkId)] || null;
}

function getGraphNodeById(graph, nodeId) {
  if (!graph || nodeId == null) return null;
  if (typeof graph.getNodeById === "function") {
    const hit = graph.getNodeById(nodeId) || graph.getNodeById(Number(nodeId));
    if (hit) return hit;
  }
  if (Array.isArray(graph._nodes)) {
    const target = String(nodeId);
    return graph._nodes.find((n) => n && String(n.id) === target) || null;
  }
  return null;
}

/**
 * 检查图中是否存在 PromptBlocksAnnotate 节点，且其 text 输入沿连线向上能追到本节点
 * （隔着 Reroute / 切换节点等中间节点也算，追不到就当没有）。
 */
function hasConnectedAnnotateNode(pbNode) {
  const graph = pbNode?.graph || app.graph;
  const nodes = graph?._nodes;
  if (!graph || !Array.isArray(nodes)) return false;

  const targetId = String(pbNode.id);
  for (const n of nodes) {
    if (!n) continue;
    const cls = n.type || n.comfyClass || "";
    if (cls !== "PromptBlocksAnnotate") continue;

    const textIn = Array.isArray(n.inputs)
      ? n.inputs.find((inp) => inp && inp.name === "text")
      : null;
    if (!textIn || textIn.link == null) continue;

    const firstLink = getGraphLink(graph, textIn.link);
    if (!firstLink || firstLink.origin_id == null) continue;

    const queue = [String(firstLink.origin_id)];
    const visited = new Set([String(n.id)]);
    while (queue.length > 0) {
      const curId = queue.shift();
      if (curId === targetId) return true;
      if (visited.has(curId)) continue;
      visited.add(curId);

      const curNode = getGraphNodeById(graph, curId);
      if (!curNode || !Array.isArray(curNode.inputs)) continue;
      for (const inp of curNode.inputs) {
        if (!inp || inp.link == null) continue;
        const lk = getGraphLink(graph, inp.link);
        if (!lk || lk.origin_id == null) continue;
        const upId = String(lk.origin_id);
        if (!visited.has(upId)) {
          queue.push(upId);
        }
      }
    }
  }
  return false;
}

function deepCloneJson(obj) {
  try {
    return JSON.parse(JSON.stringify(obj));
  } catch {
    return null;
  }
}

/** 送进后端的 state：不带译文和 id，补中文 / 改译名就不会让下次运行白白重算。 */
function stateForBackend(payload) {
  const clean = payload?.clean !== false;
  const lock = Boolean(payload?.lock);
  if (payload?.dirty) {
    const obj = {
      v: 1,
      dirty: true,
      draft: "",
      src: draftFingerprint(payload.draft || ""),
      blocks: (payload.blocks || []).map((b) => ({ kind: b.kind, en: b.en, w: b.w, off: !!b.off })),
      out: payload.out,
    };
    if (!clean || lock) {
      const opts = {};
      if (!clean) opts.clean = false;
      if (lock) opts.lock = true;
      obj.opts = opts;
    }
    return JSON.stringify(obj);
  }
  // 没改过但关了整理（或锁定）：只存 opts，不存 out，后端照常走“没改过”分支原样输出 draft
  if (!clean || lock) {
    const opts = {};
    if (!clean) opts.clean = false;
    if (lock) opts.lock = true;
    return JSON.stringify({ opts });
  }
  return "";
}

function buildNodeStatePayload(st) {
  const clean = st.clean !== false;
  const lock = Boolean(st.lock);
  if (st.dirty) {
    return {
      v: 1,
      dirty: true,
      clean,
      lock,
      draft: st.draft,
      blocks: st.blocks,
      out: st.out,
    };
  }
  return {
    v: 1,
    clean,
    lock,
    draft: st.draft,
    blocks: st.blocks,
  };
}

/** 旧工作流多一个“使用积木”开关，值会错位：按内容找 state，不靠位置。 */
function findSavedState(info, stateWidget) {
  const named = info?.widgets_values_named?.state;
  const list = Array.isArray(info?.widgets_values) ? info.widgets_values : [];
  for (const v of [named, ...list, stateWidget?.value]) {
    if (
      typeof v === "string" &&
      v.trim().startsWith("{") &&
      (v.includes('"blocks"') || v.includes('"opts"'))
    ) {
      return v.trim();
    }
  }
  return "";
}

function hideStateWidget(widget) {
  if (!widget) return;
  widget.hidden = true;
  widget.computeSize = () => [0, -4];
  widget.draw = () => {};
  if (widget.inputEl) {
    widget.inputEl.style.display = "none";
    widget.inputEl.readOnly = true;
  }
  const origSerialize = widget.serializeValue;
  widget.serializeValue = function (...args) {
    if (typeof origSerialize === "function") {
      try {
        return origSerialize.apply(this, args);
      } catch {
        // fallback below
      }
    }
    return this.value == null ? "" : String(this.value);
  };
}

/**
 * 从 graphToPrompt() 的 output 中只沿连线向上收集指定节点的祖先子图。
 */
function collectAncestors(graphOutput, rootNodeId) {
  const sub = {};
  const queue = [String(rootNodeId)];
  const visited = new Set();

  while (queue.length > 0) {
    const id = queue.shift();
    if (visited.has(id)) continue;
    visited.add(id);

    const def = graphOutput[id];
    if (!def) continue;
    sub[id] = deepCloneJson(def) || def;

    const inputs = def.inputs || {};
    for (const val of Object.values(inputs)) {
      if (
        Array.isArray(val) &&
        val.length >= 2 &&
        (typeof val[0] === "string" || typeof val[0] === "number")
      ) {
        const upId = String(val[0]);
        if (graphOutput[upId] && !visited.has(upId)) {
          queue.push(upId);
        }
      }
    }
  }
  return sub;
}

async function isQueueIdle() {
  try {
    const resp = await api.fetchApi("/queue");
    if (!resp.ok) return true;
    const data = await resp.json();
    const running = Array.isArray(data?.queue_running) ? data.queue_running.length : 0;
    const pending = Array.isArray(data?.queue_pending) ? data.queue_pending.length : 0;
    return running === 0 && pending === 0;
  } catch {
    return true;
  }
}

function waitForQueueIdle(shouldCancel) {
  return new Promise(async (resolve) => {
    if (shouldCancel() || (await isQueueIdle())) {
      resolve();
      return;
    }

    let settled = false;
    let pollTimer = null;
    let maxTimer = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      api.removeEventListener("status", onStatus);
      if (pollTimer) clearInterval(pollTimer);
      if (maxTimer) clearTimeout(maxTimer);
      resolve();
    };

    const onStatus = (ev) => {
      if (shouldCancel()) {
        finish();
        return;
      }
      const rem = ev?.detail?.exec_info?.queue_remaining;
      if (rem === 0) {
        finish();
      }
    };

    api.addEventListener("status", onStatus);
    pollTimer = setInterval(async () => {
      if (shouldCancel() || (await isQueueIdle())) {
        finish();
      }
    }, 3000);
    maxTimer = setTimeout(finish, QUEUE_WAIT_TIMEOUT_MS);
  });
}

async function fetchLookup(texts) {
  try {
    const resp = await api.fetchApi("/prompt_blocks/lookup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ texts }),
    });
    if (!resp.ok) return { translations: {} };
    return await resp.json();
  } catch {
    return { translations: {} };
  }
}

async function fetchLookupZh(texts) {
  try {
    const resp = await api.fetchApi("/prompt_blocks/lookup_zh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ texts }),
    });
    if (!resp.ok) return { translations: {} };
    return await resp.json();
  } catch {
    return { translations: {} };
  }
}

async function fetchRename(en, zh) {
  try {
    const resp = await api.fetchApi("/prompt_blocks/rename", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ en, zh }),
    });
    if (!resp.ok) return { ok: false, en, zh: "" };
    return await resp.json();
  } catch {
    return { ok: false, en, zh: "" };
  }
}

async function fetchSetCat(en, cat) {
  try {
    const resp = await api.fetchApi("/prompt_blocks/set_cat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ en, cat }),
    });
    if (!resp.ok) return { ok: false, en, cat: "" };
    return await resp.json();
  } catch {
    return { ok: false, en, cat: "" };
  }
}

async function fetchSearch(q, limit = 12) {
  try {
    const qs = new URLSearchParams({ q: String(q || ""), limit: String(limit) });
    const resp = await api.fetchApi(`/prompt_blocks/search?${qs.toString()}`);
    if (!resp.ok) return { items: [] };
    return await resp.json();
  } catch {
    return { items: [] };
  }
}

/**
 * 提交仅含 clip 祖先 + PromptBlocksTranslate 的轻量局部图到 /prompt。
 * 绝不调用 app.queuePrompt（避免改动工作流随机种子）。
 */
async function runLocalTranslate(node, items, direction, shouldCancel) {
  const clipInput = Array.isArray(node.inputs)
    ? node.inputs.find((inp) => inp && inp.name === "clip")
    : null;
  if (!clipInput || clipInput.link == null) {
    return { translations: {}, missing: items, noClip: true };
  }

  let promptData;
  try {
    promptData = await app.graphToPrompt();
  } catch (err) {
    throw new Error(`无法导出节点图：${err?.message || err}`);
  }

  const output = promptData?.output || {};
  const selfDef = output[String(node.id)];
  const clipRef = selfDef?.inputs?.clip;
  if (!Array.isArray(clipRef) || clipRef.length < 2 || !output[String(clipRef[0])]) {
    return { translations: {}, missing: items, noClip: true };
  }

  const subPrompt = collectAncestors(output, clipRef[0]);
  let translateNodeId = "pb_translate_node";
  let suffix = 1;
  while (Object.prototype.hasOwnProperty.call(subPrompt, translateNodeId)) {
    translateNodeId = `pb_translate_node_${suffix++}`;
  }

  subPrompt[translateNodeId] = {
    class_type: "PromptBlocksTranslate",
    inputs: {
      clip: [String(clipRef[0]), clipRef[1]],
      items: JSON.stringify(items),
      direction,
    },
  };

  // 先挂事件监听并缓冲，避免极快响应（如缓存命中）在收到 prompt_id 前就到达
  let targetPromptId = null;
  const bufferedEvents = [];
  let settled = false;
  let resolveWait;
  let rejectWait;

  const waitPromise = new Promise((resolve, reject) => {
    resolveWait = resolve;
    rejectWait = reject;
  });

  let execTimeoutId = null;
  let totalTimeoutId = null;
  const cleanup = () => {
    if (execTimeoutId) {
      clearTimeout(execTimeoutId);
      execTimeoutId = null;
    }
    if (totalTimeoutId) {
      clearTimeout(totalTimeoutId);
      totalTimeoutId = null;
    }
    api.removeEventListener("execution_start", onStart);
    api.removeEventListener("executed", onExecuted);
    api.removeEventListener("execution_error", onError);
    api.removeEventListener("execution_interrupted", onInterrupted);
  };

  const armExecTimeout = () => {
    if (execTimeoutId || settled) return;
    execTimeoutId = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        rejectWait(new Error("翻译执行超时（120 秒）"));
      }
    }, TRANSLATE_EXEC_TIMEOUT_MS);
  };

  const handleEvent = (type, detail) => {
    if (settled) return;
    if (!targetPromptId) {
      bufferedEvents.push({ type, detail });
      return;
    }
    if (!detail || detail.prompt_id !== targetPromptId) return;

    if (type === "execution_start") {
      armExecTimeout();
    } else if (type === "executed" && String(detail.node) === translateNodeId) {
      settled = true;
      cleanup();
      try {
        const raw = detail.output?.result?.[0];
        const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
        const outObj = parsed || { translations: {}, missing: items };
        if (Array.isArray(detail.output?.pb_error) && detail.output.pb_error.includes("unsupported_clip")) {
          outObj.unsupportedClip = true;
          notifyUnsupportedClip(node?._pbEditor);
        }
        resolveWait(outObj);
      } catch (err) {
        rejectWait(new Error(`解析翻译结果失败：${err?.message || err}`));
      }
    } else if (type === "execution_error") {
      settled = true;
      cleanup();
      const msg = detail.exception_message || "翻译节点执行出错";
      rejectWait(new Error(msg));
    } else if (type === "execution_interrupted") {
      settled = true;
      cleanup();
      rejectWait(new Error("翻译已被中断"));
    }
  };

  const onStart = (ev) => handleEvent("execution_start", ev?.detail);
  const onExecuted = (ev) => handleEvent("executed", ev?.detail);
  const onError = (ev) => handleEvent("execution_error", ev?.detail);
  const onInterrupted = (ev) => handleEvent("execution_interrupted", ev?.detail);

  api.addEventListener("execution_start", onStart);
  api.addEventListener("executed", onExecuted);
  api.addEventListener("execution_error", onError);
  api.addEventListener("execution_interrupted", onInterrupted);

  // 总等待上限 30 分钟；120 秒执行超时仅在收到本 prompt_id 的 execution_start 后启动
  totalTimeoutId = setTimeout(() => {
    if (!settled) {
      settled = true;
      cleanup();
      rejectWait(new Error("翻译等待超时（30 分钟）"));
    }
  }, TRANSLATE_TOTAL_TIMEOUT_MS);

  try {
    const resp = await api.fetchApi("/prompt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: subPrompt,
        client_id: api.clientId,
      }),
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => "");
      throw new Error(`提交翻译失败 (${resp.status}) ${errText.slice(0, 120)}`);
    }

    const data = await resp.json();
    if (data?.error) {
      const msg = typeof data.error === "string" ? data.error : data.error?.message || "请求被拒绝";
      throw new Error(msg);
    }

    targetPromptId = data?.prompt_id;
    if (!targetPromptId) {
      throw new Error("服务端未返回 prompt_id");
    }

    // 回放缓冲事件
    for (const ev of bufferedEvents) {
      handleEvent(ev.type, ev.detail);
      if (settled) break;
    }
    bufferedEvents.length = 0;

    if (shouldCancel() && !settled) {
      settled = true;
      cleanup();
      return { translations: {}, missing: items };
    }
  } catch (err) {
    if (!settled) {
      settled = true;
      cleanup();
      rejectWait(err);
    }
  }

  return await waitPromise;
}

app.registerExtension({
  name: "ComfyUI.PromptBlocks",

  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "PromptBlocks") return;

    const origOnNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const ret = origOnNodeCreated ? origOnNodeCreated.apply(this, arguments) : undefined;
      const node = this;

      node.properties = node.properties || {};
      const stateWidget = Array.isArray(node.widgets)
        ? node.widgets.find((w) => w.name === "state")
        : null;
      hideStateWidget(stateWidget);

      const container = document.createElement("div");
      container.style.width = "100%";
      container.style.height = "100%";
      container.style.minHeight = "260px";
      container.style.overflow = "hidden";
      container.style.display = "flex";
      container.style.flexDirection = "column";

      // 阻止滚轮、键盘与指针事件冒泡到 LiteGraph 画布
      container.addEventListener(
        "wheel",
        (e) => {
          e.stopPropagation();
        },
        { passive: true }
      );
      // 编辑器里的按键不给 ComfyUI 当快捷键；只放行 Ctrl+Enter（运行）和 Ctrl+S（保存）
      const stopKey = (e) => {
        const key = String(e.key || "").toLowerCase();
        if ((e.ctrlKey || e.metaKey) && (key === "enter" || key === "s")) return;
        e.stopPropagation();
      };
      container.addEventListener("keydown", stopKey);
      container.addEventListener("keyup", stopKey);
      container.addEventListener("keypress", stopKey);
      container.addEventListener("mousedown", (e) => e.stopPropagation());
      container.addEventListener("pointerdown", (e) => e.stopPropagation());
      container.addEventListener("contextmenu", (e) => e.stopPropagation());

      ensureAnnotateListener();

      let removed = false;
      let syncingFromConfig = false;

      const syncStateToNode = (st) => {
        if (syncingFromConfig || removed) return;
        node.properties = node.properties || {};
        const payload = buildNodeStatePayload(st);
        if (stateWidget) {
          stateWidget.value = stateForBackend(payload);
        }
        node.properties.pb_view = deepCloneJson(payload);
      };

      const editor = createEditor(container, {
        onChange: syncStateToNode,
        lookup: fetchLookup,
        lookupZh: fetchLookupZh,
        rename: fetchRename,
        setCat: fetchSetCat,
        search: fetchSearch,
        hasAnnotateNode: () => hasConnectedAnnotateNode(node),
        translate: async (items, direction, opts = {}) => {
          const clipInput = Array.isArray(node.inputs)
            ? node.inputs.find((inp) => inp && inp.name === "clip")
            : null;
          if (!clipInput || clipInput.link == null) {
            editor.setNotice("接上 CLIP 才能翻译句子", "warn");
            return { translations: {}, missing: items, noClip: true };
          }
          if (opts.waitForIdleQueue) {
            await waitForQueueIdle(() => removed);
            if (removed) return { translations: {}, missing: items };
          }
          return await runLocalTranslate(node, items, direction, () => removed);
        },
      });

      activeEditors.add(editor);
      node._pbEditor = editor;
      node._pbContainer = container;
      node._pbStateWidget = stateWidget;
      node._pbMarkRemoved = () => {
        removed = true;
      };
      node._pbSetSyncing = (flag) => {
        syncingFromConfig = flag;
      };

      const domWidget = node.addDOMWidget("prompt_blocks_editor", "pb_editor", container, {
        serialize: false,
        hideOnZoom: false,
        hideInPanel: true,
      });
      if (domWidget) {
        // 选中节点时，前端右侧属性面板会把控件宽度改成面板宽度，画布上的编辑器跟着变窄：不进面板，并锁住宽度（始终用节点宽度）
        try {
          domWidget.options = Object.assign(domWidget.options || {}, { hideInPanel: true });
          Object.defineProperty(domWidget, "width", { configurable: true, get: () => undefined, set: () => {} });
        } catch {
          // 新版前端不允许改就算了
        }
      }

      const updateContainerHeight = () => {
        const h = Math.max(280, (node.size?.[1] || DEFAULT_HEIGHT) - 96);
        container.style.height = `${h}px`;
      };

      if (domWidget) {
        domWidget.computeSize = (width) => [
          Math.max(420, width || DEFAULT_WIDTH),
          Math.max(280, (node.size?.[1] || DEFAULT_HEIGHT) - 96),
        ];
      }

      if (!node.size || node.size[0] < 400 || node.size[1] < 400) {
        node.setSize([DEFAULT_WIDTH, DEFAULT_HEIGHT]);
      }
      updateContainerHeight();

      const origOnResize = node.onResize;
      node.onResize = function (size) {
        const r = origOnResize ? origOnResize.apply(this, arguments) : undefined;
        updateContainerHeight();
        return r;
      };

      return ret;
    };

    const origOnConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function (info) {
      const ret = origOnConfigure ? origOnConfigure.apply(this, arguments) : undefined;
      const editor = this._pbEditor;
      const stateWidget = this._pbStateWidget;
      if (!editor) return ret;

      this._pbSetSyncing?.(true);
      try {
        let restored = false;
        let savedClean = true;
        let savedLock = false;
        const rawState = findSavedState(info, stateWidget);
        if (stateWidget) stateWidget.value = rawState;
        if (rawState) {
          try {
            const parsed = JSON.parse(rawState);
            if (parsed && typeof parsed === "object") {
              if (parsed.opts && typeof parsed.opts === "object" && parsed.opts.clean === false) {
                savedClean = false;
              }
              if (parsed.opts?.lock === true || parsed.lock === true) {
                savedLock = true;
              }
              if (parsed.dirty && typeof parsed.out === "string") {
                // 译文、草稿在 pb_view 里；输出一致就用它，不一致（旧文件 / 手改）才用 state
                const full = this.properties?.pb_view;
                const src = full && full.dirty && full.out === parsed.out ? full : parsed;
                editor.loadState(
                  deepCloneJson({
                    ...src,
                    clean: savedClean,
                    lock: Boolean(src.lock || src.opts?.lock || savedLock),
                  })
                );
                restored = true;
              }
            }
          } catch {
            // 损坏的 state 回退到 pb_view（开关默认开）
            savedClean = true;
            savedLock = false;
          }
        }

        if (!restored) {
          if (stateWidget) {
            stateWidget.value = stateForBackend({ dirty: false, clean: savedClean, lock: savedLock });
          }
          const view = this.properties?.pb_view;
          if (view && typeof view === "object") {
            const copy = deepCloneJson(view);
            editor.loadState({
              dirty: false,
              clean: savedClean,
              lock: Boolean(copy?.lock || copy?.opts?.lock || savedLock),
              draft: copy?.draft || "",
              blocks: Array.isArray(copy?.blocks) ? copy.blocks : [],
            });
          } else {
            editor.loadState({ dirty: false, clean: savedClean, lock: savedLock, draft: "", blocks: [] });
          }
        }
      } finally {
        this._pbSetSyncing?.(false);
      }

      if (this._pbContainer) {
        const h = Math.max(280, (this.size?.[1] || DEFAULT_HEIGHT) - 96);
        this._pbContainer.style.height = `${h}px`;
      }
      return ret;
    };

    const origOnSerialize = nodeType.prototype.onSerialize;
    nodeType.prototype.onSerialize = function (o) {
      const ret = origOnSerialize ? origOnSerialize.apply(this, arguments) : undefined;
      const editor = this._pbEditor;
      const stateWidget = this._pbStateWidget;
      if (editor) {
        const st = editor.getState();
        const payload = buildNodeStatePayload(st);
        o.properties = o.properties || {};
        if (stateWidget) stateWidget.value = stateForBackend(payload);
        o.properties.pb_view = deepCloneJson(payload);
        // 确保序列化数组中的 state 值与最新一致
        if (stateWidget && Array.isArray(this.widgets) && Array.isArray(o.widgets_values)) {
          const idx = this.widgets.indexOf(stateWidget);
          if (idx !== -1 && idx < o.widgets_values.length) {
            o.widgets_values[idx] = stateWidget.value;
          }
        }
      }
      return ret;
    };

    const origOnExecuted = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (message) {
      const ret = origOnExecuted ? origOnExecuted.apply(this, arguments) : undefined;
      if (this._pbEditor && message) {
        if (Array.isArray(message.translated) && message.translated.length > 0) {
          const rawTrans = message.translated[0];
          let transMap = null;
          if (typeof rawTrans === "string") {
            try {
              transMap = JSON.parse(rawTrans);
            } catch {
              transMap = null;
            }
          } else if (rawTrans && typeof rawTrans === "object") {
            transMap = rawTrans;
          }
          if (transMap && typeof transMap === "object") {
            this._pbEditor.applyTranslated?.(transMap);
          }
        }
        if (Array.isArray(message.pb_error) && message.pb_error.includes("unsupported_clip")) {
          notifyUnsupportedClip(this._pbEditor);
        }
        if (Array.isArray(message.draft) && message.draft.length > 0) {
          const draft = message.draft[0] == null ? "" : String(message.draft[0]);
          this._pbEditor.setDraft(draft);
        }
      }
      return ret;
    };

    const origOnRemoved = nodeType.prototype.onRemoved;
    nodeType.prototype.onRemoved = function () {
      this._pbMarkRemoved?.();
      if (this._pbEditor) {
        activeEditors.delete(this._pbEditor);
        this._pbEditor.destroy();
        this._pbEditor = null;
      }
      return origOnRemoved ? origOnRemoved.apply(this, arguments) : undefined;
    };
  },
});

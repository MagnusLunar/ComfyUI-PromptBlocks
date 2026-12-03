/**
 * ComfyUI-PromptBlocks 纯逻辑模型（无 DOM、无外部依赖，可用 Node 直接单测）。
 *
 * 权重语法严格对齐 KJNodes 的 Krea2PromptWeight：
 *   正则：\(([^():]+):(-?\d*\.?\d+)\)
 *   加权文字中不能出现 '('、')'、':'；同一短语出现多处会被一起加权。
 */

const WEIGHT_SPAN_RE_SRC = "\\(([^():]+):(-?\\d*\\.?\\d+)\\)";
const WHOLE_WEIGHT_RE = /^\(([^():]+):(-?\d*\.?\d+)\)([.!?])?$/;
const TERMINAL_CHAR_RE = /^[.!?]$/;
const ENDS_WITH_TERMINAL_RE = /[.!?]$/;
const WORD_CHAR_RE = /[A-Za-z0-9_'\-]/;
const STARTS_UPPER_RE = /^[A-Z]/;
const PARA_SENTENCE_STARTER_RE =
  /^(?:In|On|At|Behind|Under|With|While|As|When|From|Beside|Her|His|She|He|They|The|A|An)(?:\b|$)/;

// 新拆分规则词表（与 parse.py 严格一致）
const CLAUSE_WORDS = new Set(
  (
    "she he her his they them their it its i you we him hers theirs " +
    "is are was were be been being has have had does do did can will would could should may might " +
    "the a an this that these those who which where while whose"
  ).split(" ")
);
const SUBJ_WORDS = new Set(
  "she he her his they their it its the a an this these those".split(" ")
);
const CONTINUE_STARTERS = new Set(
  "with by in on at under over behind beside near from into onto against through across along while as".split(" ")
);
const CONJ_LIST_RE = /^(?:and|or|but|nor)\b/i;

// normalize 用正则与映射表（与 parse.py 严格一致）
const FULLWIDTH_OTHER_MAP = {
  "“": '"',
  "”": '"',
  "‘": "'",
  "’": "'",
  "、": ",",
  "\u3000": " ",
};
const FULLWIDTH_OTHER_RE = /[\uFF02-\uFF1E\uFF20-\uFF5E\u3000\u3001\u201c\u201d\u2018\u2019]/g;
const CN_TERMINAL_MAP = {
  "。": ".",
  "！": "!",
  "？": "?",
};
const CN_TERMINAL_RE = /[。！？]/g;
const CN_TERMINAL_FOLLOW_RE = /^[A-Za-z0-9\u4e00-\u9fff(]/;
const PARA_SEP_RE = /\r?\n[ \t]*(?:\r?\n)+/g;
const SEMI_PART_TERMINAL_RE = /[!?]|(?<!\d)\.(?!\d)/;
const LORA_TAG_RE = /<(?:lora|lyco|hypernet):[^>]+>/gi;
const BREAK_RE = /(?<![A-Za-z0-9_])BREAK(?![A-Za-z0-9_])/g;
const WEIGHT_COLON_SPACE_RE = /\(([^():]+):[ \t]+(-?(?:\d+\.?\d*|\.\d+))\)/g;
const DOTS_4PLUS_RE = /\.{4,}/g;
const DOTS_2_RE = /(?<!\.)\.\.(?!\.)/g;
const DOT_COMMA_RE = /(\.{3}|(?<!\.)\.(?!\.))[ \t]*,+/g;
const COMMA_DOT_RE = /,+[ \t]*(\.{3}|(?<!\.)\.(?!\.))/g;
const MULTI_COMMA_RE = /,(?:[ \t]*,)+/g;
const LEAD_COMMA_RE = /^[ \t]*,+[ \t]*/;
const TRAIL_COMMA_RE = /[ \t]*,+[ \t]*$/;
const SPACE_BEFORE_PUNCT_LETTER_RE = /[ \t]+(\.{3}|[,.!?;])([A-Za-z])/g;
const SPACE_BEFORE_PUNCT_RE = /[ \t]+([,.!?;])/g;
const SPACE_AFTER_COMMA_RE = /((?<!\d),|,(?!\d))([^\s])/g;
const SPACE_AFTER_SEMI_RE = /;([A-Za-z])/g;
const LOWER_DOT_UPPER_RE = /([a-z])\.([A-Z])/g;
const SD_UNSUPPORTED_RE = /(?<!\\)\[[^\[\]]*[|:][^\[\]]*(?<!\\)\]/g;
const FAKE_WEIGHT_RE = /(?<!\\)\(([^():]*?\b\d+(?:\.\d+)?):(\d+(?:\.\d+)?)\)/g;
const ABBREV_END_RE = /(?<![A-Za-z])(?:e\.g|i\.e|etc|vs|mr|mrs|ms|dr|st)$/i;
const HAS_WORD_CHAR_RE = /[A-Za-z0-9\u4e00-\u9fff]/;
const TRAILING_PERIODS_RE = /\.+$/;

let _idSeq = 1;

/**
 * 生成唯一块 ID。
 */
export function nextBlockId() {
  return `pb_${_idSeq++}`;
}

/**
 * 规范化英文文本用于词库/译文匹配：小写、下划线转空格、折叠空白。
 */
export function normalizeEn(text) {
  if (!text) return "";
  return String(text).replace(/_/g, " ").trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * 分类分组定义（顺序与颜色按统一约定）。
 */
export const CATEGORIES = [
  { key: "person", zh: "人物", color: "#f472b6" },
  { key: "outfit", zh: "服装", color: "#a78bfa" },
  { key: "expression", zh: "表情", color: "#facc15" },
  { key: "action", zh: "动作", color: "#16a34a" },
  { key: "camera", zh: "镜头", color: "#22d3ee" },
  { key: "scene", zh: "场景环境", color: "#60a5fa" },
  { key: "style", zh: "画风质量", color: "#fb923c" },
  { key: "prop", zh: "道具", color: "#a3e635" },
  { key: "r18", zh: "R18", color: "#ef4444" },
];

export const CATEGORY_KEY_SET = new Set(CATEGORIES.map((c) => c.key));

/**
 * 规范化分类查表键：去整体权重括号、下划线换空格、小写、合并空白。
 */
export function normalizeCatKey(text) {
  if (!text) return "";
  const { en } = unwrapWholeWeight(String(text));
  return normalizeEn(en);
}

/**
 * 权重数值规范化（最多两位小数，消除 -0）。
 */
export function roundWeight(w) {
  const n = Number(w);
  if (!Number.isFinite(n)) return 1;
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * 权重格式化字符串（最多两位小数，去尾零）。
 */
export function formatWeight(w) {
  const r = roundWeight(w);
  if (Number.isInteger(r)) return String(r);
  return r.toFixed(2).replace(/\.?0+$/, "");
}

/**
 * 校验文本是否符合 Krea2PromptWeight 整块加权要求。
 * @returns {{ ok: boolean, reason: string }}
 */
export function canWeight(en) {
  const s = typeof en === "string" ? en.trim() : "";
  if (!s) {
    return { ok: false, reason: "内容为空，不能加权" };
  }
  if (s.includes("(") || s.includes(")")) {
    return { ok: false, reason: "包含括号，不能加权（Krea2 语法不支持括号嵌套）" };
  }
  if (s.includes(":")) {
    return { ok: false, reason: "包含冒号，不能加权（会与权重冒号冲突）" };
  }
  return { ok: true, reason: "" };
}

/**
 * 扫描文本中所有合法的 Krea2 加权短语 `(phrase:num)`。
 * @returns {Array<{ start: number, end: number, phrase: string, weight: number, raw: string }>}
 */
export function parseWeightedSpans(text) {
  if (!text || typeof text !== "string") return [];
  const re = new RegExp(WEIGHT_SPAN_RE_SRC, "g");
  const spans = [];
  let m;
  while ((m = re.exec(text)) !== null) {
    const numStr = m[2];
    if (!/\d/.test(numStr)) continue;
    const w = roundWeight(parseFloat(numStr));
    if (!Number.isFinite(w)) continue;
    spans.push({
      start: m.index,
      end: m.index + m[0].length,
      phrase: m[1],
      weight: w,
      raw: m[0],
    });
  }
  return spans;
}

/**
 * 尝试把整段 `(phrase:num)` 剥离为 `{ en, w }`。
 */
export function unwrapWholeWeight(segment) {
  const s = segment.trim();
  const m = WHOLE_WEIGHT_RE.exec(s);
  if (m && /\d/.test(m[2])) {
    const inner = m[1].trim();
    const num = roundWeight(parseFloat(m[2]));
    if (inner && Number.isFinite(num)) {
      return { en: inner, w: num };
    }
  }
  return { en: s, w: 1 };
}

/**
 * 统计英文单词数（先剥去内嵌加权语法的外壳，避免权重数字误算为单词）。
 */
export function countWords(text) {
  if (!text || typeof text !== "string") return 0;
  const plain = text.replace(new RegExp(WEIGHT_SPAN_RE_SRC, "g"), "$1");
  const cleaned = plain.replace(/[^A-Za-z0-9_'\-\u4e00-\u9fff]+/g, " ").trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).filter(Boolean).length;
}

function isDigit(ch) {
  return ch >= "0" && ch <= "9";
}

function isAbbrevDot(text, dotIdx) {
  if (dotIdx <= 0 || dotIdx >= text.length || text[dotIdx] !== ".") return false;
  if (dotIdx + 1 < text.length && TERMINAL_CHAR_RE.test(text[dotIdx + 1])) return false;
  return ABBREV_END_RE.test(text.slice(0, dotIdx));
}

function isComma(ch) {
  return ch === "," || ch === "，";
}

function hasBalancedParens(text) {
  let depth = 0;
  const n = text.length;
  for (let i = 0; i < n; i++) {
    const ch = text[i];
    if (ch === "\\" && i + 1 < n && (text[i + 1] === "(" || text[i + 1] === ")")) {
      i++;
      continue;
    }
    if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth < 0) return false;
    }
  }
  return depth === 0;
}

function iterParaSpans(text) {
  const spans = [];
  let pStart = 0;
  for (const m of text.matchAll(PARA_SEP_RE)) {
    spans.push([pStart, m.index]);
    pStart = m.index + m[0].length;
  }
  spans.push([pStart, text.length]);
  return spans;
}

function findUnbalancedParens(text) {
  if (!text || (!text.includes("(") && !text.includes(")"))) return [];
  const items = [];
  const seen = new Set();

  for (const [ps, pe] of iterParaSpans(text)) {
    const stack = [];
    const bad = [];
    for (let i = ps; i < pe; i++) {
      const ch = text[i];
      if (ch === "\\" && i + 1 < pe && (text[i + 1] === "(" || text[i + 1] === ")")) {
        i++;
        continue;
      }
      if (ch === "(") {
        stack.push(i);
      } else if (ch === ")") {
        if (stack.length > 0) stack.pop();
        else bad.push(i);
      }
    }
    if (stack.length > 0) bad.push(...stack);
    if (bad.length === 0) continue;
    bad.sort((a, b) => a - b);

    for (const pos of bad) {
      let segL = pos;
      while (
        segL > ps &&
        text[segL - 1] !== "," &&
        text[segL - 1] !== "，" &&
        text[segL - 1] !== "\n" &&
        text[segL - 1] !== "\r"
      ) {
        segL--;
      }
      let segR = pos + 1;
      while (
        segR < pe &&
        text[segR] !== "," &&
        text[segR] !== "，" &&
        text[segR] !== "\n" &&
        text[segR] !== "\r"
      ) {
        segR++;
      }
      while (segL < segR && /\s/.test(text[segL])) segL++;
      while (segR > segL && /\s/.test(text[segR - 1])) segR--;
      let snippet = text.slice(segL, segR);
      if (snippet.length > 20) {
        const rel = pos - segL;
        if (rel < 20) {
          snippet = snippet.slice(0, 20).trimEnd();
        } else {
          let winStart = Math.max(0, rel - 10);
          const winEnd = Math.min(snippet.length, winStart + 20);
          winStart = Math.max(0, winEnd - 20);
          snippet = snippet.slice(winStart, winEnd).trim();
        }
      }
      if (snippet && !seen.has(snippet)) {
        seen.add(snippet);
        items.push(snippet);
      }
    }
  }

  return items;
}

function convertTaglikeSemicolons(text) {
  if (!text.includes(";")) return [text, 0];

  const semiToReplace = [];

  function checkSegment(segStart, segEnd, semiIdxs) {
    if (semiIdxs.length === 0) return;
    const bounds = [segStart, ...semiIdxs, segEnd];
    for (let idx = 0; idx < bounds.length - 1; idx++) {
      const a = idx === 0 ? bounds[idx] : bounds[idx] + 1;
      const b = bounds[idx + 1];
      const part = text.slice(a, b).trim();
      if (!part || SEMI_PART_TERMINAL_RE.test(part) || !isTaglike(part)) {
        return;
      }
    }
    semiToReplace.push(...semiIdxs);
  }

  for (const [ps, pe] of iterParaSpans(text)) {
    const trackParens = hasBalancedParens(text.slice(ps, pe));
    let depth = 0;
    let segStart = ps;
    let semiIdxs = [];
    for (let i = ps; i < pe; i++) {
      const ch = text[i];
      if (trackParens) {
        if (ch === "\\" && i + 1 < pe && (text[i + 1] === "(" || text[i + 1] === ")")) {
          i++;
          continue;
        }
        if (ch === "(") {
          depth++;
          continue;
        }
        if (ch === ")") {
          if (depth > 0) depth--;
          continue;
        }
      }
      if (depth === 0) {
        if (ch === ";") {
          semiIdxs.push(i);
        } else if (ch === "," || ch === "\n" || ch === "\r") {
          checkSegment(segStart, i, semiIdxs);
          segStart = i + 1;
          semiIdxs = [];
        }
      }
    }
    checkSegment(segStart, pe, semiIdxs);
  }

  if (semiToReplace.length === 0) return [text, 0];

  let out = text;
  for (let k = semiToReplace.length - 1; k >= 0; k--) {
    const idx = semiToReplace[k];
    let l = idx;
    while (l > 0 && (out[l - 1] === " " || out[l - 1] === "\t")) l--;
    let r = idx + 1;
    while (r < out.length && (out[r] === " " || out[r] === "\t")) r++;
    out = out.slice(0, l) + ", " + out.slice(r);
  }
  return [out, semiToReplace.length];
}

/**
 * 在单个段落内按顶层句末标点 `[.!?]`（后跟空白 / 结尾 / 逗号）切分成片段。
 * 小数点（如 `1.4`）不切，括号内部不切；`\(` `\)` 转义括号不计层级；本段括号不配对时不计层级。
 */
function splitFragmentsInParagraph(para) {
  const fragments = [];
  const len = para.length;
  const trackParens = hasBalancedParens(para);
  let depth = 0;
  let start = 0;
  let i = 0;

  while (i < len) {
    const ch = para[i];
    if (trackParens) {
      if (ch === "\\" && i + 1 < len && (para[i + 1] === "(" || para[i + 1] === ")")) {
        i += 2;
        continue;
      }
      if (ch === "(") {
        depth++;
        i++;
        continue;
      }
      if (ch === ")") {
        if (depth > 0) depth--;
        i++;
        continue;
      }
    }

    if (depth === 0 && TERMINAL_CHAR_RE.test(ch)) {
      // 小数点（前后均为数字，如 1.4）与常见缩写（e.g./Mr. 等）不切
      const prev = i > 0 ? para[i - 1] : "";
      const next = i + 1 < len ? para[i + 1] : "";
      if (ch === "." && isDigit(prev) && isDigit(next)) {
        i++;
        continue;
      }
      if (ch === "." && isAbbrevDot(para, i)) {
        i++;
        continue;
      }

      // 吸收连续句末标点，例如 "..."、"?!"
      let j = i + 1;
      while (j < len && TERMINAL_CHAR_RE.test(para[j])) {
        j++;
      }

      const after = j < len ? para[j] : "";
      const isBoundary = j === len || /\s/.test(after) || isComma(after);
      if (isBoundary) {
        const fragText = para.slice(start, j).trim();
        if (fragText) {
          fragments.push({ text: fragText, hasTerminal: true });
        }
        // 消费边界处的逗号与空白（避免留下孤立逗号或 ., ）
        let k = j;
        while (k < len && (/\s/.test(para[k]) || isComma(para[k]))) {
          k++;
        }
        start = k;
        i = k;
        continue;
      }
      i = j;
      continue;
    }
    i++;
  }

  if (start < len) {
    const rest = para.slice(start).trim();
    if (rest) {
      fragments.push({ text: rest, hasTerminal: false });
    }
  }

  return fragments;
}

/**
 * 按顶层逗号（`,` 或 `，`）切分片段；`\(` `\)` 转义括号不计层级；本段括号不配对时不计层级。
 */
function splitTopLevelCommas(text) {
  const segs = [];
  const len = text.length;
  const trackParens = hasBalancedParens(text);
  let depth = 0;
  let start = 0;
  let i = 0;

  while (i < len) {
    const ch = text[i];
    if (trackParens) {
      if (ch === "\\" && i + 1 < len && (text[i + 1] === "(" || text[i + 1] === ")")) {
        i += 2;
        continue;
      }
      if (ch === "(") {
        depth++;
        i++;
        continue;
      }
      if (ch === ")") {
        if (depth > 0) depth--;
        i++;
        continue;
      }
    }
    if (depth === 0 && isComma(ch)) {
      const part = text.slice(start, i).trim();
      if (part) segs.push(part);
      start = i + 1;
      i++;
      continue;
    }
    i++;
  }

  if (start < len) {
    const tail = text.slice(start).trim();
    if (tail) segs.push(tail);
  }
  return segs;
}

function segmentWords(seg) {
  const { en } = unwrapWholeWeight(seg);
  const plain = en.replace(new RegExp(WEIGHT_SPAN_RE_SRC, "g"), "$1");
  const cleaned = plain.replace(/[^A-Za-z0-9_'\-\u4e00-\u9fff]+/g, " ").trim();
  if (!cleaned) return [];
  return cleaned
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}

export function clauseLike(seg) {
  const ws = segmentWords(seg);
  return (
    (ws.length >= 6 && ws.some((w) => CLAUSE_WORDS.has(w))) ||
    (ws.length >= 3 && SUBJ_WORDS.has(ws[0]))
  );
}

export function isTaglike(seg) {
  const ws = segmentWords(seg);
  return (
    ws.length > 0 &&
    ws.length <= 5 &&
    !CONJ_LIST_RE.test(ws.join(" ")) &&
    !ws.some((w) => CLAUSE_WORDS.has(w))
  );
}

function continuesSentence(seg) {
  const ws = segmentWords(seg);
  return (
    ws.length > 0 &&
    (ws[0].endsWith("ing") || ws[0].endsWith("ed") || CONTINUE_STARTERS.has(ws[0]))
  );
}

function stripTagPeriod(en) {
  return en.replace(TRAILING_PERIODS_RE, "").trim();
}

function isWordAlnum(ch) {
  if (!ch || ch.length !== 1) return false;
  return (
    (ch >= "A" && ch <= "Z") ||
    (ch >= "a" && ch <= "z") ||
    (ch >= "0" && ch <= "9")
  );
}

function removeSpanClean(text, start, end) {
  const left = text.slice(0, start);
  const right = text.slice(end);

  const leftHasComma = /,[ \t]*$/.test(left);
  const rightHasComma = /^[ \t]*,/.test(right);

  if (leftHasComma && rightHasComma) {
    const newLeft = left.replace(/[ \t]*,[ \t]*$/, "");
    const newRight = right.replace(/^[ \t]+/, "");
    return newLeft + newRight;
  }

  if ((left === "" || /(?:^|\n)[ \t]*$/.test(left)) && rightHasComma) {
    const newRight = right.replace(/^[ \t]*,[ \t]*/, "");
    return left + newRight;
  }

  if ((right === "" || /^[ \t]*(?:\r?\n|$)/.test(right)) && leftHasComma) {
    const newLeft = left.replace(/[ \t]*,[ \t]*$/, "");
    return newLeft + right;
  }

  const leftHasWs = /[ \t]+$/.test(left);
  const rightHasWs = /^[ \t]+/.test(right);

  if (leftHasWs && rightHasWs) {
    return left.replace(/[ \t]+$/, "") + " " + right.replace(/^[ \t]+/, "");
  }

  if (leftHasWs && (right === "" || ",.!?;:\r\n)]".includes(right[0]))) {
    return left.replace(/[ \t]+$/, "") + right;
  }

  if (rightHasWs && (left === "" || "\n([".includes(left[left.length - 1]))) {
    return left + right.replace(/^[ \t]+/, "");
  }

  if (left && right && isWordAlnum(left[left.length - 1]) && isWordAlnum(right[0])) {
    return left + " " + right;
  }

  return left + right;
}

function iterTopLevelSegments(text) {
  const spans = [];
  const length = text.length;
  let pDepth = 0;
  let bDepth = 0;
  let segStart = 0;
  let i = 0;

  function push(s, e) {
    while (s < e && (text[s] === " " || text[s] === "\t")) s++;
    while (e > s && (text[e - 1] === " " || text[e - 1] === "\t")) e--;
    if (s < e) spans.push([s, e]);
  }

  while (i < length) {
    const ch = text[i];
    if (
      ch === "\\" &&
      i + 1 < length &&
      (text[i + 1] === "(" || text[i + 1] === ")" || text[i + 1] === "[" || text[i + 1] === "]")
    ) {
      i += 2;
      continue;
    }
    if (ch === "(") {
      pDepth++;
      i++;
      continue;
    }
    if (ch === ")") {
      if (pDepth > 0) pDepth--;
      i++;
      continue;
    }
    if (ch === "[") {
      bDepth++;
      i++;
      continue;
    }
    if (ch === "]") {
      if (bDepth > 0) bDepth--;
      i++;
      continue;
    }

    if (pDepth === 0 && bDepth === 0) {
      if (ch === "," || ch === ";" || ch === "\n" || ch === "\r") {
        push(segStart, i);
        segStart = i + 1;
        i++;
        continue;
      }
      if (TERMINAL_CHAR_RE.test(ch)) {
        const prev = i > 0 ? text[i - 1] : "";
        const nxt = i + 1 < length ? text[i + 1] : "";
        if (ch === "." && isDigit(prev) && isDigit(nxt)) {
          i++;
          continue;
        }
        if (ch === "." && isAbbrevDot(text, i)) {
          i++;
          continue;
        }
        let j = i + 1;
        while (j < length && TERMINAL_CHAR_RE.test(text[j])) j++;
        const after = j < length ? text[j] : "";
        if (j === length || /\s/.test(after) || after === "," || after === ";") {
          push(segStart, i);
          segStart = j;
          i = j;
          continue;
        }
        i = j;
        continue;
      }
    }
    i++;
  }

  push(segStart, length);
  return spans;
}

function isWholeWrapped(s, openCh, closeCh) {
  if (s.length < 2 || s[0] !== openCh || s[s.length - 1] !== closeCh) return false;
  let bs = 0;
  let k = s.length - 2;
  while (k >= 0 && s[k] === "\\") {
    bs++;
    k--;
  }
  if (bs % 2 === 1) return false;

  let depth = 0;
  const n = s.length;
  for (let i = 0; i < n; i++) {
    const ch = s[i];
    if (
      ch === "\\" &&
      i + 1 < n &&
      (s[i + 1] === "(" || s[i + 1] === ")" || s[i + 1] === "[" || s[i + 1] === "]")
    ) {
      i++;
      continue;
    }
    if (ch === openCh) {
      depth++;
    } else if (ch === closeCh) {
      depth--;
      if (depth === 0) return i === n - 1;
    }
  }
  return false;
}

function convertSdWeightSegment(seg) {
  if (seg.length < 3) return null;
  let openCh, closeCh, factor;
  if (seg[0] === "(") {
    openCh = "(";
    closeCh = ")";
    factor = 1.1;
  } else if (seg[0] === "[") {
    openCh = "[";
    closeCh = "]";
    factor = 0.9;
  } else {
    return null;
  }

  let cur = seg;
  let layers = 0;
  while (isWholeWrapped(cur, openCh, closeCh)) {
    cur = cur.slice(1, -1).trim();
    layers++;
  }

  if (layers === 0 || !cur) return null;
  if (
    cur.includes(":") ||
    cur.includes("|") ||
    cur.includes("(") ||
    cur.includes(")") ||
    cur.includes("[") ||
    cur.includes("]")
  ) {
    return null;
  }
  if (!HAS_WORD_CHAR_RE.test(cur)) return null;

  const w = roundWeight(Math.pow(factor, layers));
  return `(${cur}:${formatWeight(w)})`;
}

function subCount(str, re, repl) {
  let cnt = 0;
  const out = str.replace(re, (...args) => {
    cnt++;
    if (typeof repl === "function") return repl(...args);
    // 支持 $1 / $2 替换
    return repl.replace(/\$(\d)/g, (_, idx) => args[Number(idx)] ?? "");
  });
  return [out, cnt];
}

/**
 * 只检测不改字的防呆提示（SD 专用写法、括号比例疑似被当权重、括号不配对）。
 * @param {string} text
 * @returns {Array<object>}
 */
export function detectWarnings(text) {
  if (!text || typeof text !== "string") return [];
  const notes = [];
  const sdUnsupported = [...text.matchAll(SD_UNSUPPORTED_RE)].map((m) => m[0]);
  const fakeWeight = [...text.matchAll(FAKE_WEIGHT_RE)].map((m) => m[0]);
  const unbalanced = findUnbalancedParens(text);
  if (sdUnsupported.length > 0) {
    notes.push({ type: "sd_unsupported", items: sdUnsupported });
  }
  if (fakeWeight.length > 0) {
    notes.push({ type: "fake_weight", items: fakeWeight });
  }
  if (unbalanced.length > 0) {
    notes.push({ type: "unbalanced", items: unbalanced });
  }
  return notes;
}

/**
 * 逐字清洗提示词文本，返回 `{ text, notes }`，与 parse.py normalize 严格一致。
 * @param {string} text
 * @returns {{ text: string, notes: Array<object> }}
 */
export function normalize(text) {
  if (!text || typeof text !== "string") return { text: "", notes: [] };

  let s = text;
  let punctN = 0;
  const loraItems = [];
  let breakN = 0;
  const sdWeightItems = [];
  const sdUnsupportedItems = [];
  const fakeWeightItems = [];

  // 1a. 全角字母/数字/符号（U+FF01~U+FF5E 中除 ！/？ 外）、U+3000 空格、中文引号顿号改半角
  s = s.replace(FULLWIDTH_OTHER_RE, (ch) => {
    punctN++;
    if (Object.prototype.hasOwnProperty.call(FULLWIDTH_OTHER_MAP, ch)) {
      return FULLWIDTH_OTHER_MAP[ch];
    }
    return String.fromCharCode(ch.charCodeAt(0) - 0xfee0);
  });

  // 1b. 中文句末标点 。！？ 改半角；后紧跟字母/数字/汉字/( 时补一个空格
  s = s.replace(CN_TERMINAL_RE, (ch, offset, full) => {
    punctN++;
    const mapped = CN_TERMINAL_MAP[ch];
    const nextIdx = offset + 1;
    if (nextIdx < full.length && CN_TERMINAL_FOLLOW_RE.test(full[nextIdx])) {
      punctN++;
      return mapped + " ";
    }
    return mapped;
  });

  // 2. 删除 <lora:...> / <lyco:...> / <hypernet:...> 与独立大写 BREAK
  const loraMatches = [...s.matchAll(LORA_TAG_RE)];
  if (loraMatches.length > 0) {
    for (const m of loraMatches) loraItems.push(m[0]);
    for (let i = loraMatches.length - 1; i >= 0; i--) {
      const m = loraMatches[i];
      s = removeSpanClean(s, m.index, m.index + m[0].length);
    }
  }

  const breakMatches = [...s.matchAll(BREAK_RE)];
  if (breakMatches.length > 0) {
    breakN = breakMatches.length;
    for (let i = breakMatches.length - 1; i >= 0; i--) {
      const m = breakMatches[i];
      s = removeSpanClean(s, m.index, m.index + m[0].length);
    }
  }

  // 3. 权重括号内冒号后空格去掉
  let c = 0;
  [s, c] = subCount(s, WEIGHT_COLON_SPACE_RE, "($1:$2)");
  punctN += c;

  // 4. 重复标点清理（保留三点省略号 ...；.. -> .；4+点 -> ...；., / ,. -> .；,, -> ,；去首尾逗号）
  [s, c] = subCount(s, DOTS_4PLUS_RE, "...");
  punctN += c;
  [s, c] = subCount(s, DOTS_2_RE, ".");
  punctN += c;

  for (let round = 0; round < 3; round++) {
    let c1 = 0,
      c2 = 0,
      c3 = 0;
    [s, c1] = subCount(s, DOT_COMMA_RE, "$1");
    [s, c2] = subCount(s, COMMA_DOT_RE, "$1");
    [s, c3] = subCount(s, MULTI_COMMA_RE, ",");
    const changed = c1 + c2 + c3;
    punctN += changed;
    if (changed === 0) break;
  }

  if (LEAD_COMMA_RE.test(s)) {
    s = s.replace(LEAD_COMMA_RE, "");
    punctN++;
  }
  if (TRAIL_COMMA_RE.test(s)) {
    s = s.replace(TRAIL_COMMA_RE, "");
    punctN++;
  }

  // 5. 空格规范
  [s, c] = subCount(s, SPACE_BEFORE_PUNCT_LETTER_RE, "$1 $2");
  punctN += c;
  [s, c] = subCount(s, SPACE_BEFORE_PUNCT_RE, "$1");
  punctN += c;
  [s, c] = subCount(s, SPACE_AFTER_COMMA_RE, "$1 $2");
  punctN += c;
  [s, c] = subCount(s, SPACE_AFTER_SEMI_RE, "; $1");
  punctN += c;
  [s, c] = subCount(s, LOWER_DOT_UPPER_RE, "$1. $2");
  punctN += c;

  // 5.5 逗号片段内按分号切开均为无句末标点的 taglike 时，将分号改为 ", "
  [s, c] = convertTaglikeSemicolons(s);
  punctN += c;

  // 6. SD 专用写法检测（不改）、疑似比例被当权重检测（不改）、括号不配对检测（不改）与 SD 权重换算（整段）
  for (const m of s.matchAll(SD_UNSUPPORTED_RE)) {
    sdUnsupportedItems.push(m[0]);
  }
  for (const m of s.matchAll(FAKE_WEIGHT_RE)) {
    fakeWeightItems.push(m[0]);
  }
  const unbalancedItems = findUnbalancedParens(s);

  const segSpans = iterTopLevelSegments(s);
  const sdRepls = [];
  for (const [st, ed] of segSpans) {
    const seg = s.slice(st, ed);
    const converted = convertSdWeightSegment(seg);
    if (converted !== null && converted !== seg) {
      sdRepls.push([st, ed, seg, converted]);
    }
  }
  if (sdRepls.length > 0) {
    for (const [, , orig, conv] of sdRepls) {
      sdWeightItems.push({ from: orig, to: conv });
    }
    for (let i = sdRepls.length - 1; i >= 0; i--) {
      const [st, ed, , conv] = sdRepls[i];
      s = s.slice(0, st) + conv + s.slice(ed);
    }
  }

  const notes = [];
  if (punctN > 0) notes.push({ type: "punct", n: punctN });
  if (loraItems.length > 0) notes.push({ type: "lora", items: loraItems });
  if (breakN > 0) notes.push({ type: "break", n: breakN });
  if (sdWeightItems.length > 0) notes.push({ type: "sd_weight", items: sdWeightItems });
  if (sdUnsupportedItems.length > 0) {
    notes.push({ type: "sd_unsupported", items: sdUnsupportedItems });
  }
  if (fakeWeightItems.length > 0) {
    notes.push({ type: "fake_weight", items: fakeWeightItems });
  }
  if (unbalancedItems.length > 0) {
    notes.push({ type: "unbalanced", items: unbalancedItems });
  }

  return { text: s, notes };
}

function appendTagBlock(blocks, seg) {
  const { en: rawEn, w } = unwrapWholeWeight(seg);
  const en = stripTagPeriod(rawEn);
  if (!en) return;
  blocks.push({
    id: nextBlockId(),
    kind: "tag",
    en,
    zh: "",
    w,
    off: false,
  });
}

function appendSentenceParts(blocks, parts) {
  if (parts.length === 1) {
    const { en, w } = unwrapWholeWeight(parts[0]);
    if (en) {
      blocks.push({
        id: nextBlockId(),
        kind: "sentence",
        en,
        zh: "",
        w,
        off: false,
      });
    }
  } else if (parts.length > 1) {
    const joined = parts.join(", ");
    if (joined) {
      blocks.push({
        id: nextBlockId(),
        kind: "sentence",
        en: joined,
        zh: "",
        w: 1,
        off: false,
      });
    }
  }
}

function parseNormalized(cleaned) {
  if (!cleaned) return [];
  const normalized = cleaned.replace(/\r\n?/g, "\n");
  const paragraphs = normalized
    .split(/\n[ \t]*\n+/)
    .map((p) => p.replace(/\n/g, " ").replace(/[ \t]+/g, " ").trim())
    .filter(Boolean);

  const blocks = [];

  for (const para of paragraphs) {
    const fragments = splitFragmentsInParagraph(para);
    let prevHadTerminal = false;
    for (let fragIdx = 0; fragIdx < fragments.length; fragIdx++) {
      const frag = fragments[fragIdx];
      const segs = splitTopLevelCommas(frag.text);
      if (segs.length === 0) {
        prevHadTerminal = frag.hasTerminal;
        continue;
      }

      if (frag.hasTerminal) {
        const forceWholeSentence =
          (fragIdx > 0 && prevHadTerminal && STARTS_UPPER_RE.test(frag.text)) ||
          (fragIdx === 0 &&
            STARTS_UPPER_RE.test(frag.text) &&
            PARA_SENTENCE_STARTER_RE.test(segs[0]));

        if (forceWholeSentence) {
          appendSentenceParts(blocks, segs);
          prevHadTerminal = frag.hasTerminal;
          continue;
        }

        const firstClauseIdx = segs.findIndex((seg) => clauseLike(seg));
        if (firstClauseIdx === -1) {
          if (frag.text.endsWith("!") || frag.text.endsWith("?")) {
            // 以 ! / ? 结尾且无句子样片段：退回旧规则
            let firstLongIdx = -1;
            for (let idx = 0; idx < segs.length; idx++) {
              const { en } = unwrapWholeWeight(segs[idx]);
              if (countWords(en) >= 6) {
                firstLongIdx = idx;
                break;
              }
            }
            let sentenceStart;
            if (firstLongIdx !== -1) sentenceStart = firstLongIdx;
            else if (segs.length >= 3) sentenceStart = segs.length;
            else sentenceStart = segs.length - 1;
            for (let idx = 0; idx < sentenceStart; idx++) {
              appendTagBlock(blocks, segs[idx]);
            }
            appendSentenceParts(blocks, segs.slice(sentenceStart));
          } else if (segs.length >= 2) {
            for (const seg of segs) appendTagBlock(blocks, seg);
          } else {
            if (isTaglike(segs[0])) {
              appendTagBlock(blocks, segs[0]);
            } else {
              appendSentenceParts(blocks, segs);
            }
          }
          prevHadTerminal = frag.hasTerminal;
          continue;
        }

        const taglikeCount = segs.reduce((acc, seg) => acc + (isTaglike(seg) ? 1 : 0), 0);
        const taglistMode =
          segs.length >= 4 &&
          taglikeCount / segs.length >= 0.6 &&
          !segs.some((seg) => CONJ_LIST_RE.test(seg.trim())) &&
          !clauseLike(segs[0]);

        if (taglistMode) {
          let i = 0;
          while (i < segs.length) {
            if (clauseLike(segs[i])) {
              let j = i + 1;
              while (
                j < segs.length &&
                (clauseLike(segs[j]) || continuesSentence(segs[j]) || !isTaglike(segs[j]))
              ) {
                j++;
              }
              appendSentenceParts(blocks, segs.slice(i, j));
              i = j;
              continue;
            }
            appendTagBlock(blocks, segs[i]);
            i++;
          }
          prevHadTerminal = frag.hasTerminal;
          continue;
        }

        for (let idx = 0; idx < firstClauseIdx; idx++) {
          appendTagBlock(blocks, segs[idx]);
        }
        appendSentenceParts(blocks, segs.slice(firstClauseIdx));
      } else {
        for (const seg of segs) {
          const { en, w } = unwrapWholeWeight(seg);
          if (!en) continue;
          const kind = clauseLike(seg) || countWords(en) >= 6 ? "sentence" : "tag";
          blocks.push({
            id: nextBlockId(),
            kind,
            en,
            zh: "",
            w,
            off: false,
          });
        }
      }

      prevHadTerminal = frag.hasTerminal;
    }
  }

  return blocks;
}

/**
 * 统计旧拆分规则下会得到的标签块数，用于计算“拆出标签 N 个”。
 */
function countLegacyTags(cleaned) {
  if (!cleaned) return 0;
  const normalized = cleaned.replace(/\r\n?/g, "\n");
  const paragraphs = normalized
    .split(/\n[ \t]*\n+/)
    .map((p) => p.replace(/\n/g, " ").replace(/[ \t]+/g, " ").trim())
    .filter(Boolean);

  let tagCount = 0;
  for (const para of paragraphs) {
    const fragments = splitFragmentsInParagraph(para);
    let prevHadTerminal = false;
    for (let fragIdx = 0; fragIdx < fragments.length; fragIdx++) {
      const frag = fragments[fragIdx];
      const segs = splitTopLevelCommas(frag.text);
      if (segs.length === 0) {
        prevHadTerminal = frag.hasTerminal;
        continue;
      }
      if (frag.hasTerminal) {
        const forceWhole =
          (fragIdx > 0 && prevHadTerminal && STARTS_UPPER_RE.test(frag.text)) ||
          (fragIdx === 0 &&
            STARTS_UPPER_RE.test(frag.text) &&
            PARA_SENTENCE_STARTER_RE.test(segs[0]));
        let sentenceStart;
        if (forceWhole) {
          sentenceStart = 0;
        } else {
          let firstLongIdx = -1;
          for (let idx = 0; idx < segs.length; idx++) {
            const { en } = unwrapWholeWeight(segs[idx]);
            if (countWords(en) >= 6) {
              firstLongIdx = idx;
              break;
            }
          }
          if (firstLongIdx !== -1) sentenceStart = firstLongIdx;
          else if (segs.length >= 3) sentenceStart = segs.length;
          else sentenceStart = segs.length - 1;
        }
        tagCount += sentenceStart;
      } else {
        for (const seg of segs) {
          const { en } = unwrapWholeWeight(seg);
          if (en && countWords(en) < 6) tagCount++;
        }
      }
      prevHadTerminal = frag.hasTerminal;
    }
  }
  return tagCount;
}

/**
 * 一次性返回清洗文本、整理清单、新规则块列表以及相对旧规则多拆出的标签数。
 * 当 opts.clean === false 时跳过 normalize，仅返回原文、防呆警告与新规则块列表。
 */
export function analyzeCleanup(text, opts = {}) {
  const doClean = opts?.clean !== false;
  if (!doClean) {
    const raw = typeof text === "string" ? text : "";
    const notes = detectWarnings(raw);
    const blocks = parseNormalized(raw);
    return { text: raw, notes, blocks, extraTags: 0 };
  }
  const { text: cleaned, notes } = normalize(text);
  const blocks = parseNormalized(cleaned);
  const newTags = blocks.reduce((acc, b) => acc + (b.kind === "tag" ? 1 : 0), 0);
  const oldTags = countLegacyTags(cleaned);
  const extraTags = Math.max(0, newTags - oldTags);
  return { text: cleaned, notes, blocks, extraTags };
}

/**
 * 将提示词文本解析为积木块数组（opts.clean === false 时跳过 normalize，新拆分规则仍生效）。
 * @param {string} text
 * @param {{ clean?: boolean }} [opts]
 * @returns {Array<{ id: string, kind: "tag"|"sentence", en: string, zh: string, w: number, off: boolean }>}
 */
export function parse(text, opts = {}) {
  if (!text || typeof text !== "string") return [];
  const doClean = opts?.clean !== false;
  const cleaned = doClean ? normalize(text).text : text;
  return parseNormalized(cleaned);
}

/**
 * 将块数组序列化回提示词字符串。
 * 规则（clean 默认开）：
 * - 跳过 off 或空块
 * - clean 开：句子块无 [.!?] 结尾补 "."（带权重补在括号外）；标签接句子且前标签 isTaglike(en) 用 ". "，否则 ", "
 * - clean 关：不补句号，连接符照旧规则（上一块以 [.!?] 结尾用 " "，否则用 ", "）
 */
export function serialize(blocks, opts = {}) {
  if (!Array.isArray(blocks) || blocks.length === 0) return "";

  const doClean = opts?.clean !== false;
  const pieces = [];
  for (const b of blocks) {
    if (!b || b.off) continue;
    let en = typeof b.en === "string" ? b.en.trim() : "";
    // 清理首尾多余逗号，避免拼出 ",," 或 ".,"
    en = en.replace(/^[,，\s]+/, "").replace(/[,，\s]+$/, "");
    if (!en) continue;

    const w = roundWeight(b.w ?? 1);
    const kind = b.kind === "sentence" ? "sentence" : "tag";
    const weightOk = w !== 1 && canWeight(en).ok;
    let formatted;
    if (doClean && kind === "sentence") {
      const hasEnd = ENDS_WITH_TERMINAL_RE.test(en);
      if (weightOk) {
        formatted = `(${en}:${formatWeight(w)})${hasEnd ? "" : "."}`;
      } else {
        formatted = hasEnd ? en : `${en}.`;
      }
    } else {
      formatted = weightOk ? `(${en}:${formatWeight(w)})` : en;
    }

    pieces.push({ kind, en, text: formatted });
  }

  if (pieces.length === 0) return "";

  let out = pieces[0].text;
  for (let i = 1; i < pieces.length; i++) {
    const prev = pieces[i - 1];
    const curr = pieces[i];
    let sep;
    if (ENDS_WITH_TERMINAL_RE.test(prev.text)) {
      sep = " ";
    } else if (doClean && prev.kind === "tag" && curr.kind === "sentence") {
      sep = isTaglike(prev.en) ? ". " : ", ";
    } else {
      sep = ", ";
    }
    out += sep + curr.text;
  }
  return out;
}

/**
 * 给句子中选区 [start, end) 加 / 改 / 去（w=1）权重，自动对齐到单词边界，不允许嵌套。
 * @returns {{ ok: boolean, text?: string, start?: number, end?: number, reason?: string }}
 */
export function weightRange(en, start, end, w) {
  if (typeof en !== "string" || !en.length) {
    return { ok: false, reason: "内容为空" };
  }
  const len = en.length;
  let s = Math.max(0, Math.min(len, Math.trunc(start)));
  let e = Math.max(0, Math.min(len, Math.trunc(end)));
  if (s > e) {
    const tmp = s;
    s = e;
    e = tmp;
  }

  const targetW = roundWeight(w);
  const spans = parseWeightedSpans(en);

  // 检查是否命中或重叠已有加权短语
  const overlapping = spans.filter((sp) => {
    if (s === e) {
      return s >= sp.start && s <= sp.end;
    }
    return s < sp.end && e > sp.start;
  });

  if (overlapping.length > 1) {
    return { ok: false, reason: "选区跨越多个已加权短语，不能嵌套加权" };
  }

  if (overlapping.length === 1) {
    const sp = overlapping[0];
    // 选区完全落在已有 span 内（或刚好等于它）：修改或移除该 span 权重
    if (s >= sp.start && e <= sp.end) {
      const replacement = targetW === 1 ? sp.phrase : `(${sp.phrase}:${formatWeight(targetW)})`;
      const newText = en.slice(0, sp.start) + replacement + en.slice(sp.end);
      return {
        ok: true,
        text: newText,
        start: sp.start,
        end: sp.start + replacement.length,
      };
    }
    // 选区部分越界或包住了 span 及外部文字 -> 禁止嵌套
    return { ok: false, reason: "选区与已有加权短语重叠，不能嵌套加权" };
  }

  if (s === e) {
    return { ok: false, reason: "请先选中要加权的文字" };
  }

  // 收缩选区两端空白
  while (s < e && /\s/.test(en[s])) s++;
  while (e > s && /\s/.test(en[e - 1])) e--;
  if (s >= e) {
    return { ok: false, reason: "请先选中有效文字" };
  }

  // 对齐到单词边界（不跨过已有 span 边界）
  const leftLimit = spans.reduce((lim, sp) => (sp.end <= s ? Math.max(lim, sp.end) : lim), 0);
  const rightLimit = spans.reduce((lim, sp) => (sp.start >= e ? Math.min(lim, sp.start) : lim), len);

  if (WORD_CHAR_RE.test(en[s])) {
    while (s > leftLimit && WORD_CHAR_RE.test(en[s - 1])) {
      s--;
    }
  }
  if (WORD_CHAR_RE.test(en[e - 1])) {
    while (e < rightLimit && WORD_CHAR_RE.test(en[e])) {
      e++;
    }
  }

  // 对齐后再次收缩空白并检查是否触碰已有 span
  while (s < e && /\s/.test(en[s])) s++;
  while (e > s && /\s/.test(en[e - 1])) e--;
  if (s >= e) {
    return { ok: false, reason: "请先选中有效文字" };
  }

  for (const sp of spans) {
    if (s < sp.end && e > sp.start) {
      return { ok: false, reason: "选区与已有加权短语重叠，不能嵌套加权" };
    }
  }

  const selected = en.slice(s, e);
  const chk = canWeight(selected);
  if (!chk.ok) {
    return { ok: false, reason: chk.reason };
  }

  if (targetW === 1) {
    return { ok: true, text: en, start: s, end: e };
  }

  const wrapped = `(${selected}:${formatWeight(targetW)})`;
  const newText = en.slice(0, s) + wrapped + en.slice(e);
  return {
    ok: true,
    text: newText,
    start: s,
    end: s + wrapped.length,
  };
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 统计某个短语在纯文本中的出现次数（大小写不敏感，英文词两端检查单词边界避免误报）。
 */
function countPhraseOccurrences(plainText, phrase) {
  const target = phrase.trim();
  if (!target) return 0;
  const escaped = escapeRegExp(target);
  const startsWord = /[A-Za-z0-9_]/.test(target[0]);
  const endsWord = /[A-Za-z0-9_]/.test(target[target.length - 1]);
  const pattern = `${startsWord ? "(?<![A-Za-z0-9_])" : ""}${escaped}${endsWord ? "(?![A-Za-z0-9_])" : ""}`;
  const re = new RegExp(pattern, "gi");
  let count = 0;
  while (re.exec(plainText) !== null) {
    count++;
  }
  return count;
}

/**
 * 检查最终提示词中是否有加权短语出现多次（Krea2 会把所有出现位置一起加权）。
 * @returns {Array<{ phrase: string, count: number, message: string }>}
 */
export function duplicates(blocks) {
  const finalText = serialize(blocks);
  if (!finalText) return [];

  const spans = parseWeightedSpans(finalText);
  if (spans.length === 0) return [];

  // 把所有 (phrase:w) 还原成 phrase，统计纯文本出现总次数
  const plainText = finalText.replace(new RegExp(WEIGHT_SPAN_RE_SRC, "g"), "$1");
  const seen = new Set();
  const warnings = [];

  for (const sp of spans) {
    const key = sp.phrase.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);

    const count = countPhraseOccurrences(plainText, sp.phrase);
    if (count >= 2) {
      warnings.push({
        phrase: sp.phrase.trim(),
        count,
        message: `“${sp.phrase.trim()}”在最终提示词中出现了 ${count} 次，加权会同时作用于所有位置`,
      });
    }
  }
  return warnings;
}

/**
 * 工具函数：输入是否包含中文字符。
 */
export function hasChinese(text) {
  return /[\u4e00-\u9fff]/.test(String(text || ""));
}

/**
 * 工具函数：判断输入是否应作为句子块（含中英文句末标点或英文词数 >= 6）。
 */
export function shouldBeSentence(inputText, translatedEn = "") {
  const src = String(inputText || "");
  const en = String(translatedEn || "");
  if (/[!?。！？]|\.(?!\d)/.test(src) || /[!?]|\.(?!\d)/.test(en)) {
    return true;
  }
  return countWords(en || src) >= 6;
}

const UTF8_ENCODER = new TextEncoder();

/**
 * 计算草稿文本的 FNV-1a 指纹（"<UTF-8 字节数>:<8 位小写十六进制>"）。
 * @param {string} text
 * @returns {string}
 */
export function draftFingerprint(text) {
  const s = text == null ? "" : String(text);
  const bytes = UTF8_ENCODER.encode(s);
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${bytes.length}:${h.toString(16).padStart(8, "0")}`;
}

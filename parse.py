# -*- coding: utf-8 -*-
"""ComfyUI-PromptBlocks 提示词清洗、解析与序列化（纯 Python 标准库）。

与前端 web/model.js 中的 normalize / parse / serialize 保持严格一致的行为：
- normalize(text) -> (text, notes)：标点空格规范、删 LoRA/BREAK、
  SD 权重换算、SD 专用写法提示、疑似比例防呆提示（不动下划线）
- 权重语法对齐 KJNodes 的 Krea2PromptWeight：\\(([^():]+):(-?\\d*\\.?\\d+)\\)
- 空行为段落边界，段内单换行当空格
- 顶层句末标点 [.!?] 切分片段（小数点、常见缩写与括号内不切，\\( \\) 转义括号不计层级）
"""

from __future__ import annotations

import math
import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

WEIGHT_SPAN_RE = re.compile(r"\(([^():]+):(-?\d*\.?\d+)\)")
WHOLE_WEIGHT_RE = re.compile(r"^\(([^():]+):(-?\d*\.?\d+)\)([.!?])?$")
TERMINAL_CHARS = (".", "!", "?")
ENDS_WITH_TERMINAL_RE = re.compile(r"[.!?]$")
STARTS_UPPER_RE = re.compile(r"^[A-Z]")
PARA_SENTENCE_STARTER_RE = re.compile(
    r"^(?:In|On|At|Behind|Under|With|While|As|When|From|Beside|Her|His|She|He|They|The|A|An)(?:\b|$)",
    re.ASCII,
)
WORD_CLEAN_RE = re.compile(r"[^A-Za-z0-9_'\-\u4e00-\u9fff]+")
CHINESE_RE = re.compile(r"[\u4e00-\u9fff]")
DIGIT_RE = re.compile(r"\d")
CRLF_RE = re.compile(r"\r\n?")
PARA_SPLIT_RE = re.compile(r"\n[ \t]*\n+")
SPACES_RE = re.compile(r"[ \t]+")

# 新拆分规则词表（与 web/model.js 严格一致）
CLAUSE_WORDS = frozenset(
    (
        "she he her his they them their it its i you we him hers theirs "
        "is are was were be been being has have had does do did can will would could should may might "
        "the a an this that these those who which where while whose"
    ).split()
)
SUBJ_WORDS = frozenset(
    "she he her his they their it its the a an this these those".split()
)
CONTINUE_STARTERS = frozenset(
    "with by in on at under over behind beside near from into onto against through across along while as".split()
)
CONJ_LIST_RE = re.compile(r"^(?:and|or|but|nor)\b", re.IGNORECASE | re.ASCII)

# normalize 用正则与映射表
_FULLWIDTH_OTHER_MAP = {
    "“": '"',
    "”": '"',
    "‘": "'",
    "’": "'",
    "、": ",",
    "\u3000": " ",
}
_FULLWIDTH_OTHER_RE = re.compile(
    r"[\uFF02-\uFF1E\uFF20-\uFF5E\u3000\u3001\u201c\u201d\u2018\u2019]"
)
_CN_TERMINAL_MAP = {
    "。": ".",
    "！": "!",
    "？": "?",
}
_CN_TERMINAL_RE = re.compile(r"[。！？]")
_CN_TERMINAL_FOLLOW_RE = re.compile(r"[A-Za-z0-9\u4e00-\u9fff(]")
_PARA_SEP_RE = re.compile(r"\r?\n[ \t]*(?:\r?\n)+")
_SEMI_PART_TERMINAL_RE = re.compile(r"[!?]|(?<!\d)\.(?!\d)")
_LORA_TAG_RE = re.compile(r"<(?:lora|lyco|hypernet):[^>]+>", re.IGNORECASE)
_BREAK_RE = re.compile(r"(?<![A-Za-z0-9_])BREAK(?![A-Za-z0-9_])")
_WEIGHT_COLON_SPACE_RE = re.compile(r"\(([^():]+):[ \t]+(-?(?:\d+\.?\d*|\.\d+))\)")
_DOTS_4PLUS_RE = re.compile(r"\.{4,}")
_DOTS_2_RE = re.compile(r"(?<!\.)\.\.(?!\.)")
_DOT_COMMA_RE = re.compile(r"(\.{3}|(?<!\.)\.(?!\.))[ \t]*,+")
_COMMA_DOT_RE = re.compile(r",+[ \t]*(\.{3}|(?<!\.)\.(?!\.))")
_MULTI_COMMA_RE = re.compile(r",(?:[ \t]*,)+")
_LEAD_COMMA_RE = re.compile(r"^[ \t]*,+[ \t]*")
_TRAIL_COMMA_RE = re.compile(r"[ \t]*,+[ \t]*$")
_SPACE_BEFORE_PUNCT_LETTER_RE = re.compile(r"[ \t]+(\.{3}|[,.!?;])([A-Za-z])")
_SPACE_BEFORE_PUNCT_RE = re.compile(r"[ \t]+([,.!?;])")
_SPACE_AFTER_COMMA_RE = re.compile(r"((?<!\d),|,(?!\d))([^\s])")
_SPACE_AFTER_SEMI_RE = re.compile(r";([A-Za-z])")
_LOWER_DOT_UPPER_RE = re.compile(r"([a-z])\.([A-Z])")
_SD_UNSUPPORTED_RE = re.compile(r"(?<!\\)\[[^\[\]]*[|:][^\[\]]*(?<!\\)\]")
_FAKE_WEIGHT_RE = re.compile(r"(?<!\\)\(([^():]*?\b\d+(?:\.\d+)?):(\d+(?:\.\d+)?)\)")
_ABBREV_END_RE = re.compile(
    r"(?<![A-Za-z])(?:e\.g|i\.e|etc|vs|mr|mrs|ms|dr|st)$",
    re.IGNORECASE | re.ASCII,
)
_HAS_WORD_CHAR_RE = re.compile(r"[A-Za-z0-9\u4e00-\u9fff]")
_TRAILING_PERIODS_RE = re.compile(r"\.+$")
_TRIM_EDGE_COMMAS_RE = re.compile(r"^[,，\s]+|[,，\s]+$")


def has_chinese(text: Any) -> bool:
    """判断文本是否包含中文字符。"""
    if not text:
        return False
    return bool(CHINESE_RE.search(str(text)))


def round_weight(w: Any) -> int | float:
    """权重数值规范化（最多两位小数，消除 -0，与 JS Math.round(n*100)/100 一致）。"""
    try:
        n = float(w)
    except (TypeError, ValueError):
        return 1
    if not math.isfinite(n):
        return 1
    r = math.floor(n * 100.0 + 0.5) / 100.0
    if r == 0.0:
        return 0
    if r.is_integer():
        return int(r)
    return r


def format_weight(w: Any) -> str:
    """权重格式化字符串（最多两位小数，去尾零）。"""
    r = round_weight(w)
    if isinstance(r, int) or float(r).is_integer():
        return str(int(r))
    return f"{float(r):.2f}".rstrip("0").rstrip(".")


def can_weight(en: Any) -> Tuple[bool, str]:
    """校验文本是否符合 Krea2PromptWeight 整块加权要求。"""
    s = en.strip() if isinstance(en, str) else ""
    if not s:
        return False, "内容为空，不能加权"
    if "(" in s or ")" in s:
        return False, "包含括号，不能加权（Krea2 语法不支持括号嵌套）"
    if ":" in s:
        return False, "包含冒号，不能加权（会与权重冒号冲突）"
    return True, ""


def unwrap_whole_weight(segment: str) -> Tuple[str, int | float]:
    """尝试把整段 (phrase:num) 或 (phrase:num). 剥离为 (en, w)。"""
    s = segment.strip()
    m = WHOLE_WEIGHT_RE.match(s)
    if m and DIGIT_RE.search(m.group(2)):
        inner = m.group(1).strip()
        try:
            num = round_weight(float(m.group(2)))
        except ValueError:
            return s, 1
        if inner and math.isfinite(float(num)):
            return inner, num
    return s, 1


def count_words(text: str) -> int:
    """统计英文单词数（先剥去内嵌加权语法的外壳，避免权重数字误算为单词）。"""
    if not text or not isinstance(text, str):
        return 0
    plain = WEIGHT_SPAN_RE.sub(r"\1", text)
    cleaned = WORD_CLEAN_RE.sub(" ", plain).strip()
    if not cleaned:
        return 0
    return len(cleaned.split())


def _segment_words(seg: str) -> List[str]:
    en, _ = unwrap_whole_weight(seg)
    plain = WEIGHT_SPAN_RE.sub(r"\1", en)
    cleaned = WORD_CLEAN_RE.sub(" ", plain).strip()
    if not cleaned:
        return []
    return [w.lower() for w in cleaned.split()]


def is_clause(seg: str) -> bool:
    ws = _segment_words(seg)
    return len(ws) >= 6 and any(w in CLAUSE_WORDS for w in ws)


def clause_like(seg: str) -> bool:
    ws = _segment_words(seg)
    return (len(ws) >= 6 and any(w in CLAUSE_WORDS for w in ws)) or (
        len(ws) >= 3 and ws[0] in SUBJ_WORDS
    )


def is_taglike(seg: str) -> bool:
    ws = _segment_words(seg)
    return (
        0 < len(ws) <= 5
        and not CONJ_LIST_RE.match(" ".join(ws))
        and not any(w in CLAUSE_WORDS for w in ws)
    )


def _continues_sentence(seg: str) -> bool:
    ws = _segment_words(seg)
    return bool(ws) and (
        ws[0].endswith("ing") or ws[0].endswith("ed") or ws[0] in CONTINUE_STARTERS
    )


def _strip_tag_period(en: str) -> str:
    return _TRAILING_PERIODS_RE.sub("", en).strip()


def _is_ascii_digit(ch: str) -> bool:
    return len(ch) == 1 and "0" <= ch <= "9"


def _is_abbrev_dot(text: str, dot_idx: int) -> bool:
    """判断 dot_idx 处的句点是否属于常见缩写（e.g./i.e./etc./vs./Mr./Mrs./Ms./Dr./St.）。"""
    if dot_idx <= 0 or dot_idx >= len(text) or text[dot_idx] != ".":
        return False
    if dot_idx + 1 < len(text) and text[dot_idx + 1] in TERMINAL_CHARS:
        return False
    return bool(_ABBREV_END_RE.search(text[:dot_idx]))


def _is_comma(ch: str) -> bool:
    return ch == "," or ch == "，"


def _is_word_alnum(ch: str) -> bool:
    return len(ch) == 1 and (
        ("A" <= ch <= "Z") or ("a" <= ch <= "z") or ("0" <= ch <= "9")
    )


def _remove_span_clean(text: str, start: int, end: int) -> str:
    """删除 [start, end) 处的标签/BREAK，并顺手清理由此产生的残留逗号与多余水平空格。"""
    left = text[:start]
    right = text[end:]

    left_has_comma = bool(re.search(r",[ \t]*$", left))
    right_has_comma = bool(re.match(r"^[ \t]*,", right))

    if left_has_comma and right_has_comma:
        # 夹在两个逗号中间：去掉左边逗号及周围水平空格，保留右边逗号
        new_left = re.sub(r"[ \t]*,[ \t]*$", "", left)
        new_right = right.lstrip(" \t")
        return new_left + new_right

    if (left == "" or bool(re.search(r"(?:^|\n)[ \t]*$", left))) and right_has_comma:
        # 位于开头/行首且后接逗号
        new_right = re.sub(r"^[ \t]*,[ \t]*", "", right)
        return left + new_right

    if (right == "" or bool(re.match(r"^[ \t]*(?:\r?\n|$)", right))) and left_has_comma:
        # 位于结尾/行尾且前接逗号
        new_left = re.sub(r"[ \t]*,[ \t]*$", "", left)
        return new_left + right

    left_has_ws = bool(re.search(r"[ \t]+$", left))
    right_has_ws = bool(re.match(r"^[ \t]+", right))

    if left_has_ws and right_has_ws:
        return left.rstrip(" \t") + " " + right.lstrip(" \t")

    if left_has_ws and (right == "" or right[0] in ",.!?;:\r\n)]"):
        return left.rstrip(" \t") + right

    if right_has_ws and (left == "" or left[-1] in "\n(["):
        return left + right.lstrip(" \t")

    if left and right and _is_word_alnum(left[-1]) and _is_word_alnum(right[0]):
        return left + " " + right

    return left + right


def _iter_top_level_segments(text: str) -> List[Tuple[int, int]]:
    """切分文本中的顶层片段，返回每个片段去两端水平空白后的 (start, end) 列表。"""
    spans: List[Tuple[int, int]] = []
    length = len(text)
    p_depth = 0
    b_depth = 0
    seg_start = 0
    i = 0

    def push(s: int, e: int) -> None:
        while s < e and text[s] in " \t":
            s += 1
        while e > s and text[e - 1] in " \t":
            e -= 1
        if s < e:
            spans.append((s, e))

    while i < length:
        ch = text[i]
        if ch == "\\" and i + 1 < length and text[i + 1] in ("(", ")", "[", "]"):
            i += 2
            continue
        if ch == "(":
            p_depth += 1
            i += 1
            continue
        if ch == ")":
            if p_depth > 0:
                p_depth -= 1
            i += 1
            continue
        if ch == "[":
            b_depth += 1
            i += 1
            continue
        if ch == "]":
            if b_depth > 0:
                b_depth -= 1
            i += 1
            continue

        if p_depth == 0 and b_depth == 0:
            if ch in (",", ";", "\n", "\r"):
                push(seg_start, i)
                seg_start = i + 1
                i += 1
                continue
            if ch in TERMINAL_CHARS:
                prev = text[i - 1] if i > 0 else ""
                nxt = text[i + 1] if i + 1 < length else ""
                if ch == "." and _is_ascii_digit(prev) and _is_ascii_digit(nxt):
                    i += 1
                    continue
                if ch == "." and _is_abbrev_dot(text, i):
                    i += 1
                    continue
                j = i + 1
                while j < length and text[j] in TERMINAL_CHARS:
                    j += 1
                after = text[j] if j < length else ""
                if j == length or after.isspace() or after in (",", ";"):
                    push(seg_start, i)
                    seg_start = j
                    i = j
                    continue
                i = j
                continue
        i += 1

    push(seg_start, length)
    return spans


def _is_whole_wrapped(s: str, open_ch: str, close_ch: str) -> bool:
    """判断 s 是否完整被最外层未转义的 open_ch ... close_ch 包裹。"""
    if len(s) < 2 or s[0] != open_ch or s[-1] != close_ch:
        return False
    # 检查末尾 close_ch 是否被转义
    bs = 0
    k = len(s) - 2
    while k >= 0 and s[k] == "\\":
        bs += 1
        k -= 1
    if bs % 2 == 1:
        return False

    depth = 0
    i = 0
    n = len(s)
    while i < n:
        ch = s[i]
        if ch == "\\" and i + 1 < n and s[i + 1] in ("(", ")", "[", "]"):
            i += 2
            continue
        if ch == open_ch:
            depth += 1
        elif ch == close_ch:
            depth -= 1
            if depth == 0:
                return i == n - 1
        i += 1
    return False


def _convert_sd_weight_segment(seg: str) -> Optional[str]:
    """尝试把整段 SD 权重写法 ((词)) / (词) / [词] 换算为 (词:w)；不符合则返回 None。"""
    if len(seg) < 3:
        return None
    if seg[0] == "(":
        open_ch, close_ch, factor = "(", ")", 1.1
    elif seg[0] == "[":
        open_ch, close_ch, factor = "[", "]", 0.9
    else:
        return None

    cur = seg
    layers = 0
    while _is_whole_wrapped(cur, open_ch, close_ch):
        cur = cur[1:-1].strip()
        layers += 1

    if layers == 0 or not cur:
        return None
    # 含冒号（如已有权重或 SD 调度）、竖线（SD 交替）、或内部括号则不换算
    if ":" in cur or "|" in cur or "(" in cur or ")" in cur or "[" in cur or "]" in cur:
        return None
    # 纯符号表情如 (^_^) 不换算
    if not _HAS_WORD_CHAR_RE.search(cur):
        return None

    w = round_weight(factor ** layers)
    return f"({cur}:{format_weight(w)})"


def _has_balanced_parens(text: str) -> bool:
    """判断文本中未转义的圆括号 () 是否配对（\\( \\) 不算）。"""
    depth = 0
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "\\" and i + 1 < n and text[i + 1] in ("(", ")"):
            i += 2
            continue
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth < 0:
                return False
        i += 1
    return depth == 0


def _iter_para_spans(text: str) -> List[Tuple[int, int]]:
    """按空行切分段落，返回各段在原文中的 (start, end) 下标列表。"""
    spans: List[Tuple[int, int]] = []
    p_start = 0
    for m in _PARA_SEP_RE.finditer(text):
        spans.append((p_start, m.start()))
        p_start = m.end()
    spans.append((p_start, len(text)))
    return spans


def _find_unbalanced_parens(text: str) -> List[str]:
    """检测每段内顶层不配对的 ( / )（\\( \\) 不算），返回去重后的问题小段（<=20字符）。"""
    if not text or ("(" not in text and ")" not in text):
        return []
    items: List[str] = []
    seen = set()

    for ps, pe in _iter_para_spans(text):
        stack: List[int] = []
        bad: List[int] = []
        i = ps
        while i < pe:
            ch = text[i]
            if ch == "\\" and i + 1 < pe and text[i + 1] in ("(", ")"):
                i += 2
                continue
            if ch == "(":
                stack.append(i)
            elif ch == ")":
                if stack:
                    stack.pop()
                else:
                    bad.append(i)
            i += 1
        if stack:
            bad.extend(stack)
        if not bad:
            continue
        bad.sort()
        for pos in bad:
            seg_l = pos
            while seg_l > ps and text[seg_l - 1] not in (",", "，", "\n", "\r"):
                seg_l -= 1
            seg_r = pos + 1
            while seg_r < pe and text[seg_r] not in (",", "，", "\n", "\r"):
                seg_r += 1
            while seg_l < seg_r and text[seg_l].isspace():
                seg_l += 1
            while seg_r > seg_l and text[seg_r - 1].isspace():
                seg_r -= 1
            snippet = text[seg_l:seg_r]
            if len(snippet) > 20:
                rel = pos - seg_l
                if rel < 20:
                    snippet = snippet[:20].rstrip()
                else:
                    win_start = max(0, rel - 10)
                    win_end = min(len(snippet), win_start + 20)
                    win_start = max(0, win_end - 20)
                    snippet = snippet[win_start:win_end].strip()
            if snippet and snippet not in seen:
                seen.add(snippet)
                items.append(snippet)

    return items


def _convert_taglike_semicolons(text: str) -> Tuple[str, int]:
    """逗号片段含 `;` 且按 `;` 切开后每小段均为无句末标点的 taglike 时，将 `;` 换为 `, `。"""
    if ";" not in text:
        return text, 0

    semi_to_replace: List[int] = []

    def _check_segment(seg_start: int, seg_end: int, semi_idxs: List[int]) -> None:
        if not semi_idxs:
            return
        bounds = [seg_start] + semi_idxs + [seg_end]
        for idx in range(len(bounds) - 1):
            a = bounds[idx] if idx == 0 else bounds[idx] + 1
            b = bounds[idx + 1]
            part = text[a:b].strip()
            if not part or _SEMI_PART_TERMINAL_RE.search(part) or not is_taglike(part):
                return
        semi_to_replace.extend(semi_idxs)

    for ps, pe in _iter_para_spans(text):
        track_parens = _has_balanced_parens(text[ps:pe])
        depth = 0
        seg_start = ps
        semi_idxs: List[int] = []
        i = ps
        while i < pe:
            ch = text[i]
            if track_parens:
                if ch == "\\" and i + 1 < pe and text[i + 1] in ("(", ")"):
                    i += 2
                    continue
                if ch == "(":
                    depth += 1
                    i += 1
                    continue
                if ch == ")":
                    if depth > 0:
                        depth -= 1
                    i += 1
                    continue
            if depth == 0:
                if ch == ";":
                    semi_idxs.append(i)
                elif ch in (",", "\n", "\r"):
                    _check_segment(seg_start, i, semi_idxs)
                    seg_start = i + 1
                    semi_idxs = []
            i += 1
        _check_segment(seg_start, pe, semi_idxs)

    if not semi_to_replace:
        return text, 0

    out = text
    for idx in reversed(semi_to_replace):
        l = idx
        while l > 0 and out[l - 1] in " \t":
            l -= 1
        r = idx + 1
        while r < len(out) and out[r] in " \t":
            r += 1
        out = out[:l] + ", " + out[r:]
    return out, len(semi_to_replace)


def detect_warnings(text: Any) -> List[Dict[str, Any]]:
    """只检测不改字的防呆提示（SD 专用写法、括号比例疑似被当权重、括号不配对）。"""
    if not text or not isinstance(text, str):
        return []
    notes: List[Dict[str, Any]] = []
    sd_unsupported = [m.group(0) for m in _SD_UNSUPPORTED_RE.finditer(text)]
    fake_weight = [m.group(0) for m in _FAKE_WEIGHT_RE.finditer(text)]
    unbalanced = _find_unbalanced_parens(text)
    if sd_unsupported:
        notes.append({"type": "sd_unsupported", "items": sd_unsupported})
    if fake_weight:
        notes.append({"type": "fake_weight", "items": fake_weight})
    if unbalanced:
        notes.append({"type": "unbalanced", "items": unbalanced})
    return notes


def normalize(text: Any) -> Tuple[str, List[Dict[str, Any]]]:
    """逐字清洗提示词文本，返回 (清洗后文本, notes 清单)。

    notes 项格式：
    - {"type": "punct", "n": int}
    - {"type": "lora", "items": [str, ...]}
    - {"type": "break", "n": int}
    - {"type": "sd_weight", "items": [{"from": str, "to": str}, ...]}
    - {"type": "sd_unsupported", "items": [str, ...]}
    - {"type": "fake_weight", "items": [str, ...]}
    - {"type": "unbalanced", "items": [str, ...]}
    """
    if not text or not isinstance(text, str):
        return "", []

    s = text
    punct_n = 0
    lora_items: List[str] = []
    break_n = 0
    sd_weight_items: List[Dict[str, str]] = []
    sd_unsupported_items: List[str] = []
    fake_weight_items: List[str] = []

    # 1a. 全角字母/数字/符号（U+FF01~U+FF5E 中除 ！/？ 外）、U+3000 空格、中文引号顿号改半角
    def _fw_other_repl(m: re.Match[str]) -> str:
        nonlocal punct_n
        punct_n += 1
        ch = m.group(0)
        mapped = _FULLWIDTH_OTHER_MAP.get(ch)
        if mapped is not None:
            return mapped
        return chr(ord(ch) - 0xFEE0)

    s = _FULLWIDTH_OTHER_RE.sub(_fw_other_repl, s)

    # 1b. 中文句末标点 。！？ 改半角；后紧跟字母/数字/汉字/( 时补一个空格
    def _cn_term_repl(m: re.Match[str]) -> str:
        nonlocal punct_n
        punct_n += 1
        ch = _CN_TERMINAL_MAP[m.group(0)]
        nxt_idx = m.end()
        if nxt_idx < len(s) and _CN_TERMINAL_FOLLOW_RE.match(s[nxt_idx]):
            punct_n += 1
            return ch + " "
        return ch

    s = _CN_TERMINAL_RE.sub(_cn_term_repl, s)

    # 2. 删除 <lora:...> / <lyco:...> / <hypernet:...> 与独立大写 BREAK（倒序删并清理残留逗号空格）
    lora_matches = list(_LORA_TAG_RE.finditer(s))
    if lora_matches:
        for m in lora_matches:
            lora_items.append(m.group(0))
        for m in reversed(lora_matches):
            s = _remove_span_clean(s, m.start(), m.end())

    break_matches = list(_BREAK_RE.finditer(s))
    if break_matches:
        break_n = len(break_matches)
        for m in reversed(break_matches):
            s = _remove_span_clean(s, m.start(), m.end())

    # 3. 权重括号内冒号后空格去掉：(long hair: 1.2) -> (long hair:1.2)
    s, cnt = _WEIGHT_COLON_SPACE_RE.subn(r"(\1:\2)", s)
    punct_n += cnt

    # 4. 重复标点清理（保留三点省略号 ...；.. -> .；4+点 -> ...；., / ,. -> .；,, -> ,；去首尾逗号）
    s, cnt = _DOTS_4PLUS_RE.subn("...", s)
    punct_n += cnt
    s, cnt = _DOTS_2_RE.subn(".", s)
    punct_n += cnt

    for _ in range(3):
        changed_round = 0
        s, c1 = _DOT_COMMA_RE.subn(r"\1", s)
        s, c2 = _COMMA_DOT_RE.subn(r"\1", s)
        s, c3 = _MULTI_COMMA_RE.subn(",", s)
        changed_round = c1 + c2 + c3
        punct_n += changed_round
        if changed_round == 0:
            break

    s, cnt = _LEAD_COMMA_RE.subn("", s)
    punct_n += cnt
    s, cnt = _TRAIL_COMMA_RE.subn("", s)
    punct_n += cnt

    # 5. 空格规范：
    #    - 标点前有空格且后紧跟字母时把空格移到标点后（如 "red dress ..smiles" -> "red dress. smiles"）
    #    - 去掉其余标点前水平空格
    #    - 逗号后紧跟非空白时补空格（数字夹逗号 1,000 不动）；分号后紧跟字母补空格
    #    - 小写字母 + . + 大写字母补空格
    s, cnt = _SPACE_BEFORE_PUNCT_LETTER_RE.subn(r"\1 \2", s)
    punct_n += cnt
    s, cnt = _SPACE_BEFORE_PUNCT_RE.subn(r"\1", s)
    punct_n += cnt
    s, cnt = _SPACE_AFTER_COMMA_RE.subn(r"\1 \2", s)
    punct_n += cnt
    s, cnt = _SPACE_AFTER_SEMI_RE.subn(r"; \1", s)
    punct_n += cnt
    s, cnt = _LOWER_DOT_UPPER_RE.subn(r"\1. \2", s)
    punct_n += cnt

    # 5.5 逗号片段内按分号切开均为无句末标点的 taglike 时，将分号改为 ", "
    s, cnt = _convert_taglike_semicolons(s)
    punct_n += cnt

    # 6. SD 专用写法检测（只记录不改）、疑似比例被当权重检测（只记录不改）、括号不配对检测（只记录不改）与 SD 权重换算（整段）
    for m in _SD_UNSUPPORTED_RE.finditer(s):
        sd_unsupported_items.append(m.group(0))

    for m in _FAKE_WEIGHT_RE.finditer(s):
        fake_weight_items.append(m.group(0))

    unbalanced_items = _find_unbalanced_parens(s)

    seg_spans = _iter_top_level_segments(s)
    sd_repls: List[Tuple[int, int, str, str]] = []
    for st, ed in seg_spans:
        seg = s[st:ed]
        converted = _convert_sd_weight_segment(seg)
        if converted is not None and converted != seg:
            sd_repls.append((st, ed, seg, converted))
    if sd_repls:
        for _, _, orig, conv in sd_repls:
            sd_weight_items.append({"from": orig, "to": conv})
        for st, ed, _, conv in reversed(sd_repls):
            s = s[:st] + conv + s[ed:]

    notes: List[Dict[str, Any]] = []
    if punct_n > 0:
        notes.append({"type": "punct", "n": punct_n})
    if lora_items:
        notes.append({"type": "lora", "items": lora_items})
    if break_n > 0:
        notes.append({"type": "break", "n": break_n})
    if sd_weight_items:
        notes.append({"type": "sd_weight", "items": sd_weight_items})
    if sd_unsupported_items:
        notes.append({"type": "sd_unsupported", "items": sd_unsupported_items})
    if fake_weight_items:
        notes.append({"type": "fake_weight", "items": fake_weight_items})
    if unbalanced_items:
        notes.append({"type": "unbalanced", "items": unbalanced_items})

    return s, notes


def _split_fragments_in_paragraph(para: str) -> List[Tuple[str, bool]]:
    """在单个段落内按顶层句末标点 [.!?]（后跟空白 / 结尾 / 逗号）切分成片段。"""
    fragments: List[Tuple[str, bool]] = []
    length = len(para)
    track_parens = _has_balanced_parens(para)
    depth = 0
    start = 0
    i = 0

    while i < length:
        ch = para[i]
        if track_parens:
            if ch == "\\" and i + 1 < length and para[i + 1] in ("(", ")"):
                i += 2
                continue
            if ch == "(":
                depth += 1
                i += 1
                continue
            if ch == ")":
                if depth > 0:
                    depth -= 1
                i += 1
                continue

        if depth == 0 and ch in TERMINAL_CHARS:
            prev = para[i - 1] if i > 0 else ""
            nxt = para[i + 1] if i + 1 < length else ""
            if ch == "." and _is_ascii_digit(prev) and _is_ascii_digit(nxt):
                i += 1
                continue
            if ch == "." and _is_abbrev_dot(para, i):
                i += 1
                continue

            j = i + 1
            while j < length and para[j] in TERMINAL_CHARS:
                j += 1

            after = para[j] if j < length else ""
            is_boundary = j == length or after.isspace() or _is_comma(after)
            if is_boundary:
                frag_text = para[start:j].strip()
                if frag_text:
                    fragments.append((frag_text, True))
                k = j
                while k < length and (para[k].isspace() or _is_comma(para[k])):
                    k += 1
                start = k
                i = k
                continue
            i = j
            continue
        i += 1

    if start < length:
        rest = para[start:].strip()
        if rest:
            fragments.append((rest, False))

    return fragments


def _split_top_level_commas(text: str) -> List[str]:
    """按顶层逗号（, 或 ，）切分片段；\\( \\) 转义括号不计层级；本段括号不配对时不计层级。"""
    segs: List[str] = []
    length = len(text)
    track_parens = _has_balanced_parens(text)
    depth = 0
    start = 0
    i = 0

    while i < length:
        ch = text[i]
        if track_parens:
            if ch == "\\" and i + 1 < length and text[i + 1] in ("(", ")"):
                i += 2
                continue
            if ch == "(":
                depth += 1
                i += 1
                continue
            if ch == ")":
                if depth > 0:
                    depth -= 1
                i += 1
                continue
        if depth == 0 and _is_comma(ch):
            part = text[start:i].strip()
            if part:
                segs.append(part)
            start = i + 1
            i += 1
            continue
        i += 1

    if start < length:
        tail = text[start:].strip()
        if tail:
            segs.append(tail)

    return segs


def _append_tag(blocks: List[Dict[str, Any]], seg: str) -> None:
    en, w = unwrap_whole_weight(seg)
    en = _strip_tag_period(en)
    if en:
        blocks.append({"kind": "tag", "en": en, "w": w})


def _append_sentence_parts(blocks: List[Dict[str, Any]], parts: Sequence[str]) -> None:
    if len(parts) == 1:
        en, w = unwrap_whole_weight(parts[0])
        if en:
            blocks.append({"kind": "sentence", "en": en, "w": w})
    elif len(parts) > 1:
        joined = ", ".join(parts)
        if joined:
            blocks.append({"kind": "sentence", "en": joined, "w": 1})


def parse(text: Any, clean: bool = True) -> List[Dict[str, Any]]:
    """将提示词文本解析为块字典列表：[{kind, en, w}, ...]。

    clean 为 False（明确布尔 False）时跳过 normalize，新拆分规则仍生效。
    """
    if not text or not isinstance(text, str):
        return []

    do_clean = clean is not False
    if do_clean:
        cleaned, _ = normalize(text)
    else:
        cleaned = text
    if not cleaned:
        return []

    normalized = CRLF_RE.sub("\n", cleaned)
    paragraphs: List[str] = []
    for raw_p in PARA_SPLIT_RE.split(normalized):
        p = SPACES_RE.sub(" ", raw_p.replace("\n", " ")).strip()
        if p:
            paragraphs.append(p)

    blocks: List[Dict[str, Any]] = []

    for para in paragraphs:
        fragments = _split_fragments_in_paragraph(para)
        prev_had_terminal = False
        for frag_idx, (frag_text, has_terminal) in enumerate(fragments):
            segs = _split_top_level_commas(frag_text)
            if not segs:
                prev_had_terminal = has_terminal
                continue

            if has_terminal:
                force_whole_sentence = (
                    frag_idx > 0
                    and prev_had_terminal
                    and bool(STARTS_UPPER_RE.match(frag_text))
                ) or (
                    frag_idx == 0
                    and bool(STARTS_UPPER_RE.match(frag_text))
                    and bool(PARA_SENTENCE_STARTER_RE.match(segs[0]))
                )

                if force_whole_sentence:
                    _append_sentence_parts(blocks, segs)
                    prev_had_terminal = has_terminal
                    continue

                first_clause_idx = next(
                    (i for i, seg in enumerate(segs) if clause_like(seg)), -1
                )

                if first_clause_idx == -1:
                    if frag_text.endswith(("!", "?")):
                        # 以 ! / ? 结尾且无句子样片段：退回旧规则
                        first_long = next(
                            (
                                i
                                for i, seg in enumerate(segs)
                                if count_words(unwrap_whole_weight(seg)[0]) >= 6
                            ),
                            -1,
                        )
                        if first_long != -1:
                            sentence_start = first_long
                        elif len(segs) >= 3:
                            sentence_start = len(segs)
                        else:
                            sentence_start = len(segs) - 1
                        for seg in segs[:sentence_start]:
                            _append_tag(blocks, seg)
                        _append_sentence_parts(blocks, segs[sentence_start:])
                    elif len(segs) >= 2:
                        for seg in segs:
                            _append_tag(blocks, seg)
                    else:
                        if is_taglike(segs[0]):
                            _append_tag(blocks, segs[0])
                        else:
                            _append_sentence_parts(blocks, segs)
                    prev_had_terminal = has_terminal
                    continue

                taglist_mode = (
                    len(segs) >= 4
                    and sum(1 for seg in segs if is_taglike(seg)) / len(segs) >= 0.6
                    and not any(CONJ_LIST_RE.match(seg.strip()) for seg in segs)
                    and not clause_like(segs[0])
                )

                if taglist_mode:
                    i = 0
                    while i < len(segs):
                        if clause_like(segs[i]):
                            j = i + 1
                            while j < len(segs) and (
                                clause_like(segs[j])
                                or _continues_sentence(segs[j])
                                or not is_taglike(segs[j])
                            ):
                                j += 1
                            _append_sentence_parts(blocks, segs[i:j])
                            i = j
                            continue
                        _append_tag(blocks, segs[i])
                        i += 1
                    prev_had_terminal = has_terminal
                    continue

                for seg in segs[:first_clause_idx]:
                    _append_tag(blocks, seg)
                _append_sentence_parts(blocks, segs[first_clause_idx:])
            else:
                for seg in segs:
                    en, w = unwrap_whole_weight(seg)
                    if not en:
                        continue
                    kind = "sentence" if (clause_like(seg) or count_words(en) >= 6) else "tag"
                    blocks.append({"kind": kind, "en": en, "w": w})

            prev_had_terminal = has_terminal

    return blocks


def serialize(blocks: Sequence[Dict[str, Any]], clean: bool = True) -> str:
    """将块列表序列化回提示词字符串，与 web/model.js serialize 严格一致。

    clean 为 False 时不给句子补句号，连接符照旧规则（句末标点后用空格，否则 ", "）。
    """
    if not blocks:
        return ""

    do_clean = clean is not False
    pieces: List[Tuple[str, str, str]] = []
    for b in blocks:
        if not isinstance(b, dict) or b.get("off"):
            continue
        raw_en = b.get("en")
        en = raw_en.strip() if isinstance(raw_en, str) else ""
        en = _TRIM_EDGE_COMMAS_RE.sub("", en)
        if not en:
            continue

        w = round_weight(b.get("w", 1))
        kind = "sentence" if b.get("kind") == "sentence" else "tag"
        weight_ok = w != 1 and can_weight(en)[0]

        if do_clean and kind == "sentence":
            has_end = bool(ENDS_WITH_TERMINAL_RE.search(en))
            if weight_ok:
                formatted = f"({en}:{format_weight(w)})" + ("" if has_end else ".")
            else:
                formatted = en if has_end else en + "."
        else:
            formatted = f"({en}:{format_weight(w)})" if weight_ok else en

        pieces.append((kind, en, formatted))

    if not pieces:
        return ""

    out = pieces[0][2]
    for i in range(1, len(pieces)):
        prev_kind, prev_en, prev_text = pieces[i - 1]
        curr_kind, _, curr_text = pieces[i]
        if ENDS_WITH_TERMINAL_RE.search(prev_text):
            sep = " "
        elif do_clean and prev_kind == "tag" and curr_kind == "sentence":
            sep = ". " if is_taglike(prev_en) else ", "
        else:
            sep = ", "
        out += sep + curr_text
    return out


def draft_fingerprint(text: str) -> str:
    """计算上游草稿文本的指纹：<UTF-8 字节数>:<FNV-1a 32 位小写 8 位十六进制>。"""
    s = "" if text is None else str(text)
    raw = s.encode("utf-8")
    h = 0x811C9DC5
    for b in raw:
        h = ((h ^ b) * 0x01000193) & 0xFFFFFFFF
    return f"{len(raw)}:{h:08x}"

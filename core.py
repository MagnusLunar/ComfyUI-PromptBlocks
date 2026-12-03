# -*- coding: utf-8 -*-
"""ComfyUI-PromptBlocks 核心模块（纯 Python 标准库）。

提供：
- Danbooru 中英词库（data/tags.tsv）载入、查找与中文反查
- 用户翻译缓存（user_cache.json）线程安全读写与原子保存
- LLM 翻译提示词拼装、<think> 剥离与编号结果解析
"""

from __future__ import annotations

import json
import logging
import os
import re
import shutil
import threading
import time
from pathlib import Path
from typing import Dict, Iterable, List, Optional, Sequence, Tuple

try:
    from . import categorize
except ImportError:
    import categorize

PKG_DIR = Path(__file__).resolve().parent
DEFAULT_TAGS_PATH = PKG_DIR / "data" / "tags.tsv"
DEFAULT_CACHE_PATH = PKG_DIR / "user_cache.json"

_log = logging.getLogger("PromptBlocks")

_WS_RE = re.compile(r"\s+")
_ESCAPED_PAREN_RE = re.compile(r"\\([()])")
_THINK_BLOCK_RE = re.compile(r"<think>.*?</think>", re.IGNORECASE | re.DOTALL)
# 匹配诸如 "1. xxx"、"1、xxx"、"1) xxx"、"1: xxx"、"**1.** xxx"、"- 1. xxx"
_NUMBERED_LINE_RE = re.compile(
    r"^\s*(?:[-*•]\s*)?(?:\*\*|__)?\s*(\d+)\s*(?:\*\*|__)?\s*[.、):：]\s*(?:\*\*|__)?\s*(.+?)\s*$"
)


def normalize_en(text: str) -> str:
    """将英文标签归一化：去首尾空白、小写、下划线转空格、压缩多空白。"""
    if not text:
        return ""
    s = text.replace("_", " ").strip().lower()
    return _WS_RE.sub(" ", s)


def _unescape_parens(text: str) -> str:
    return _ESCAPED_PAREN_RE.sub(r"\1", text)


# tags.tsv 按使用量排序，前 8300 行左右使用量 ≥ 50
COMMON_ROWS = 8300
# 词库译名和常用说法对不上的，可在这里直接指定（中文 → 英文）
ZH_ALIASES: Dict[str, str] = {}


class TagDict:
    """只读词库，载入 data/tags.tsv（英文\\t中文，按使用量降序）。"""

    def __init__(self, path: Optional[Path | str] = None) -> None:
        self.path = Path(path) if path is not None else DEFAULT_TAGS_PATH
        self._lock = threading.RLock()
        self._loaded = False
        self._en_to_zh: Dict[str, str] = {}
        self._zh_exact_to_en: Dict[str, str] = {}
        # (en_orig, zh_orig, zh_lower)
        self._rows: List[Tuple[str, str, str]] = []

    def ensure_loaded(self) -> None:
        if self._loaded:
            return
        with self._lock:
            if self._loaded:
                return
            en_map: Dict[str, str] = {}
            zh_exact_map: Dict[str, str] = {}
            rows: List[Tuple[str, str, str]] = []
            if self.path.is_file():
                with self.path.open("r", encoding="utf-8", errors="replace") as fh:
                    for raw_line in fh:
                        line = raw_line.rstrip("\r\n")
                        if not line or "\t" not in line:
                            continue
                        en_raw, zh_raw = line.split("\t", 1)
                        en_clean = en_raw.strip()
                        zh_clean = zh_raw.strip()
                        if not en_clean or not zh_clean:
                            continue
                        norm = normalize_en(en_clean)
                        if norm and norm not in en_map:
                            en_map[norm] = zh_clean
                        zh_low = zh_clean.lower()
                        # 只有常用词条才允许“中文完全相等就直接用”；冷门词条译名不可靠，交给模型
                        if zh_low and len(rows) < COMMON_ROWS and zh_low not in zh_exact_map:
                            zh_exact_map[zh_low] = en_clean
                        rows.append((en_clean, zh_clean, zh_low))
            zh_exact_map.update(ZH_ALIASES)
            self._en_to_zh = en_map
            self._zh_exact_to_en = zh_exact_map
            self._rows = rows
            self._loaded = True

    def lookup_zh_exact(self, zh: str) -> Optional[str]:
        """中文完全相等反查英文（大小写不敏感，取行序最靠前的一条）。"""
        self.ensure_loaded()
        if not zh or not isinstance(zh, str):
            return None
        ql = zh.strip().lower()
        if not ql:
            return None
        return self._zh_exact_to_en.get(ql)

    def lookup_one(self, text: str) -> Optional[str]:
        """查单条英文标签对应的中文；支持转义括号回退。"""
        self.ensure_loaded()
        norm = normalize_en(text)
        if not norm:
            return None
        hit = self._en_to_zh.get(norm)
        if hit is not None:
            return hit
        if "\\" in norm:
            alt = normalize_en(_unescape_parens(text))
            if alt and alt != norm:
                return self._en_to_zh.get(alt)
        return None

    def lookup(self, texts: Iterable[str]) -> Dict[str, str]:
        """批量查英文→中文，仅返回命中项（键为原始输入字符串）。"""
        self.ensure_loaded()
        out: Dict[str, str] = {}
        for item in texts:
            if not isinstance(item, str):
                continue
            hit = self.lookup_one(item)
            if hit:
                out[item] = hit
        return out

    def search_zh(self, q: str, limit: int = 20) -> List[Dict[str, str]]:
        """中文反查英文：完全相等 > 开头匹配 > 包含匹配，同级严格按行序。"""
        self.ensure_loaded()
        if not q or not isinstance(q, str) or limit <= 0:
            return []
        ql = q.strip().lower()
        if not ql:
            return []

        exact: List[Dict[str, str]] = []
        prefix: List[Dict[str, str]] = []
        contains: List[Dict[str, str]] = []

        for en_orig, zh_orig, zh_low in self._rows:
            if zh_low == ql and self._zh_exact_to_en.get(ql, en_orig) == en_orig:
                exact.append({"en": en_orig, "zh": zh_orig})
                if len(exact) >= limit:
                    return exact[:limit]
            elif zh_low.startswith(ql):
                if len(prefix) < limit:
                    prefix.append({"en": en_orig, "zh": zh_orig})
            elif ql in zh_low:
                if len(contains) < limit:
                    contains.append({"en": en_orig, "zh": zh_orig})

        if ql in ZH_ALIASES:
            exact.insert(0, {"en": ZH_ALIASES[ql], "zh": q.strip()})
        merged = exact + prefix + contains
        return merged[:limit]


def resolve_cache_path(pkg_dir: Optional[Path] = None) -> Path:
    """解析译名缓存路径：优先使用 ComfyUI 的 user 目录，必要时迁移旧缓存。"""
    legacy_path = (Path(pkg_dir) if pkg_dir is not None else PKG_DIR) / "user_cache.json"
    try:
        import folder_paths

        user_dir = folder_paths.get_user_directory()
    except Exception:
        return legacy_path
    if not user_dir:
        return legacy_path

    new_path = Path(user_dir) / "prompt_blocks" / "user_cache.json"
    if not new_path.exists() and legacy_path.is_file():
        try:
            new_path.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(legacy_path, new_path)
            _log.info("PromptBlocks: 已将译名缓存从 %s 迁移到 %s", legacy_path, new_path)
        except Exception as exc:
            _log.warning("PromptBlocks: 迁移译名缓存失败（%s），继续使用旧路径 %s", exc, legacy_path)
            return legacy_path
    return new_path


class TranslationCache:
    """持久化翻译缓存（user_cache.json），支持原子写与容错加载。"""

    def __init__(self, path: Optional[Path | str] = None) -> None:
        self._explicit_path: Optional[Path] = Path(path) if path is not None else None
        self._resolved_path: Optional[Path] = None
        self._lock = threading.RLock()
        self._loaded = False
        self._mtime: Optional[float] = None
        self._data: Dict[str, Dict[str, str]] = {
            "en2zh": {},
            "zh2en": {},
            "names": {},
            "cat": {},
            "cat_user": {},
        }

    @property
    def path(self) -> Path:
        if self._explicit_path is not None:
            return self._explicit_path
        with self._lock:
            if self._resolved_path is None:
                self._resolved_path = resolve_cache_path()
            return self._resolved_path

    def _load_if_needed(self) -> None:
        try:
            st = self.path.stat()
            disk_mtime: Optional[float] = st.st_mtime
        except FileNotFoundError:
            disk_mtime = None
        except OSError:
            disk_mtime = None

        if self._loaded and disk_mtime == self._mtime:
            return

        en2zh: Dict[str, str] = {}
        zh2en: Dict[str, str] = {}
        names: Dict[str, str] = {}
        cat: Dict[str, str] = {}
        cat_user: Dict[str, str] = {}
        if disk_mtime is not None:
            try:
                raw = self.path.read_text(encoding="utf-8")
                obj = json.loads(raw)
                if isinstance(obj, dict):
                    if isinstance(obj.get("en2zh"), dict):
                        en2zh = {
                            str(k): str(v)
                            for k, v in obj["en2zh"].items()
                            if isinstance(k, str) and isinstance(v, str) and v.strip()
                        }
                    if isinstance(obj.get("zh2en"), dict):
                        zh2en = {
                            str(k): str(v)
                            for k, v in obj["zh2en"].items()
                            if isinstance(k, str) and isinstance(v, str) and v.strip()
                        }
                    if isinstance(obj.get("names"), dict):
                        names = {
                            str(k): str(v)
                            for k, v in obj["names"].items()
                            if isinstance(k, str) and isinstance(v, str) and v.strip()
                        }
                    if isinstance(obj.get("cat"), dict):
                        cat = {
                            str(k): str(v)
                            for k, v in obj["cat"].items()
                            if isinstance(k, str) and isinstance(v, str) and v in categorize.CATEGORIES
                        }
                    if isinstance(obj.get("cat_user"), dict):
                        cat_user = {
                            str(k): str(v)
                            for k, v in obj["cat_user"].items()
                            if isinstance(k, str) and isinstance(v, str) and v in categorize.CATEGORIES
                        }
            except Exception:
                en2zh = {}
                zh2en = {}
                names = {}
                cat = {}
                cat_user = {}

        self._data = {
            "en2zh": en2zh,
            "zh2en": zh2en,
            "names": names,
            "cat": cat,
            "cat_user": cat_user,
        }
        self._mtime = disk_mtime
        self._loaded = True

    def _save_atomic(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "v": 1,
            "en2zh": self._data["en2zh"],
            "zh2en": self._data["zh2en"],
            "names": self._data["names"],
            "cat": self._data["cat"],
            "cat_user": self._data["cat_user"],
        }
        content = json.dumps(payload, ensure_ascii=False, indent=2)
        tmp_name = f".{self.path.name}.{os.getpid()}.{threading.get_ident()}.tmp"
        tmp_path = self.path.parent / tmp_name
        try:
            with tmp_path.open("w", encoding="utf-8", newline="\n") as fh:
                fh.write(content)
                fh.flush()
                try:
                    os.fsync(fh.fileno())
                except OSError:
                    pass
            last_err: Optional[OSError] = None
            for attempt in range(4):
                try:
                    os.replace(tmp_path, self.path)
                    last_err = None
                    break
                except OSError as exc:
                    last_err = exc
                    time.sleep(0.02 * (attempt + 1))
            if last_err is not None:
                # 替换被拒（WinError 5：文件正被别的程序占着，如虚拟机共享文件夹）：改为直接覆盖写
                with self.path.open("r+" if self.path.exists() else "w", encoding="utf-8", newline="\n") as fh:
                    fh.write(content)
                    fh.truncate()
            try:
                self._mtime = self.path.stat().st_mtime
            except OSError:
                self._mtime = None
        finally:
            if tmp_path.exists():
                try:
                    tmp_path.unlink()
                except OSError:
                    pass

    def get(self, direction: str, key: str) -> Optional[str]:
        if direction not in ("en2zh", "zh2en", "names", "cat", "cat_user") or not isinstance(key, str):
            return None
        with self._lock:
            self._load_if_needed()
            bucket = self._data[direction]
            k = key.strip()
            if not k:
                return None
            if k in bucket:
                return bucket[k]
            if direction in ("en2zh", "names"):
                nk = normalize_en(k)
                if nk in bucket:
                    return bucket[nk]
            elif direction in ("cat", "cat_user"):
                nk = categorize.normalize_key(k)
                if nk in bucket:
                    return bucket[nk]
            return None

    def update(self, direction: str, mapping: Dict[str, str]) -> int:
        if direction not in ("en2zh", "zh2en", "names", "cat", "cat_user") or not mapping:
            return 0
        with self._lock:
            self._load_if_needed()
            bucket = self._data[direction]
            changed = 0
            for raw_k, raw_v in mapping.items():
                if not isinstance(raw_k, str) or not isinstance(raw_v, str):
                    continue
                v = raw_v.strip()
                if direction in ("cat", "cat_user"):
                    k = categorize.normalize_key(raw_k)
                    if not k or v not in categorize.CATEGORIES:
                        continue
                else:
                    k = normalize_en(raw_k) if direction in ("en2zh", "names") else raw_k.strip()
                    if not k or not v:
                        continue
                if bucket.get(k) != v:
                    bucket[k] = v
                    changed += 1
            if changed:
                self._save_atomic()
            return changed

    def set_name(self, en: str, zh: str) -> bool:
        """设置或清除用户自定义译名（zh 为空时删除，恢复自动译名）。"""
        if not isinstance(en, str):
            return False
        raw_k = en.strip()
        nk = normalize_en(raw_k)
        if not nk:
            return False
        v = zh.strip() if isinstance(zh, str) else ""
        with self._lock:
            self._load_if_needed()
            bucket = self._data["names"]
            changed = False
            if v:
                if raw_k != nk and raw_k in bucket:
                    del bucket[raw_k]
                    changed = True
                if bucket.get(nk) != v:
                    bucket[nk] = v
                    changed = True
            else:
                if nk in bucket:
                    del bucket[nk]
                    changed = True
                if raw_k in bucket:
                    del bucket[raw_k]
                    changed = True
            if changed:
                self._save_atomic()
            return changed

    def set_cat_user(self, en: str, cat: str) -> bool:
        """设置或清除用户自定义分类（cat 为空时删除，恢复自动分类）。"""
        if not isinstance(en, str):
            return False
        raw_k = en.strip()
        nk = categorize.normalize_key(raw_k)
        if not nk:
            return False
        v = cat.strip() if isinstance(cat, str) else ""
        if v and v not in categorize.CATEGORIES:
            return False
        with self._lock:
            self._load_if_needed()
            bucket = self._data["cat_user"]
            changed = False
            if v:
                if raw_k != nk and raw_k in bucket:
                    del bucket[raw_k]
                    changed = True
                if bucket.get(nk) != v:
                    bucket[nk] = v
                    changed = True
            else:
                if nk in bucket:
                    del bucket[nk]
                    changed = True
                if raw_k in bucket:
                    del bucket[raw_k]
                    changed = True
            if changed:
                self._save_atomic()
            return changed


# 模块级默认单例
_default_dict: Optional[TagDict] = None
_default_cache: Optional[TranslationCache] = None
_singleton_lock = threading.RLock()


def get_default_dict() -> TagDict:
    global _default_dict
    with _singleton_lock:
        if _default_dict is None:
            _default_dict = TagDict()
        return _default_dict


def get_default_cache() -> TranslationCache:
    global _default_cache
    with _singleton_lock:
        if _default_cache is None:
            _default_cache = TranslationCache()
        return _default_cache


def lookup_one_en(
    text: str,
    tag_dict: Optional[TagDict] = None,
    cache: Optional[TranslationCache] = None,
) -> Optional[str]:
    """单条英文→中文查找（优先级：用户自定义 names > 词库 > en2zh 缓存）。"""
    if not isinstance(text, str):
        return None
    s = text.strip()
    if not s:
        return None
    td = tag_dict if tag_dict is not None else get_default_dict()
    tc = cache if cache is not None else get_default_cache()
    if tc is not None:
        hit = tc.get("names", s)
        if hit:
            return hit
    if td is not None:
        hit = td.lookup_one(s)
        if hit:
            return hit
    if tc is not None:
        hit = tc.get("en2zh", s)
        if hit:
            return hit
    return None


def lookup(
    texts: Iterable[str],
    tag_dict: Optional[TagDict] = None,
    cache: Optional[TranslationCache] = None,
) -> Dict[str, str]:
    """批量查找英文→中文（优先级：names > 词库 > en2zh 缓存）。"""
    td = tag_dict if tag_dict is not None else get_default_dict()
    tc = cache if cache is not None else get_default_cache()
    result: Dict[str, str] = {}
    for raw in texts:
        if not isinstance(raw, str):
            continue
        hit = lookup_one_en(raw, tag_dict=td, cache=tc)
        if hit:
            result[raw] = hit
    return result


def lookup_zh_one(
    text: str,
    tag_dict: Optional[TagDict] = None,
    cache: Optional[TranslationCache] = None,
) -> Optional[str]:
    """单条中文→英文查找（只读 zh2en 缓存 + 词库完全相等反查）。"""
    if not isinstance(text, str):
        return None
    s = text.strip()
    if not s:
        return None
    td = tag_dict if tag_dict is not None else get_default_dict()
    tc = cache if cache is not None else get_default_cache()
    if tc is not None:
        hit = tc.get("zh2en", s)
        if hit:
            return hit
    if td is not None:
        hit = td.lookup_zh_exact(s)
        if hit:
            return hit
    return None


def lookup_zh(
    texts: Iterable[str],
    tag_dict: Optional[TagDict] = None,
    cache: Optional[TranslationCache] = None,
) -> Dict[str, str]:
    """批量中文→英文查找（只读 zh2en 缓存 + 词库完全相等反查）。"""
    td = tag_dict if tag_dict is not None else get_default_dict()
    tc = cache if cache is not None else get_default_cache()
    result: Dict[str, str] = {}
    for raw in texts:
        if not isinstance(raw, str):
            continue
        hit = lookup_zh_one(raw, tag_dict=td, cache=tc)
        if hit:
            result[raw] = hit
    return result


def rename_en(
    en: str,
    zh: str,
    tag_dict: Optional[TagDict] = None,
    cache: Optional[TranslationCache] = None,
) -> str:
    """设置或清除（zh 为空）英文词条的用户自定义译名，返回当前生效的译名。"""
    td = tag_dict if tag_dict is not None else get_default_dict()
    tc = cache if cache is not None else get_default_cache()
    if tc is not None:
        tc.set_name(en, zh)
    return lookup_one_en(en, tag_dict=td, cache=tc) or ""


def search_zh(
    q: str,
    limit: int = 20,
    tag_dict: Optional[TagDict] = None,
) -> List[Dict[str, str]]:
    """通过中文查找英文标签（完全相等 > 开头 > 包含，同级按行序）。"""
    td = tag_dict if tag_dict is not None else get_default_dict()
    return td.search_zh(q, limit=limit)


def lookup_cat_one(
    en: str,
    table: Optional[categorize.CategoryTable] = None,
    cache: Optional[TranslationCache] = None,
) -> Optional[str]:
    """单条标签分类查找：cat_user > is_r18 > table > cat 缓存 > rule_category > None。"""
    if not isinstance(en, str):
        return None
    s = en.strip()
    if not s:
        return None
    nk = categorize.normalize_key(s)
    if not nk:
        return None
    tb = table if table is not None else categorize.get_default_table()
    tc = cache if cache is not None else get_default_cache()

    if tc is not None:
        hit = tc.get("cat_user", s)
        if hit and hit in categorize.CATEGORIES:
            return hit
    if categorize.is_r18(s):
        return "r18"
    if tb is not None:
        hit = tb.get(nk)
        if hit:
            return hit
    if tc is not None:
        hit = tc.get("cat", s)
        if hit and hit in categorize.CATEGORIES:
            return hit
    return categorize.rule_category(s)


def lookup_cat(
    texts: Iterable[str],
    table: Optional[categorize.CategoryTable] = None,
    cache: Optional[TranslationCache] = None,
) -> Dict[str, str]:
    """批量查找标签分类（查不到的不放进结果）。"""
    tb = table if table is not None else categorize.get_default_table()
    tc = cache if cache is not None else get_default_cache()
    result: Dict[str, str] = {}
    for raw in texts:
        if not isinstance(raw, str):
            continue
        hit = lookup_cat_one(raw, table=tb, cache=tc)
        if hit:
            result[raw] = hit
    return result


def set_cat(
    en: str,
    cat: str,
    table: Optional[categorize.CategoryTable] = None,
    cache: Optional[TranslationCache] = None,
) -> str:
    """设置或清除（cat 为空）用户自定义分类，返回重新查到的分类（可能为空串）。"""
    tb = table if table is not None else categorize.get_default_table()
    tc = cache if cache is not None else get_default_cache()
    if tc is not None:
        tc.set_cat_user(en, cat)
    return lookup_cat_one(en, table=tb, cache=tc) or ""


# ---------------------------------------------------------------------------
# 翻译提示词拼装与编号结果解析
# ---------------------------------------------------------------------------

EN2ZH_SYSTEM_PROMPT = (
    "You are a concise translator for AI image generation prompts (English to Simplified Chinese).\n"
    "Rules:\n"
    "1. Translate each numbered line strictly one-to-one into concise, natural Simplified Chinese.\n"
    "2. Keep the exact same numbering format: `1. <translation>`, one item per line.\n"
    "3. Output ONLY the numbered translations. No explanations, no notes, no extra text, no quotes.\n"
    "4. Do NOT skip, merge, or reorder any numbered item.\n"
    "5. If an item contains weighted syntax like (phrase:1.2), keep the meaning accurate."
)

ZH2EN_SYSTEM_PROMPT = (
    "You are a precise translator for AI image generation prompts (Chinese to English).\n"
    "Rules:\n"
    "1. Translate short phrases or keywords into concise lowercase English prompt tags (no trailing period).\n"
    "2. Translate full sentences into natural English sentences.\n"
    "3. If an item contains weighted syntax like (词:1.2), preserve the parentheses and numeric weight exactly, translating only the words inside before the colon.\n"
    "4. Do NOT add details not present in the source text. Do NOT explain or add quotes.\n"
    "5. Keep the exact same numbering format: `1. <translation>`, one item per line.\n"
    "6. Output ONLY the numbered translations. Do NOT skip, merge, or reorder any item."
)


def build_translate_prompt(items: Sequence[str], direction: str) -> Tuple[str, str]:
    """拼装批量翻译的 (system_prompt, user_prompt)。

    direction 为 "en2zh" 或 "zh2en"。
    """
    if direction == "en2zh":
        sys_prompt = EN2ZH_SYSTEM_PROMPT
    elif direction == "zh2en":
        sys_prompt = ZH2EN_SYSTEM_PROMPT
    else:
        raise ValueError(f"Unsupported translation direction: {direction}")

    lines: List[str] = []
    for idx, item in enumerate(items, start=1):
        clean = _WS_RE.sub(" ", str(item).replace("\r", " ").replace("\n", " ")).strip()
        lines.append(f"{idx}. {clean}")
    return sys_prompt, "\n".join(lines)


CLASSIFY_SYSTEM_PROMPT = (
    "Classify each Stable Diffusion prompt tag into EXACTLY ONE category key from:\n"
    "person, outfit, expression, action, camera, scene, style, prop, r18\n"
    "Category definitions:\n"
    "- person: character, count, hair, eyes, skin, body, makeup, animal ears/tail/wings/halo, character (series)\n"
    "- outfit: worn items = outfit (clothes, footwear, headwear, jewelry, glasses, gloves, belt, hair accessories)\n"
    "- expression: facial expression, gaze, eyes state, mouth, tears\n"
    "- action: pose, gesture, interaction, holding something\n"
    "- camera: angle, framing, shot type, focus, depth of field\n"
    "- scene: background, location, furniture/room items, lighting, weather, plants/animals\n"
    "- style: art style, quality, artist/copyright/character meta tags, watermark, text, comic, LoRA triggers\n"
    "- prop: held items = prop (weapons, umbrella, phone, book, food, bag, plushie)\n"
    "- r18: explicit sexual content = r18; suggestive but not explicit is NOT r18\n"
    "Output ONLY one line per item in the exact format `1. key`, with no explanations or extra text."
)


def build_classify_prompt(items: Sequence[str]) -> Tuple[str, str]:
    """拼装批量分类的 (system_prompt, user_prompt)。"""
    lines: List[str] = []
    for idx, item in enumerate(items, start=1):
        clean = _WS_RE.sub(" ", str(item).replace("\r", " ").replace("\n", " ")).strip()
        lines.append(f"{idx}. {clean}")
    return CLASSIFY_SYSTEM_PROMPT, "\n".join(lines)


def strip_thinking(text: str) -> str:
    """移除模型输出中的 <think>...</think> 推理段（含未闭合截断）。"""
    if not text:
        return ""
    s = _THINK_BLOCK_RE.sub("", text)
    lower = s.lower()
    close_idx = lower.rfind("</think>")
    if close_idx != -1:
        s = s[close_idx + len("</think>") :]
    else:
        open_idx = lower.find("<think>")
        if open_idx != -1:
            s = s[:open_idx]
    return s.strip()


def _clean_translated_value(val: str) -> str:
    s = val.strip()
    if len(s) >= 2 and s[0] == s[-1] and s[0] in ('"', "'", "`"):
        inner = s[1:-1].strip()
        if inner:
            s = inner
    return s


def parse_numbered_response(
    text: str,
    count: int,
) -> Tuple[Dict[int, str], List[int]]:
    """解析带编号的翻译输出。

    返回 (results, missing)：
    - results: {1-based编号: 译文}
    - missing: 缺失的 1-based 编号升序列表
    """
    if count <= 0:
        return {}, []

    cleaned = strip_thinking(text)
    results: Dict[int, str] = {}

    for raw_line in cleaned.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        m = _NUMBERED_LINE_RE.match(line)
        if not m:
            continue
        idx = int(m.group(1))
        val = _clean_translated_value(m.group(2))
        if 1 <= idx <= count and val and idx not in results:
            results[idx] = val

    # 单条翻译兜底：模型有时省略 "1. " 直接返回一行译文
    if count == 1 and 1 not in results and cleaned:
        non_empty = [ln.strip() for ln in cleaned.splitlines() if ln.strip()]
        if non_empty:
            fallback = _clean_translated_value(non_empty[0])
            if fallback:
                results[1] = fallback

    missing = [i for i in range(1, count + 1) if i not in results]
    return results, missing

# -*- coding: utf-8 -*-
"""ComfyUI-PromptBlocks 节点定义与 HTTP 路由。

设计约束：
- 本模块在没有 torch / comfy / server / aiohttp 的环境下也必须能直接 import。
- 任何需要 ComfyUI 运行时对象的地方都在函数内部延迟导入。
- 路由注册失败不影响节点加载。
"""

from __future__ import annotations

import json
import logging
import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

try:
    from . import categorize
    from . import core
    from . import parse as pb_parse
except ImportError:
    import categorize
    import core
    import parse as pb_parse

logger = logging.getLogger("ComfyUI-PromptBlocks")

TRANSLATE_BATCH_SIZE = 20

# 区分 optional lazy 输入“未接线”（_MISSING）与“已接线但尚未求值”（None）
_MISSING = object()
_WEIGHT_FORBIDDEN_RE = re.compile(r"[():]+")
_FIRST_WORD_RE = re.compile(r"[A-Za-z0-9]+")


def _is_interrupt_exception(exc: BaseException) -> bool:
    """判断异常是否为 ComfyUI 的 InterruptProcessingException。"""
    try:
        from comfy.model_management import InterruptProcessingException

        if isinstance(exc, InterruptProcessingException):
            return True
    except Exception:
        pass
    return type(exc).__name__ == "InterruptProcessingException"


def _clean_zh2en_value(val: str, is_sentence: bool, weighted: bool) -> str:
    """清理中译英结果：标签去两端句号、句子保留句号；带权重块去掉 () 和 :。"""
    s = (val or "").strip()
    if not s:
        return ""
    if not is_sentence:
        s = s.strip(".。").strip()
    if weighted and ("(" in s or ")" in s or ":" in s):
        s = _WEIGHT_FORBIDDEN_RE.sub("", s)
        s = " ".join(s.split())
    return s


def _parse_state_and_zh_blocks(state: Any) -> Tuple[Optional[str], List[Dict[str, Any]], bool]:
    """解析主节点 state，返回 (out_str, 未停用且含中文的块元数据列表, clean_enabled)。

    防呆规则：只有 state 为合法 JSON 对象、存在 dict 类型 opts、且 opts["clean"] 严格等于布尔 False 时
    才视为关闭自动整理；空串、解析失败、无 opts 或非布尔 false 一律当开启（True）。
    """
    if not isinstance(state, str) or not state.strip():
        return None, [], True
    try:
        parsed = json.loads(state)
    except Exception:
        return None, [], True
    if not isinstance(parsed, dict):
        return None, [], True

    opts = parsed.get("opts")
    clean_enabled = not (isinstance(opts, dict) and opts.get("clean") is False)

    if not isinstance(parsed.get("out"), str):
        return None, [], clean_enabled

    out_str = parsed["out"]
    raw_blocks = parsed.get("blocks")
    zh_blocks: List[Dict[str, Any]] = []
    if isinstance(raw_blocks, list):
        for blk in raw_blocks:
            if not isinstance(blk, dict) or blk.get("off"):
                continue
            en_val = str(blk.get("en") or "").strip()
            if not en_val or not pb_parse.has_chinese(en_val):
                continue
            w = pb_parse.round_weight(blk.get("w", 1))
            zh_blocks.append(
                {
                    "en": en_val,
                    "is_sentence": blk.get("kind") == "sentence",
                    "weighted": w != 1,
                }
            )
    return out_str, zh_blocks, clean_enabled


def _parse_state_meta(state: Any) -> Tuple[Optional[str], bool]:
    """解析 state 中的 src 指纹与 opts.lock 标志，解析失败一律返回 (None, False)。"""
    if not isinstance(state, str) or not state.strip():
        return None, False
    try:
        parsed = json.loads(state)
    except Exception:
        return None, False
    if not isinstance(parsed, dict):
        return None, False

    raw_src = parsed.get("src")
    src = raw_src if isinstance(raw_src, str) and raw_src else None
    opts = parsed.get("opts")
    locked = isinstance(opts, dict) and opts.get("lock") is True
    return src, locked


def _is_upstream_changed(out_str: Optional[str], state: Any, draft: str) -> bool:
    """判断已有修改（out_str 非空）且未锁定时，上游草稿相对 src 指纹是否已变化。"""
    if out_str is None:
        return False
    src, locked = _parse_state_meta(state)
    if locked or src is None:
        return False
    return src != pb_parse.draft_fingerprint(draft)


def _aggregate_zh_meta(zh_blocks: Sequence[Dict[str, Any]]) -> Dict[str, Dict[str, bool]]:
    """按原始中文聚合块属性（保序去重）。"""
    meta: Dict[str, Dict[str, bool]] = {}
    for blk in zh_blocks:
        key = blk["en"]
        if key not in meta:
            meta[key] = {
                "is_sentence": bool(blk["is_sentence"]),
                "weighted": bool(blk["weighted"]),
            }
        else:
            if blk["is_sentence"]:
                meta[key]["is_sentence"] = True
            if blk["weighted"]:
                meta[key]["weighted"] = True
    return meta


def _collect_en_blocks(text: Any) -> List[str]:
    """解析提示词文本，收集不含中文的块原始 en（去重保序，保留句中权重括号）。"""
    draft = "" if text is None else str(text)
    blocks = pb_parse.parse(draft)
    unique_ens: List[str] = []
    seen = set()
    for blk in blocks:
        en = str(blk.get("en") or "").strip()
        if not en or pb_parse.has_chinese(en) or en in seen:
            continue
        seen.add(en)
        unique_ens.append(en)
    return unique_ens


def _collect_tag_blocks(text: Any) -> List[str]:
    """解析提示词文本，仅收集 kind=='tag' 且不含中文的块原始 en（去重保序）。"""
    draft = "" if text is None else str(text)
    blocks = pb_parse.parse(draft)
    unique_ens: List[str] = []
    seen = set()
    for blk in blocks:
        if blk.get("kind") != "tag":
            continue
        en = str(blk.get("en") or "").strip()
        if not en or pb_parse.has_chinese(en) or en in seen:
            continue
        seen.add(en)
        unique_ens.append(en)
    return unique_ens


class PromptBlocks:
    """提示词积木节点（主节点，输出节点）。"""

    @classmethod
    def INPUT_TYPES(cls) -> Dict[str, Any]:
        return {
            "required": {
                "text": ("STRING", {"forceInput": True}),
                "state": ("STRING", {"default": "", "multiline": False}),
            },
            "optional": {
                "clip": ("CLIP", {"lazy": True}),
            },
        }

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("text",)
    FUNCTION = "run"
    CATEGORY = "PromptBlocks"
    OUTPUT_NODE = True

    def check_lazy_status(
        self,
        text: str = "",
        state: str = "",
        clip: Any = _MISSING,
        tag_dict: Optional[core.TagDict] = None,
        cache: Optional[core.TranslationCache] = None,
    ) -> List[str]:
        """仅当有未停用的中文块且词库/缓存未全命中、并且 clip 已接线未求值时才请求 clip。"""
        if clip is not None:
            return []
        try:
            out_str, zh_blocks, _ = _parse_state_and_zh_blocks(state)
            if out_str is None or not zh_blocks:
                return []
            draft = "" if text is None else str(text)
            if _is_upstream_changed(out_str, state, draft):
                return []
            td = tag_dict if tag_dict is not None else core.get_default_dict()
            tc = cache if cache is not None else core.get_default_cache()
            for orig_zh in _aggregate_zh_meta(zh_blocks):
                if not core.lookup_zh_one(orig_zh, tag_dict=td, cache=tc):
                    return ["clip"]
            return []
        except Exception as exc:
            if _is_interrupt_exception(exc):
                raise
            logger.warning("PromptBlocks check_lazy_status failed: %s", exc)
            return []

    def run(
        self,
        text: str,
        state: str = "",
        clip: Any = _MISSING,
        tag_dict: Optional[core.TagDict] = None,
        cache: Optional[core.TranslationCache] = None,
    ) -> Dict[str, Any]:
        draft = "" if text is None else str(text)
        out_str, zh_blocks, clean_enabled = _parse_state_and_zh_blocks(state)

        def _run_draft(reloaded: bool = False) -> Dict[str, Any]:
            used = draft
            if clean_enabled:
                try:
                    used, _ = pb_parse.normalize(draft)
                except Exception as exc:
                    if _is_interrupt_exception(exc):
                        raise
                    logger.warning("PromptBlocks normalize failed: %s", exc)
                    used = draft
            ui: Dict[str, Any] = {"draft": [draft], "used": [used]}
            if reloaded:
                ui["reloaded"] = [True]
            return {
                "ui": ui,
                "result": (used,),
            }

        if out_str is None:
            return _run_draft(reloaded=False)

        if _is_upstream_changed(out_str, state, draft):
            return _run_draft(reloaded=True)

        used = out_str
        if not zh_blocks:
            return {
                "ui": {"draft": [draft], "used": [used]},
                "result": (used,),
            }

        translated_map: Dict[str, str] = {}
        unsupported_clip = False
        try:
            td = tag_dict if tag_dict is not None else core.get_default_dict()
            tc = cache if cache is not None else core.get_default_cache()
            meta = _aggregate_zh_meta(zh_blocks)

            raw_resolved: Dict[str, str] = {}
            to_model: List[str] = []
            for orig_zh in meta:
                hit = core.lookup_zh_one(orig_zh, tag_dict=td, cache=tc)
                if hit:
                    raw_resolved[orig_zh] = hit
                else:
                    to_model.append(orig_zh)

            if to_model and clip is not None and clip is not _MISSING:
                model_res, _, unsupported_clip = _translate_batch_with_retry(clip, to_model, "zh2en")
                if model_res:
                    to_cache: Dict[str, str] = {}
                    for orig_zh, raw_en in model_res.items():
                        cleaned_for_cache = _clean_zh2en_value(
                            raw_en,
                            is_sentence=meta[orig_zh]["is_sentence"],
                            weighted=False,
                        )
                        if cleaned_for_cache:
                            raw_resolved[orig_zh] = cleaned_for_cache
                            to_cache[orig_zh] = cleaned_for_cache
                    if to_cache:
                        try:
                            tc.update("zh2en", to_cache)
                        except Exception as exc:
                            if _is_interrupt_exception(exc):
                                raise
                            logger.warning("PromptBlocks zh2en cache save failed: %s", exc)

            for orig_zh, raw_en in raw_resolved.items():
                info = meta[orig_zh]
                final_en = _clean_zh2en_value(
                    raw_en,
                    is_sentence=info["is_sentence"],
                    weighted=info["weighted"],
                )
                if final_en:
                    translated_map[orig_zh] = final_en

            # 长的先替换，避免短词误切包含它的长词（权重括号保留）
            for orig_zh in sorted(translated_map.keys(), key=len, reverse=True):
                used = used.replace(orig_zh, translated_map[orig_zh])
        except Exception as exc:
            if _is_interrupt_exception(exc):
                raise
            logger.warning("PromptBlocks zh2en translation failed: %s", exc)

        ui: Dict[str, Any] = {
            "draft": [draft],
            "used": [used],
            "translated": [json.dumps(translated_map, ensure_ascii=False)],
        }
        if unsupported_clip:
            ui["pb_error"] = ["unsupported_clip"]
        return {
            "ui": ui,
            "result": (used,),
        }


class PromptBlocksAnnotate:
    """提示词积木·补中文节点（接在文本编码之后，将补中文并入主出图任务）。"""

    @classmethod
    def INPUT_TYPES(cls) -> Dict[str, Any]:
        return {
            "required": {
                "conditioning": ("CONDITIONING",),
                "text": ("STRING", {"forceInput": True}),
            },
            "optional": {
                "clip": ("CLIP", {"lazy": True}),
            },
        }

    RETURN_TYPES = ("CONDITIONING",)
    RETURN_NAMES = ("conditioning",)
    FUNCTION = "annotate"
    CATEGORY = "PromptBlocks"
    OUTPUT_NODE = True

    def check_lazy_status(
        self,
        conditioning: Any = None,
        text: str = "",
        clip: Any = _MISSING,
        tag_dict: Optional[core.TagDict] = None,
        cache: Optional[core.TranslationCache] = None,
        cat_table: Optional[categorize.CategoryTable] = None,
    ) -> List[str]:
        """存在词库/缓存未命中的英文块或未分类标签、且 clip 已接线未求值时请求 clip。"""
        if clip is not None:
            return []
        try:
            td = tag_dict if tag_dict is not None else core.get_default_dict()
            tc = cache if cache is not None else core.get_default_cache()
            tb = cat_table if cat_table is not None else categorize.get_default_table()
            for en in _collect_en_blocks(text):
                if not core.lookup_one_en(en, tag_dict=td, cache=tc):
                    return ["clip"]
            for en in _collect_tag_blocks(text):
                if not core.lookup_cat_one(en, table=tb, cache=tc):
                    return ["clip"]
            return []
        except Exception as exc:
            if _is_interrupt_exception(exc):
                raise
            logger.warning("PromptBlocksAnnotate check_lazy_status failed: %s", exc)
            return []

    def annotate(
        self,
        conditioning: Any,
        text: str = "",
        clip: Any = _MISSING,
        tag_dict: Optional[core.TagDict] = None,
        cache: Optional[core.TranslationCache] = None,
        cat_table: Optional[categorize.CategoryTable] = None,
    ) -> Dict[str, Any]:
        annot_map: Dict[str, str] = {}
        cat_map: Dict[str, str] = {}
        unsupported_clip = False
        tc = None
        try:
            td = tag_dict if tag_dict is not None else core.get_default_dict()
            tc = cache if cache is not None else core.get_default_cache()
            unique_ens = _collect_en_blocks(text)

            missing: List[str] = []
            for en in unique_ens:
                hit = core.lookup_one_en(en, tag_dict=td, cache=tc)
                if hit:
                    annot_map[en] = hit
                else:
                    missing.append(en)

            if missing and clip is not None and clip is not _MISSING:
                model_res, _, unsupported_clip = _translate_batch_with_retry(clip, missing, "en2zh")
                if model_res:
                    annot_map.update(model_res)
                    try:
                        tc.update("en2zh", model_res)
                    except Exception as exc:
                        if _is_interrupt_exception(exc):
                            raise
                        logger.warning("PromptBlocksAnnotate cache save failed: %s", exc)
        except Exception as exc:
            if _is_interrupt_exception(exc):
                raise
            logger.warning("PromptBlocksAnnotate failed: %s", exc)

        # 标签积木分类（独立异常保护，不影响翻译结果和 conditioning 输出）
        try:
            tb = cat_table if cat_table is not None else categorize.get_default_table()
            if tc is None:
                tc = cache if cache is not None else core.get_default_cache()
            tag_ens = _collect_tag_blocks(text)
            cat_missing: List[str] = []
            for en in tag_ens:
                hit = core.lookup_cat_one(en, table=tb, cache=tc)
                if hit:
                    cat_map[en] = hit
                else:
                    cat_missing.append(en)

            # 翻译时已发现编码器不能生成文字，就不再让它分类
            if cat_missing and clip is not None and clip is not _MISSING and not unsupported_clip:
                cat_res, cat_unsupported = _classify_batch(clip, cat_missing)
                if cat_unsupported:
                    unsupported_clip = True
                if cat_res:
                    cat_map.update(cat_res)
                    try:
                        tc.update("cat", cat_res)
                    except Exception as exc:
                        if _is_interrupt_exception(exc):
                            raise
                        logger.warning("PromptBlocksAnnotate cat cache save failed: %s", exc)
        except Exception as exc:
            if _is_interrupt_exception(exc):
                raise
            logger.warning("PromptBlocksAnnotate classify failed: %s", exc)

        ui: Dict[str, Any] = {
            "annot": [json.dumps(annot_map, ensure_ascii=False)],
            "cats": [json.dumps(cat_map, ensure_ascii=False)],
        }
        if unsupported_clip:
            ui["pb_error"] = ["unsupported_clip"]
        return {
            "ui": ui,
            "result": (conditioning,),
        }


def _estimate_max_length(items: Sequence[str], direction: str) -> int:
    total_chars = sum(len(s) for s in items)
    # 中文转英文通常词元数偏多，英文转中文相对紧凑；留足余量防截断
    factor = 3 if direction == "zh2en" else 2
    est = total_chars * factor + len(items) * 32 + 96
    return max(192, min(4096, est))


def _generate_with_clip(
    clip: Any,
    system_prompt: str,
    user_prompt: str,
    max_length: int,
) -> str:
    """参照 comfy_extras/nodes_textgen.py 调用 clip.tokenize / generate / decode。"""
    tokens = None
    try:
        tokens = clip.tokenize(
            user_prompt,
            skip_template=False,
            min_length=1,
            thinking=False,
            system_prompt=system_prompt,
        )
    except TypeError:
        try:
            tokens = clip.tokenize(user_prompt, system_prompt=system_prompt)
        except TypeError:
            tokens = clip.tokenize(f"{system_prompt}\n\n{user_prompt}")

    try:
        generated_ids = clip.generate(
            tokens,
            do_sample=False,
            max_length=max_length,
        )
    except TypeError:
        generated_ids = clip.generate(tokens, max_length=max_length)

    raw_text = clip.decode(generated_ids)
    return core.strip_thinking(str(raw_text or ""))


def _translate_batch_with_retry(
    clip: Any,
    items: Sequence[str],
    direction: str,
) -> Tuple[Dict[str, str], List[str], bool]:
    """批量调用 clip 翻译，缺编号的逐条重试一次。中断异常原样抛出；编码器不支持时立刻停止。"""
    translated: Dict[str, str] = {}
    missing_items: List[str] = []

    for start in range(0, len(items), TRANSLATE_BATCH_SIZE):
        chunk = list(items[start : start + TRANSLATE_BATCH_SIZE])
        sys_p, user_p = core.build_translate_prompt(chunk, direction)
        max_len = _estimate_max_length(chunk, direction)

        parsed: Dict[int, str] = {}
        missing_idxs: List[int] = list(range(1, len(chunk) + 1))
        try:
            raw = _generate_with_clip(clip, sys_p, user_p, max_len)
            parsed, missing_idxs = core.parse_numbered_response(raw, len(chunk))
        except (AttributeError, NotImplementedError) as exc:
            logger.warning("PromptBlocksTranslate unsupported clip: %s", exc)
            missing_items.extend(items[start:])
            return translated, missing_items, True
        except Exception as exc:
            if _is_interrupt_exception(exc):
                raise
            logger.warning("PromptBlocksTranslate batch failed: %s", exc)

        for idx, val in parsed.items():
            translated[chunk[idx - 1]] = val

        # 缺失编号逐条重试一次
        for pos, idx in enumerate(missing_idxs):
            item = chunk[idx - 1]
            single_sys, single_user = core.build_translate_prompt([item], direction)
            single_max = _estimate_max_length([item], direction)
            try:
                raw_single = _generate_with_clip(clip, single_sys, single_user, single_max)
                one_map, _ = core.parse_numbered_response(raw_single, 1)
                if 1 in one_map and one_map[1]:
                    translated[item] = one_map[1]
                    continue
            except (AttributeError, NotImplementedError) as exc:
                logger.warning("PromptBlocksTranslate unsupported clip: %s", exc)
                missing_items.extend(chunk[i - 1] for i in missing_idxs[pos:])
                missing_items.extend(items[start + TRANSLATE_BATCH_SIZE :])
                return translated, missing_items, True
            except Exception as exc:
                if _is_interrupt_exception(exc):
                    raise
                logger.warning("PromptBlocksTranslate retry failed for %r: %s", item, exc)
            missing_items.append(item)

    return translated, missing_items, False


def _classify_batch(
    clip: Any,
    items: Sequence[str],
) -> Tuple[Dict[str, str], bool]:
    """批量调用 clip 为标签分类（不做逐条重试）。中断异常原样抛出；编码器不支持时立刻停止。"""
    classified: Dict[str, str] = {}
    for start in range(0, len(items), TRANSLATE_BATCH_SIZE):
        chunk = list(items[start : start + TRANSLATE_BATCH_SIZE])
        sys_p, user_p = core.build_classify_prompt(chunk)
        max_len = max(64, min(4096, len(chunk) * 8 + 32))
        try:
            raw = _generate_with_clip(clip, sys_p, user_p, max_len)
            parsed, _ = core.parse_numbered_response(raw, len(chunk))
        except (AttributeError, NotImplementedError) as exc:
            logger.warning("PromptBlocksAnnotate classify unsupported clip: %s", exc)
            return classified, True
        except Exception as exc:
            if _is_interrupt_exception(exc):
                raise
            logger.warning("PromptBlocksAnnotate classify batch failed: %s", exc)
            continue

        for idx, val in parsed.items():
            m = _FIRST_WORD_RE.search(val)
            if not m:
                continue
            word = m.group(0).lower()
            if word in categorize.CATEGORIES:
                classified[chunk[idx - 1]] = word

    return classified, False


class PromptBlocksTranslate:
    """前端内部翻译节点：复用工作流中的 CLIP（LLM 文本编码器）完成批量翻译。"""

    @classmethod
    def INPUT_TYPES(cls) -> Dict[str, Any]:
        return {
            "required": {
                "clip": ("CLIP",),
                "items": ("STRING", {"default": "[]", "multiline": True}),
                "direction": (["en2zh", "zh2en"], {"default": "en2zh"}),
            }
        }

    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("result",)
    FUNCTION = "translate"
    CATEGORY = "PromptBlocks/internal"
    OUTPUT_NODE = True

    @classmethod
    def IS_CHANGED(cls, clip: Any = None, items: str = "[]", direction: str = "en2zh") -> float:
        return float("nan")

    def translate(
        self,
        clip: Any,
        items: str,
        direction: str = "en2zh",
        tag_dict: Optional[core.TagDict] = None,
        cache: Optional[core.TranslationCache] = None,
    ) -> Dict[str, Any]:
        if direction not in ("en2zh", "zh2en"):
            direction = "en2zh"

        try:
            raw_list = json.loads(items) if isinstance(items, str) else list(items)
        except Exception:
            raw_list = []

        if not isinstance(raw_list, list):
            raw_list = []

        # 去重保序，忽略空项
        unique_items: List[str] = []
        seen = set()
        for entry in raw_list:
            if not isinstance(entry, str):
                continue
            cleaned = entry.strip()
            if not cleaned or cleaned in seen:
                continue
            seen.add(cleaned)
            unique_items.append(cleaned)

        td = tag_dict if tag_dict is not None else core.get_default_dict()
        tc = cache if cache is not None else core.get_default_cache()

        translations: Dict[str, str] = {}
        to_model: List[str] = []

        for item in unique_items:
            if direction == "en2zh":
                cached = core.lookup_one_en(item, tag_dict=td, cache=tc)
            else:
                cached = core.lookup_zh_one(item, tag_dict=td, cache=tc)
            if cached:
                translations[item] = cached
            else:
                to_model.append(item)

        missing: List[str] = []
        unsupported_clip = False
        if to_model:
            if clip is None:
                missing = list(to_model)
            else:
                model_res, missing, unsupported_clip = _translate_batch_with_retry(clip, to_model, direction)
                if model_res:
                    translations.update(model_res)
                    try:
                        tc.update(direction, model_res)
                    except Exception as exc:
                        if _is_interrupt_exception(exc):
                            raise
                        logger.warning("PromptBlocksTranslate cache save failed: %s", exc)

        payload = json.dumps(
            {
                "direction": direction,
                "translations": translations,
                "missing": missing,
            },
            ensure_ascii=False,
        )
        ui: Dict[str, Any] = {"result": [payload]}
        if unsupported_clip:
            ui["pb_error"] = ["unsupported_clip"]
        return {
            "ui": ui,
            "result": (payload,),
        }


NODE_CLASS_MAPPINGS = {
    "PromptBlocks": PromptBlocks,
    "PromptBlocksAnnotate": PromptBlocksAnnotate,
    "PromptBlocksTranslate": PromptBlocksTranslate,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "PromptBlocks": "提示词积木 Prompt Blocks",
    "PromptBlocksAnnotate": "提示词积木·补中文 Prompt Blocks Annotate",
    "PromptBlocksTranslate": "提示词积木·内部翻译 Prompt Blocks Translate",
}

_ROUTES_REGISTERED = False


def register_routes() -> bool:
    """注册只读查词、反查与改译名 HTTP 路由（不触发模型）。失败不影响节点加载。"""
    global _ROUTES_REGISTERED
    if _ROUTES_REGISTERED:
        return True
    try:
        from aiohttp import web
        from server import PromptServer
    except Exception:
        return False

    instance = getattr(PromptServer, "instance", None)
    routes = getattr(instance, "routes", None)
    if routes is None:
        return False

    try:
        @routes.post("/prompt_blocks/lookup")
        async def _pb_lookup(request: Any) -> Any:
            try:
                body = await request.json()
            except Exception:
                body = {}
            texts = body.get("texts") if isinstance(body, dict) else []
            if not isinstance(texts, list):
                texts = []
            translations = core.lookup(texts)
            categories = core.lookup_cat(texts)
            return web.json_response({"translations": translations, "categories": categories})

        @routes.post("/prompt_blocks/lookup_zh")
        async def _pb_lookup_zh(request: Any) -> Any:
            try:
                body = await request.json()
            except Exception:
                body = {}
            texts = body.get("texts") if isinstance(body, dict) else []
            if not isinstance(texts, list):
                texts = []
            translations = core.lookup_zh(texts)
            return web.json_response({"translations": translations})

        @routes.post("/prompt_blocks/rename")
        async def _pb_rename(request: Any) -> Any:
            try:
                body = await request.json()
            except Exception:
                body = {}
            en = body.get("en", "") if isinstance(body, dict) else ""
            zh = body.get("zh", "") if isinstance(body, dict) else ""
            if not isinstance(en, str) or not en.strip():
                return web.json_response({"ok": False, "en": "", "zh": ""}, status=400)
            resolved = core.rename_en(en, zh if isinstance(zh, str) else "")
            return web.json_response({"ok": True, "en": en.strip(), "zh": resolved})

        @routes.post("/prompt_blocks/set_cat")
        async def _pb_set_cat(request: Any) -> Any:
            try:
                body = await request.json()
            except Exception:
                body = {}
            en = body.get("en", "") if isinstance(body, dict) else ""
            cat = body.get("cat", "") if isinstance(body, dict) else ""
            if not isinstance(en, str) or not en.strip():
                return web.json_response({"ok": False, "en": "", "cat": ""}, status=400)
            if not isinstance(cat, str):
                return web.json_response({"ok": False, "en": en.strip(), "cat": ""}, status=400)
            cat_clean = cat.strip()
            if cat_clean and cat_clean not in categorize.CATEGORIES:
                return web.json_response({"ok": False, "en": en.strip(), "cat": ""}, status=400)
            resolved = core.set_cat(en, cat_clean)
            return web.json_response({"ok": True, "en": en.strip(), "cat": resolved})

        @routes.get("/prompt_blocks/search")
        async def _pb_search(request: Any) -> Any:
            q = request.rel_url.query.get("q", "")
            raw_limit = request.rel_url.query.get("limit", "20")
            try:
                limit = max(1, min(100, int(raw_limit)))
            except ValueError:
                limit = 20
            items = core.search_zh(q, limit=limit)
            return web.json_response({"items": items})

        _ROUTES_REGISTERED = True
        return True
    except Exception as exc:
        logger.warning("Failed to register PromptBlocks routes: %s", exc)
        return False

# -*- coding: utf-8 -*-
"""ComfyUI-PromptBlocks 后端单元测试（纯标准库，无 torch / comfy 依赖）。"""

from __future__ import annotations

import json
import re
import sys
import tempfile
import unittest
from pathlib import Path

PKG_DIR = Path(__file__).resolve().parent.parent
if str(PKG_DIR) not in sys.path:
    sys.path.insert(0, str(PKG_DIR))

import core
import categorize
import nodes
import parse as pb_parse


class InterruptProcessingException(BaseException):
    """离线测试用 ComfyUI 中断异常替身。"""


class InterruptAsException(Exception):
    """同时验证继承 Exception 的 InterruptProcessingException 也不会被吞。"""


InterruptAsException.__name__ = "InterruptProcessingException"


class FakeClip:
    """模拟 ComfyUI CLIP（LLM 文本编码器）用于离线测试。"""

    def __init__(self, responses, error=None):
        self.responses = list(responses)
        self.error = error
        self.calls = []

    def tokenize(self, text, **kwargs):
        self.calls.append({"text": text, "kwargs": kwargs})
        if self.error is not None:
            raise self.error
        return {"prompt": text}

    def generate(self, tokens, do_sample=False, max_length=512, **kwargs):
        assert do_sample is False
        assert max_length > 0
        if not self.responses:
            return ""
        return self.responses.pop(0)

    def decode(self, ids):
        return ids


def _norm_blocks_for_roundtrip(blocks):
    out = []
    for b in blocks:
        en = b["en"]
        if b["kind"] == "sentence":
            en = re.sub(r"[.!?]$", "", en)
        out.append({"kind": b["kind"], "en": en, "w": b["w"]})
    return out


class TestParseVectors(unittest.TestCase):
    def test_shared_parse_vectors_and_roundtrip(self):
        vec_path = Path(__file__).resolve().parent / "parse_vectors.json"
        vectors = json.loads(vec_path.read_text(encoding="utf-8"))
        self.assertGreaterEqual(len(vectors), 36)
        for idx, vec in enumerate(vectors):
            got = pb_parse.parse(vec["input"])
            got_slim = [{"kind": b["kind"], "en": b["en"], "w": b["w"]} for b in got]
            self.assertEqual(
                got_slim,
                vec["expected"],
                f"向量 #{idx} ({vec['name']}) 不一致:\n输入: {vec['input']!r}",
            )
            # (a) 一阶往返
            s1 = pb_parse.serialize(got)
            p2 = pb_parse.parse(s1)
            self.assertEqual(
                _norm_blocks_for_roundtrip(p2),
                _norm_blocks_for_roundtrip(got),
                f"向量 #{idx} ({vec['name']}) 一阶往返不一致:\ns1={s1!r}",
            )
            # (b) 不动点
            s2 = pb_parse.serialize(p2)
            self.assertEqual(
                s2,
                s1,
                f"向量 #{idx} ({vec['name']}) 不动点失败:\ns1={s1!r}\ns2={s2!r}",
            )

    def test_shared_normalize_vectors(self):
        vec_path = Path(__file__).resolve().parent / "normalize_vectors.json"
        vectors = json.loads(vec_path.read_text(encoding="utf-8"))
        self.assertGreaterEqual(len(vectors), 15)
        for idx, vec in enumerate(vectors):
            got_text, got_notes = pb_parse.normalize(vec["input"])
            self.assertEqual(
                got_text,
                vec["expected_text"],
                f"normalize 向量 #{idx} ({vec['name']}) 文本不一致:\n输入: {vec['input']!r}",
            )
            self.assertEqual(
                got_notes,
                vec["expected_notes"],
                f"normalize 向量 #{idx} ({vec['name']}) notes 不一致:\n输入: {vec['input']!r}",
            )

    def test_clean_toggle_parse_and_serialize(self):
        # 关掉自动整理时：跳过 normalize（保留全角/LoRA/SD括号），新拆分规则照常生效，serialize 不补句号
        dirty = "1girl, solo, purple eyes, black and red curved goat horns, <lora:x:0.8>, ((soft light)), bedroom, shadow. the camera is at standing eye height in front of her."
        p_off = pb_parse.parse(dirty, clean=False)
        ens_off = [b["en"] for b in p_off]
        self.assertIn("<lora:x:0.8>", ens_off)
        self.assertIn("((soft light))", ens_off)
        self.assertIn("black and red curved goat horns", ens_off)
        self.assertEqual(p_off[-1]["kind"], "sentence")

        blocks = [
            {"kind": "tag", "en": "1girl", "w": 1},
            {"kind": "tag", "en": "solo", "w": 1},
            {"kind": "sentence", "en": "a girl standing quietly by the window", "w": 1.2},
            {"kind": "tag", "en": "bokeh", "w": 1},
        ]
        self.assertEqual(
            pb_parse.serialize(blocks, clean=True),
            "1girl, solo. (a girl standing quietly by the window:1.2). bokeh",
        )
        self.assertEqual(
            pb_parse.serialize(blocks, clean=False),
            "1girl, solo, (a girl standing quietly by the window:1.2), bokeh",
        )

        # detect_warnings 在自动整理关闭时也输出 unbalanced
        warns = pb_parse.detect_warnings("smile (happy, blue eyes, red dress")
        self.assertEqual(warns, [{"type": "unbalanced", "items": ["smile (happy"]}])
        self.assertEqual(pb_parse.detect_warnings("smile \\(happy, (blue eyes:1.2)"), [])

    def test_shared_parse_corpus_roundtrip_and_no_split_clause_lead(self):
        corpus_path = Path(__file__).resolve().parent / "parse_corpus.json"
        corpus = json.loads(corpus_path.read_text(encoding="utf-8"))
        self.assertEqual(len(corpus), 20)
        for idx, item in enumerate(corpus):
            inp = item["input"]
            p1 = pb_parse.parse(inp)
            s1 = pb_parse.serialize(p1)
            p2 = pb_parse.parse(s1)
            s2 = pb_parse.serialize(p2)
            self.assertEqual(
                _norm_blocks_for_roundtrip(p2),
                _norm_blocks_for_roundtrip(p1),
                f"语料 #{idx} 一阶往返不一致",
            )
            self.assertEqual(s2, s1, f"语料 #{idx} 不动点失败")

            # 以句子样片段开头的单段句末文本不被拆开
            cleaned, _ = pb_parse.normalize(inp)
            frags = pb_parse._split_fragments_in_paragraph(
                pb_parse.SPACES_RE.sub(" ", pb_parse.CRLF_RE.sub("\n", cleaned).replace("\n", " ")).strip()
            )
            if len(frags) == 1 and frags[0][1]:
                segs = pb_parse._split_top_level_commas(frags[0][0])
                if segs and pb_parse.clause_like(segs[0]):
                    self.assertEqual(
                        len(p1),
                        1,
                        f"语料 #{idx} 以句子样片段开头但被拆开: {p1}",
                    )
                    self.assertEqual(p1[0]["kind"], "sentence")


class TestTagDictAndLookup(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.tsv = Path(self.tmp.name) / "tags.tsv"
        self.tsv.write_text(
            "\n".join(
                [
                    "1girl\t1个女孩",
                    "long_hair\t长发",
                    "star (symbol)\t星型符号",
                    "red hair\t红发",
                    "red dress\t红色连衣裙",
                    "bright red\t亮红色",
                    "red\t红",
                    "red eyes\t红眼",
                ]
            )
            + "\n",
            encoding="utf-8",
        )
        self.td = core.TagDict(self.tsv)
        self.cache = core.TranslationCache(Path(self.tmp.name) / "user_cache.json")

    def tearDown(self):
        self.tmp.cleanup()

    def test_lookup_normalization_and_escaped_parens(self):
        res = core.lookup(
            ["1GIRL", "Long_Hair", "long  hair", r"star \(symbol\)", "unknown_xyz"],
            tag_dict=self.td,
            cache=self.cache,
        )
        self.assertEqual(res["1GIRL"], "1个女孩")
        self.assertEqual(res["Long_Hair"], "长发")
        self.assertEqual(res["long  hair"], "长发")
        self.assertEqual(res[r"star \(symbol\)"], "星型符号")
        self.assertNotIn("unknown_xyz", res)

    def test_lookup_priority_names_dict_en2zh(self):
        # 词库 > en2zh 缓存
        self.cache.update("en2zh", {"1girl": "缓存女孩", "custom_term": "缓存词条"})
        self.assertEqual(core.lookup_one_en("1girl", self.td, self.cache), "1个女孩")
        self.assertEqual(core.lookup_one_en("custom_term", self.td, self.cache), "缓存词条")

        # names > 词库 > en2zh 缓存
        res_name = core.rename_en("1girl", "单人少女", self.td, self.cache)
        self.assertEqual(res_name, "单人少女")
        self.assertEqual(core.lookup_one_en("1girl", self.td, self.cache), "单人少女")
        self.assertEqual(core.lookup(["1girl"], self.td, self.cache)["1girl"], "单人少女")

        # 持久化重新加载仍保留 names
        c_reload = core.TranslationCache(self.cache.path)
        self.assertEqual(core.lookup_one_en("1girl", self.td, c_reload), "单人少女")

        # 空内容恢复自动译名（回到词库）
        restored = core.rename_en("1girl", "", self.td, self.cache)
        self.assertEqual(restored, "1个女孩")
        self.assertEqual(core.lookup_one_en("1girl", self.td, self.cache), "1个女孩")

    def test_lookup_zh_exact_and_cache(self):
        self.cache.update("zh2en", {"体积雾": "volumetric mist"})
        # 命中缓存 & 词库完全相等，不命中前缀/包含
        res = core.lookup_zh(["体积雾", "红", "红色连衣裙", "红衣", "长"], self.td, self.cache)
        self.assertEqual(res["体积雾"], "volumetric mist")
        self.assertEqual(res["红"], "red")
        self.assertEqual(res["红色连衣裙"], "red dress")
        self.assertNotIn("红衣", res)
        self.assertNotIn("长", res)

    def test_search_zh_ranking_and_line_order(self):
        # 完全相等（红）> 开头（红发、红色连衣裙、红眼，按行序）> 包含（亮红色）
        items = core.search_zh("红", limit=10, tag_dict=self.td)
        ens = [x["en"] for x in items]
        self.assertEqual(ens, ["red", "red hair", "red dress", "red eyes", "bright red"])

        # limit 截断
        top2 = core.search_zh("红", limit=2, tag_dict=self.td)
        self.assertEqual([x["en"] for x in top2], ["red", "red hair"])

        # 空查询
        self.assertEqual(core.search_zh("   ", limit=5, tag_dict=self.td), [])

    def test_real_tags_tsv_smoke(self):
        td_real = core.TagDict(core.DEFAULT_TAGS_PATH)
        self.assertEqual(td_real.lookup_one("1girl"), "1个女孩")
        self.assertEqual(td_real.lookup_one("LONG_HAIR"), "长发")
        self.assertEqual(td_real.lookup_zh_exact("长发"), "long hair")
        self.assertIsNone(td_real.lookup_zh_exact("皮革领子"))
        hits = td_real.search_zh("长发", limit=5)
        self.assertTrue(len(hits) >= 1)
        self.assertEqual(hits[0]["zh"], "长发")


class TestTranslationCache(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.cache_path = Path(self.tmp.name) / "user_cache.json"

    def tearDown(self):
        self.tmp.cleanup()

    def test_atomic_save_and_reload(self):
        c1 = core.TranslationCache(self.cache_path)
        changed = c1.update("en2zh", {"Volumetric_Mist": "体积雾", "sky": "天空"})
        self.assertEqual(changed, 2)
        c1.set_name("Sky", "晴空")
        self.assertTrue(self.cache_path.is_file())

        # 不应残留 .tmp 文件
        leftovers = list(Path(self.tmp.name).glob("*.tmp"))
        self.assertEqual(leftovers, [])

        c2 = core.TranslationCache(self.cache_path)
        self.assertEqual(c2.get("en2zh", "volumetric mist"), "体积雾")
        self.assertEqual(c2.get("en2zh", "SKY"), "天空")
        self.assertEqual(c2.get("names", "sky"), "晴空")

        c2.update("zh2en", {"体积雾": "volumetric mist"})
        self.assertEqual(c2.get("zh2en", "体积雾"), "volumetric mist")

    def test_corrupted_cache_recovers(self):
        self.cache_path.write_text("{broken json", encoding="utf-8")
        c = core.TranslationCache(self.cache_path)
        self.assertIsNone(c.get("en2zh", "abc"))
        c.update("en2zh", {"abc": "测试"})
        self.assertEqual(c.get("en2zh", "abc"), "测试")


class TestPromptAndParsing(unittest.TestCase):
    def test_build_translate_prompt(self):
        sys_p, user_p = core.build_translate_prompt(["alpha\nbeta", "gamma"], "en2zh")
        self.assertIn("Simplified Chinese", sys_p)
        self.assertEqual(user_p, "1. alpha beta\n2. gamma")

        sys_p2, user_p2 = core.build_translate_prompt(["(白裙:1.3)"], "zh2en")
        self.assertIn("(词:1.2)", sys_p2)
        self.assertEqual(user_p2, "1. (白裙:1.3)")

    def test_strip_thinking(self):
        self.assertEqual(core.strip_thinking("<think>推理过程\n多行</think>\n1. 银发"), "1. 银发")
        self.assertEqual(core.strip_thinking("杂乱前缀</think>1. 结果"), "1. 结果")
        self.assertEqual(core.strip_thinking("<think>被截断了没有闭合"), "")

    def test_parse_numbered_response_and_missing(self):
        raw = "<think>hmm</think>\n1. 银发\n3、红眼\n**4.** '柔和灯光'\n99. 越界忽略"
        res, missing = core.parse_numbered_response(raw, 4)
        self.assertEqual(res, {1: "银发", 3: "红眼", 4: "柔和灯光"})
        self.assertEqual(missing, [2])

    def test_single_item_fallback_without_number(self):
        res, missing = core.parse_numbered_response("silver hair", 1)
        self.assertEqual(res, {1: "silver hair"})
        self.assertEqual(missing, [])


class TestNodesOffline(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.tsv = Path(self.tmp.name) / "tags.tsv"
        self.tsv.write_text("1girl\t1个女孩\nlong hair\t长发\n", encoding="utf-8")
        self.td = core.TagDict(self.tsv)
        self.cache = core.TranslationCache(Path(self.tmp.name) / "user_cache.json")
        self.cat_tsv = Path(self.tmp.name) / "categories.tsv"
        self.cat_tsv.write_text(
            "1girl\tperson\nlong hair\tperson\nvolumetric mist\tscene\n",
            encoding="utf-8",
        )
        self.cat_table = categorize.CategoryTable(self.cat_tsv)

    def tearDown(self):
        self.tmp.cleanup()

    def test_prompt_blocks_passthrough_and_override(self):
        node = nodes.PromptBlocks()
        # 无中文块时 lazy clip 绝不求值
        self.assertEqual(node.check_lazy_status("1girl", "", None, self.td, self.cache), [])

        raw_text = "1girl，  long_hair, <lora:test:0.8>, ba_style_krea2\n\nKeep exact spacing!"
        expected_norm = "1girl,  long_hair, ba_style_krea2\n\nKeep exact spacing!"
        # 1) state 空 -> 默认开，输出 normalize(draft)（下划线不动），ui.draft 留原文，ui.used 为清洗后文本
        r1 = node.run(text=raw_text, state="", tag_dict=self.td, cache=self.cache)
        self.assertEqual(r1["result"], (expected_norm,))
        self.assertEqual(r1["ui"], {"draft": [raw_text], "used": [expected_norm]})

        valid_state = json.dumps({"v": 1, "dirty": True, "out": "modified prompt"})

        # 没有开关：INPUT_TYPES 里不能再有 enabled
        self.assertNotIn("enabled", nodes.PromptBlocks.INPUT_TYPES()["required"])
        self.assertNotIn("enabled", nodes.PromptBlocksAnnotate.INPUT_TYPES()["required"])

        # 2) state 解析失败（乱码）-> 默认开，输出 normalize(draft)
        r3 = node.run(text=raw_text, state="{not json", tag_dict=self.td, cache=self.cache)
        self.assertEqual(r3["result"], (expected_norm,))

        # 3) state 只有 {"opts":{"clean":false}}（无 out）-> 没改过且关掉整理，原样输出 draft
        r_off = node.run(
            text=raw_text,
            state='{"opts":{"clean":false}}',
            tag_dict=self.td,
            cache=self.cache,
        )
        self.assertEqual(r_off["result"], (raw_text,))
        self.assertEqual(r_off["ui"], {"draft": [raw_text], "used": [raw_text]})

        # 4) state 中 clean 是字符串 "false" 或数字 0 -> 防呆当开，仍走 normalize
        r_str_false = node.run(
            text=raw_text,
            state='{"opts":{"clean":"false"}}',
            tag_dict=self.td,
            cache=self.cache,
        )
        self.assertEqual(r_str_false["result"], (expected_norm,))
        r_zero = node.run(
            text=raw_text,
            state='{"opts":{"clean":0}}',
            tag_dict=self.td,
            cache=self.cache,
        )
        self.assertEqual(r_zero["result"], (expected_norm,))

        # 5) state 合法无中文块 -> 输出 out（下划线原样不动）
        r4 = node.run(text=raw_text, state=valid_state, tag_dict=self.td, cache=self.cache)
        self.assertEqual(r4["result"], ("modified prompt",))
        self.assertEqual(r4["ui"], {"draft": [raw_text], "used": ["modified prompt"]})
        self.assertEqual(node.check_lazy_status(raw_text, valid_state, None, self.td, self.cache), [])

        mod_state_us = json.dumps(
            {"v": 1, "dirty": True, "out": "1girl, long_hair, ^_^, ba_style_krea2"}
        )
        r_us = node.run(text=raw_text, state=mod_state_us, tag_dict=self.td, cache=self.cache)
        self.assertEqual(r_us["result"], ("1girl, long_hair, ^_^, ba_style_krea2",))
        self.assertEqual(r_us["ui"]["used"], ["1girl, long_hair, ^_^, ba_style_krea2"])

    def test_prompt_blocks_normalize_error_safety(self):
        """清洗异常时降级保底不影响出图；中断异常照常抛出。"""
        from unittest import mock

        node = nodes.PromptBlocks()
        raw_text = "1girl，long_hair"

        # 1) 未改过分支：普通异常降级原样输出 draft
        with mock.patch.object(pb_parse, "normalize", side_effect=RuntimeError("boom")):
            res = node.run(text=raw_text, state="", tag_dict=self.td, cache=self.cache)
        self.assertEqual(res["result"], (raw_text,))
        self.assertEqual(res["ui"], {"draft": [raw_text], "used": [raw_text]})

        # 2) 未改过分支：中断异常（BaseException 与 Exception 两种）均照常抛出
        with mock.patch.object(pb_parse, "normalize", side_effect=InterruptProcessingException("stop")):
            with self.assertRaises(InterruptProcessingException):
                node.run(text=raw_text, state="", tag_dict=self.td, cache=self.cache)
        with mock.patch.object(pb_parse, "normalize", side_effect=InterruptAsException("stop2")):
            with self.assertRaises(InterruptAsException):
                node.run(text=raw_text, state="", tag_dict=self.td, cache=self.cache)

    def test_prompt_blocks_zh2en_longest_first_weight_and_period(self):
        node = nodes.PromptBlocks()
        blocks = [
            {"id": "1", "kind": "tag", "en": "1girl", "zh": "1个女孩", "w": 1, "off": False},
            {"id": "2", "kind": "tag", "en": "围巾", "zh": "", "w": 1, "off": False},
            {"id": "3", "kind": "tag", "en": "红色围巾", "zh": "", "w": 1.3, "off": False},
            {"id": "4", "kind": "tag", "en": "长发", "zh": "", "w": 1, "off": False},
            {"id": "5", "kind": "tag", "en": "已停用中文", "zh": "", "w": 1, "off": True},
            {"id": "6", "kind": "sentence", "en": "她站在雨中微笑。", "zh": "", "w": 1, "off": False},
        ]
        state_str = json.dumps(
            {
                "v": 1,
                "dirty": True,
                "blocks": blocks,
                "out": "1girl, 围巾, (红色围巾:1.3), 长发, 她站在雨中微笑。",
            },
            ensure_ascii=False,
        )

        # 未接 clip（默认 _MISSING）不请求 clip；接了 clip 未求值（None）才请求 ["clip"]
        self.assertEqual(node.check_lazy_status("1girl", state_str, tag_dict=self.td, cache=self.cache), [])
        self.assertEqual(
            node.check_lazy_status("1girl", state_str, clip=None, tag_dict=self.td, cache=self.cache),
            ["clip"],
        )

        # 故意让标签译文带句号，带权重的译文含 () 和 :，句子保留句号
        fake_clip = FakeClip(
            [
                "1. scarf.\n2. red scarf (wool:soft).\n3. She smiles in the rain.",
            ]
        )
        res = node.run(
            text="1girl",
            state=state_str,
            clip=fake_clip,
            tag_dict=self.td,
            cache=self.cache,
        )
        # 长发直接命中词库，未发给模型；已停用中文不翻译
        self.assertEqual(len(fake_clip.calls), 1)
        self.assertNotIn("长发", fake_clip.calls[0]["text"])
        self.assertNotIn("已停用中文", fake_clip.calls[0]["text"])

        expected_out = "1girl, scarf, (red scarf woolsoft:1.3), long hair, She smiles in the rain."
        self.assertEqual(res["result"], (expected_out,))
        self.assertEqual(res["ui"]["used"], [expected_out])

        trans_map = json.loads(res["ui"]["translated"][0])
        self.assertEqual(trans_map["围巾"], "scarf")
        self.assertEqual(trans_map["红色围巾"], "red scarf woolsoft")
        self.assertEqual(trans_map["长发"], "long hair")
        self.assertEqual(trans_map["她站在雨中微笑。"], "She smiles in the rain.")
        self.assertNotIn("已停用中文", trans_map)

        # 再次检查：全部命中缓存+词库，check_lazy_status 返回 []，不求值 clip
        self.assertEqual(
            node.check_lazy_status("1girl", state_str, clip=None, tag_dict=self.td, cache=self.cache),
            [],
        )

    def test_prompt_blocks_zh2en_failure_keeps_chinese_and_interrupt_raises(self):
        node = nodes.PromptBlocks()
        state_str = json.dumps(
            {
                "v": 1,
                "dirty": True,
                "blocks": [{"id": "1", "kind": "tag", "en": "赛博蝴蝶", "zh": "", "w": 1, "off": False}],
                "out": "赛博蝴蝶",
            },
            ensure_ascii=False,
        )

        # 普通异常 -> 保留中文照常出图
        bad_clip = FakeClip([], error=RuntimeError("boom"))
        res = node.run("1girl", state_str, clip=bad_clip, tag_dict=self.td, cache=self.cache)
        self.assertEqual(res["result"], ("赛博蝴蝶",))
        self.assertEqual(json.loads(res["ui"]["translated"][0]), {})

        # 中断异常 -> 照常抛出
        int_clip = FakeClip([], error=InterruptAsException("stop"))
        with self.assertRaises(InterruptAsException):
            node.run("1girl", state_str, clip=int_clip, tag_dict=self.td, cache=self.cache)

    def test_annotate_node_lazy_same_object_exceptions_and_priority(self):
        ann = nodes.PromptBlocksAnnotate()
        cond = [["tensor_stub", {"pooled": 1}]]

        # 1. 全命中（词库）-> check_lazy 返回 []
        self.assertEqual(
            ann.check_lazy_status(
                cond,
                "1girl, long hair",
                clip=None,
                tag_dict=self.td,
                cache=self.cache,
                cat_table=self.cat_table,
            ),
            [],
        )

        # 2. 有缺项：没接 clip 返回 [] 不报错；接了 clip(None) 返回 ["clip"]
        prompt = "1girl, volumetric mist, She holds a (red umbrella:1.2) in the quiet rain."
        self.assertEqual(
            ann.check_lazy_status(cond, prompt, tag_dict=self.td, cache=self.cache, cat_table=self.cat_table),
            [],
        )
        self.assertEqual(
            ann.check_lazy_status(cond, prompt, clip=None, tag_dict=self.td, cache=self.cache, cat_table=self.cat_table),
            ["clip"],
        )

        # 3. 优先级 names > 词库 > en2zh 缓存，句子用原 en（含句中权重括号）
        core.rename_en("1girl", "我的少女", self.td, self.cache)
        fake_clip = FakeClip(["1. 体积雾\n2. 她在细雨中撑着红伞。"])
        out = ann.annotate(cond, prompt, clip=fake_clip, tag_dict=self.td, cache=self.cache, cat_table=self.cat_table)

        # conditioning 必须是同一对象
        self.assertIs(out["result"][0], cond)
        annot_map = json.loads(out["ui"]["annot"][0])
        self.assertEqual(annot_map["1girl"], "我的少女")
        self.assertEqual(annot_map["volumetric mist"], "体积雾")
        self.assertEqual(
            annot_map["She holds a (red umbrella:1.2) in the quiet rain."],
            "她在细雨中撑着红伞。",
        )

        # 写缓存后再次检查全命中 -> check_lazy 返回 []
        self.assertEqual(
            ann.check_lazy_status(cond, prompt, clip=None, tag_dict=self.td, cache=self.cache, cat_table=self.cat_table),
            [],
        )

        # 4. 翻译抛普通异常仍返回原 conditioning，不中断出图
        bad_clip = FakeClip([], error=RuntimeError("network or model err"))
        out_err = ann.annotate(
            cond,
            "1girl, brand new phrase",
            clip=bad_clip,
            tag_dict=self.td,
            cache=self.cache,
            cat_table=self.cat_table,
        )
        self.assertIs(out_err["result"][0], cond)
        err_map = json.loads(out_err["ui"]["annot"][0])
        self.assertEqual(err_map["1girl"], "我的少女")
        self.assertNotIn("brand new phrase", err_map)

        # 5. 中断异常（BaseException 与 Exception 两种）都必须原样抛出
        int_clip1 = FakeClip([], error=InterruptProcessingException("user interrupt"))
        with self.assertRaises(InterruptProcessingException):
            ann.annotate(cond, "another missing phrase", clip=int_clip1, tag_dict=self.td, cache=self.cache)

        int_clip2 = FakeClip([], error=InterruptAsException("user interrupt 2"))
        with self.assertRaises(InterruptAsException):
            ann.annotate(cond, "another missing phrase", clip=int_clip2, tag_dict=self.td, cache=self.cache)

    def test_translate_node_retry_and_cache(self):
        # 第一次批量故意漏掉第 2 条，第二次单条重试补齐
        fake_clip = FakeClip(
            [
                "<think>thinking</think>\n1. 体积雾",
                "1. 虹彩丝绸",
            ]
        )
        t_node = nodes.PromptBlocksTranslate()
        items = json.dumps(["1girl", "volumetric mist", "iridescent silk"])
        out = t_node.translate(
            clip=fake_clip,
            items=items,
            direction="en2zh",
            tag_dict=self.td,
            cache=self.cache,
        )
        payload = json.loads(out["result"][0])
        self.assertEqual(payload["translations"]["1girl"], "1个女孩")
        self.assertEqual(payload["translations"]["volumetric mist"], "体积雾")
        self.assertEqual(payload["translations"]["iridescent silk"], "虹彩丝绸")
        self.assertEqual(payload["missing"], [])
        self.assertEqual(out["ui"]["result"][0], out["result"][0])
        # 1girl 命中词库不进模型，批量 1 次 + 单条重试 1 次 = 2 次调用
        self.assertEqual(len(fake_clip.calls), 2)

        # 再次调用应全命中缓存，0 次模型调用
        fake_clip2 = FakeClip([])
        out2 = t_node.translate(
            clip=fake_clip2,
            items=items,
            direction="en2zh",
            tag_dict=self.td,
            cache=self.cache,
        )
        payload2 = json.loads(out2["result"][0])
        self.assertEqual(payload2["translations"]["iridescent silk"], "虹彩丝绸")
        self.assertEqual(len(fake_clip2.calls), 0)

    def test_register_routes_safe_without_server(self):
        # 没有 ComfyUI server / aiohttp 时不报错
        ok = nodes.register_routes()
        self.assertIsInstance(ok, bool)

    def test_package_init_importable_without_comfy(self):
        import importlib.util

        spec = importlib.util.spec_from_file_location(
            "comfyui_prompt_blocks_pkg",
            PKG_DIR / "__init__.py",
            submodule_search_locations=[str(PKG_DIR)],
        )
        mod = importlib.util.module_from_spec(spec)
        sys.modules["comfyui_prompt_blocks_pkg"] = mod
        spec.loader.exec_module(mod)
        self.assertEqual(mod.WEB_DIRECTORY, "./web")
        self.assertIn("PromptBlocks", mod.NODE_CLASS_MAPPINGS)
        self.assertIn("PromptBlocksAnnotate", mod.NODE_CLASS_MAPPINGS)
        self.assertIn("PromptBlocksTranslate", mod.NODE_CLASS_MAPPINGS)
        self.assertEqual(mod.NODE_DISPLAY_NAME_MAPPINGS["PromptBlocks"], "提示词积木 Prompt Blocks")
        self.assertEqual(mod.NODE_DISPLAY_NAME_MAPPINGS["PromptBlocksAnnotate"], "提示词积木·补中文 Prompt Blocks Annotate")
        self.assertEqual(mod.NODE_DISPLAY_NAME_MAPPINGS["PromptBlocksTranslate"], "提示词积木·内部翻译 Prompt Blocks Translate")


class CacheReplaceDeniedTest(unittest.TestCase):
    def test_fallback_overwrite(self):
        import json
        import os
        import tempfile
        from pathlib import Path
        from unittest import mock

        import core

        with tempfile.TemporaryDirectory() as d:
            p = Path(d) / "user_cache.json"
            c = core.TranslationCache(p)
            c.update("en2zh", {"very long key to shrink later": "很长的译名"})
            c.set_name("a", "甲")
            with mock.patch.object(os, "replace", side_effect=PermissionError(13, "denied")):
                c.update("zh2en", {"围巾": "scarf"})
                c.set_name("a", "")
            data = json.loads(p.read_text(encoding="utf-8"))
            self.assertEqual(data["zh2en"], {"围巾": "scarf"})
            self.assertEqual(data["names"], {})
            self.assertEqual(os.listdir(d), ["user_cache.json"])
            self.assertEqual(core.TranslationCache(p).get("en2zh", "very long key to shrink later"), "很长的译名")


class CacheLocationMigrationTest(unittest.TestCase):
    def test_migrate_copy_and_no_overwrite_and_fallback(self):
        import json
        import sys
        import tempfile
        import types
        from pathlib import Path
        from unittest import mock

        import core

        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            pkg_dir = root / "plugin"
            user_dir = root / "user"
            pkg_dir.mkdir()
            user_dir.mkdir()

            legacy_file = pkg_dir / "user_cache.json"
            legacy_file.write_text(
                json.dumps({"v": 1, "en2zh": {"old_tag": "旧词"}, "zh2en": {}, "names": {}}, ensure_ascii=False),
                encoding="utf-8",
            )

            fake_fp = types.ModuleType("folder_paths")
            fake_fp.get_user_directory = lambda: str(user_dir)

            with mock.patch.dict(sys.modules, {"folder_paths": fake_fp}), mock.patch.object(core, "PKG_DIR", pkg_dir):
                # 首次用到时才解析并迁移
                cache = core.TranslationCache()
                self.assertIsNone(cache._resolved_path)
                target = cache.path
                expected_new = user_dir / "prompt_blocks" / "user_cache.json"
                self.assertEqual(target, expected_new)
                self.assertTrue(expected_new.is_file())
                self.assertTrue(legacy_file.is_file())
                self.assertEqual(cache.get("en2zh", "old_tag"), "旧词")

                # 新位置已有文件时不覆盖
                expected_new.write_text(
                    json.dumps({"v": 1, "en2zh": {"new_tag": "新词"}, "zh2en": {}, "names": {}}, ensure_ascii=False),
                    encoding="utf-8",
                )
                cache2 = core.TranslationCache()
                self.assertEqual(cache2.path, expected_new)
                self.assertEqual(cache2.get("en2zh", "new_tag"), "新词")
                self.assertIsNone(cache2.get("en2zh", "old_tag"))

            # folder_paths 不可用时退回插件目录
            with mock.patch.dict(sys.modules, {"folder_paths": None}), mock.patch.object(core, "PKG_DIR", pkg_dir):
                cache_fallback = core.TranslationCache()
                self.assertEqual(cache_fallback.path, legacy_file)
                self.assertEqual(cache_fallback.get("en2zh", "old_tag"), "旧词")


class TestCategoryBackend(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.tsv = self.root / "tags.tsv"
        self.tsv.write_text("1girl\t1个女孩\nwooden sword\t木剑\n", encoding="utf-8")
        self.td = core.TagDict(self.tsv)
        self.cache_path = self.root / "user_cache.json"
        self.cache = core.TranslationCache(self.cache_path)
        self.cat_tsv = self.root / "categories.tsv"
        self.cat_tsv.write_text("1girl\tperson\nred dress\toutfit\n", encoding="utf-8")
        self.table = categorize.CategoryTable(self.cat_tsv)

    def tearDown(self):
        self.tmp.cleanup()

    def test_cache_cat_buckets_validation_and_legacy_load(self):
        # 旧缓存文件没有 cat / cat_user 桶时也能正常加载
        self.cache_path.write_text(
            json.dumps({"v": 1, "en2zh": {"1girl": "1个女孩"}, "zh2en": {}, "names": {}}, ensure_ascii=False),
            encoding="utf-8",
        )
        c_legacy = core.TranslationCache(self.cache_path)
        self.assertEqual(c_legacy.get("en2zh", "1girl"), "1个女孩")
        self.assertIsNone(c_legacy.get("cat", "1girl"))
        self.assertIsNone(c_legacy.get("cat_user", "1girl"))

        # 写入合法与非法分类：非法值不写入，合法值按 normalize_key 归一化存储
        changed = c_legacy.update(
            "cat",
            {
                "(Red_Dress:1.2)": "outfit",
                "bad_tag": "not_a_category",
                "empty_val": "",
            },
        )
        self.assertEqual(changed, 1)
        self.assertEqual(c_legacy.get("cat", "red dress"), "outfit")
        self.assertIsNone(c_legacy.get("cat", "bad_tag"))

        # 磁盘上若混入非法值，重新加载时应丢弃
        raw_obj = json.loads(self.cache_path.read_text(encoding="utf-8"))
        raw_obj["cat"]["corrupt"] = "invalid_cat"
        raw_obj["cat_user"]["corrupt_u"] = "invalid_cat"
        raw_obj["cat_user"]["custom_tag"] = "prop"
        self.cache_path.write_text(json.dumps(raw_obj, ensure_ascii=False), encoding="utf-8")

        c_reload = core.TranslationCache(self.cache_path)
        self.assertIsNone(c_reload.get("cat", "corrupt"))
        self.assertIsNone(c_reload.get("cat_user", "corrupt_u"))
        self.assertEqual(c_reload.get("cat_user", "custom_tag"), "prop")

        # set_cat_user 设置与清空
        self.assertFalse(c_reload.set_cat_user("x", "invalid"))
        self.assertTrue(c_reload.set_cat_user("wooden_sword", "prop"))
        self.assertEqual(c_reload.get("cat_user", "wooden sword"), "prop")
        self.assertTrue(c_reload.set_cat_user("wooden sword", ""))
        self.assertIsNone(c_reload.get("cat_user", "wooden_sword"))

    def test_lookup_cat_priority_order(self):
        from unittest import mock

        # 5 级都有命中时验证：cat_user > is_r18 > table > cat 缓存 > rule_category > None
        tag = "test_tag"
        self.cat_tsv.write_text("test tag\toutfit\n", encoding="utf-8")
        table = categorize.CategoryTable(self.cat_tsv)
        self.cache.update("cat", {tag: "prop"})

        with mock.patch.object(categorize, "is_r18", return_value=True), mock.patch.object(
            categorize, "rule_category", return_value="scene"
        ):
            # cat_user 最高优先
            self.assertEqual(core.set_cat(tag, "style", table=table, cache=self.cache), "style")
            self.assertEqual(core.lookup_cat_one(tag, table=table, cache=self.cache), "style")

            # 清空 cat_user -> 落到 is_r18 ("r18")
            self.assertEqual(core.set_cat(tag, "", table=table, cache=self.cache), "r18")

        with mock.patch.object(categorize, "is_r18", return_value=False), mock.patch.object(
            categorize, "rule_category", return_value="scene"
        ):
            # is_r18 False -> 落到 table ("outfit")
            self.assertEqual(core.lookup_cat_one(tag, table=table, cache=self.cache), "outfit")

            # 表里没有 -> 落到 cat 缓存（先验证规则兜底，再写入 cat 缓存验证 cat > rule_category）
            self.assertEqual(core.lookup_cat_one("cache_only_tag", table=table, cache=self.cache), "scene")
            self.cache.update("cat", {"cache_only_tag": "camera"})
            self.assertEqual(core.lookup_cat_one("cache_only_tag", table=table, cache=self.cache), "camera")

            # 表和缓存都没有 -> 落到 rule_category ("scene")
            self.assertEqual(core.lookup_cat_one("rule_only_tag", table=table, cache=self.cache), "scene")

        # 都没命中 -> None，且 lookup_cat 批量不放入未命中项
        self.assertIsNone(core.lookup_cat_one("unknown_tag", table=table, cache=self.cache))
        batch = core.lookup_cat(["test_tag", "unknown_tag"], table=table, cache=self.cache)
        self.assertEqual(batch, {"test_tag": "outfit"})

    def test_annotate_classify_tags_only_and_ignore_invalid(self):
        # 只测模型补分类的流程：关掉真实的关键词规则和 R18 判定（否则 wooden sword 会被规则直接分成 prop）
        from unittest import mock
        p1 = mock.patch.object(core.categorize, "rule_category", return_value=None)
        p2 = mock.patch.object(core.categorize, "is_r18", return_value=False)
        p1.start()
        p2.start()
        self.addCleanup(p1.stop)
        self.addCleanup(p2.stop)
        ann = nodes.PromptBlocksAnnotate()
        cond = [["tensor_stub"]]
        prompt = "1girl, wooden sword, bad_tag, She walks in the rain."

        # 1girl 词库和分类表都命中；wooden sword 词库命中但分类未命中 -> check_lazy_status 返回 ["clip"]
        self.assertEqual(
            ann.check_lazy_status(
                cond,
                "1girl, wooden sword",
                clip=None,
                tag_dict=self.td,
                cache=self.cache,
                cat_table=self.table,
            ),
            ["clip"],
        )

        # 第一次调用模型做 en2zh（bad_tag 和句子），第二次做分类（wooden sword 和 bad_tag；句子不送去分类）
        fake_clip = FakeClip(
            [
                "1. 坏标签\n2. 她在雨中行走。",
                "1. prop\n2. not_a_valid_category",
            ]
        )
        out = ann.annotate(
            cond,
            prompt,
            clip=fake_clip,
            tag_dict=self.td,
            cache=self.cache,
            cat_table=self.table,
        )
        self.assertIs(out["result"][0], cond)
        self.assertEqual(len(fake_clip.calls), 2)
        classify_prompt = fake_clip.calls[1]["text"]
        self.assertIn("wooden sword", classify_prompt)
        self.assertIn("bad_tag", classify_prompt)
        self.assertNotIn("She walks in the rain.", classify_prompt)

        cats_map = json.loads(out["ui"]["cats"][0])
        self.assertEqual(cats_map["1girl"], "person")
        self.assertEqual(cats_map["wooden sword"], "prop")
        self.assertNotIn("bad_tag", cats_map)
        self.assertNotIn("She walks in the rain.", cats_map)

        # 合法分类已写入 cat 缓存，不合法的未写入
        self.assertEqual(self.cache.get("cat", "wooden sword"), "prop")
        self.assertIsNone(self.cache.get("cat", "bad_tag"))


class TestDraftFingerprintAndAutoReload(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.tsv = Path(self.tmp.name) / "tags.tsv"
        self.tsv.write_text("1girl\t1个女孩\n", encoding="utf-8")
        self.td = core.TagDict(self.tsv)
        self.cache = core.TranslationCache(Path(self.tmp.name) / "user_cache.json")
        self.node = nodes.PromptBlocks()

    def tearDown(self):
        self.tmp.cleanup()

    def test_draft_fingerprint_vectors(self):
        vectors = [
            ("", "0:811c9dc5"),
            ("1girl, solo", "11:7b8a7d8d"),
            ("中文，测试", "15:438d2a4c"),
            ("smile 😀", "10:a78429a0"),
            ("masterpiece,\nbest quality", "25:50eb9046"),
        ]
        for text, expected in vectors:
            with self.subTest(text=text):
                self.assertEqual(pb_parse.draft_fingerprint(text), expected)

    def test_auto_reload_when_upstream_changed(self):
        old_draft = "1girl, solo"
        old_fp = pb_parse.draft_fingerprint(old_draft)
        new_draft = "1girl，  long_hair, <lora:x:0.8>"
        new_norm, _ = pb_parse.normalize(new_draft)

        # 1) 改过 + src 与 text 相同 -> 输出 out，无 reloaded
        state_same = json.dumps({"v": 1, "dirty": True, "out": "edited prompt", "src": old_fp})
        r_same = self.node.run(text=old_draft, state=state_same, tag_dict=self.td, cache=self.cache)
        self.assertEqual(r_same["result"], ("edited prompt",))
        self.assertNotIn("reloaded", r_same["ui"])

        # 2) src 不同 + 未锁定（整理默认开） -> 输出整理后的新 text，ui 带 reloaded: [True]
        r_diff = self.node.run(text=new_draft, state=state_same, tag_dict=self.td, cache=self.cache)
        self.assertEqual(r_diff["result"], (new_norm,))
        self.assertEqual(r_diff["ui"], {"draft": [new_draft], "used": [new_norm], "reloaded": [True]})

        # 2b) src 不同 + 未锁定 + clean:false -> 输出原始新 text，ui 带 reloaded: [True]
        state_clean_off = json.dumps(
            {"v": 1, "dirty": True, "out": "edited prompt", "src": old_fp, "opts": {"clean": False}}
        )
        r_diff_raw = self.node.run(
            text=new_draft, state=state_clean_off, tag_dict=self.td, cache=self.cache
        )
        self.assertEqual(r_diff_raw["result"], (new_draft,))
        self.assertEqual(
            r_diff_raw["ui"], {"draft": [new_draft], "used": [new_draft], "reloaded": [True]}
        )

        # 3) src 不同但 opts.lock 为 true -> 输出 out，无 reloaded
        state_locked = json.dumps(
            {"v": 1, "dirty": True, "out": "edited prompt", "src": old_fp, "opts": {"lock": True}}
        )
        r_locked = self.node.run(
            text=new_draft, state=state_locked, tag_dict=self.td, cache=self.cache
        )
        self.assertEqual(r_locked["result"], ("edited prompt",))
        self.assertNotIn("reloaded", r_locked["ui"])

        # 4) state 没有 src（旧存档） -> 输出 out，无 reloaded
        state_legacy = json.dumps({"v": 1, "dirty": True, "out": "edited prompt"})
        r_legacy = self.node.run(
            text=new_draft, state=state_legacy, tag_dict=self.td, cache=self.cache
        )
        self.assertEqual(r_legacy["result"], ("edited prompt",))
        self.assertNotIn("reloaded", r_legacy["ui"])

    def test_check_lazy_status_skips_clip_when_upstream_changed(self):
        old_fp = pb_parse.draft_fingerprint("1girl, solo")
        zh_blocks = [{"kind": "tag", "en": "未命中中文词", "w": 1}]

        # src 与 text 一致 -> 需要 clip
        state_same = json.dumps(
            {"v": 1, "dirty": True, "out": "未命中中文词", "src": old_fp, "blocks": zh_blocks}
        )
        self.assertEqual(
            self.node.check_lazy_status("1girl, solo", state_same, None, self.td, self.cache),
            ["clip"],
        )

        # 上游换了 -> 不需要 clip
        self.assertEqual(
            self.node.check_lazy_status("2girls", state_same, None, self.td, self.cache),
            [],
        )

        # 锁定了即使上游换了仍需要 clip
        state_locked = json.dumps(
            {
                "v": 1,
                "dirty": True,
                "out": "未命中中文词",
                "src": old_fp,
                "blocks": zh_blocks,
                "opts": {"lock": True},
            }
        )
        self.assertEqual(
            self.node.check_lazy_status("2girls", state_locked, None, self.td, self.cache),
            ["clip"],
        )


if __name__ == "__main__":
    unittest.main()

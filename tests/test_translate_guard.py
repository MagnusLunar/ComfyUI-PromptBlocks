# -*- coding: utf-8 -*-
"""PromptBlocks 编码器不支持翻译（AttributeError / NotImplementedError）防呆测试。"""

from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

PKG_DIR = Path(__file__).resolve().parent.parent
if str(PKG_DIR) not in sys.path:
    sys.path.insert(0, str(PKG_DIR))

import core
import nodes


class InterruptProcessingException(BaseException):
    """离线测试用 ComfyUI 中断异常替身。"""


class GuardFakeClip:
    """可记录 tokenize / generate 调用次数的假 CLIP。"""

    def __init__(self, generate_error_factory):
        self.generate_error_factory = generate_error_factory
        self.tokenize_calls = 0
        self.generate_calls = 0

    def tokenize(self, text, **kwargs):
        self.tokenize_calls += 1
        return {"prompt": text}

    def generate(self, tokens, do_sample=False, max_length=512, **kwargs):
        self.generate_calls += 1
        raise self.generate_error_factory()

    def decode(self, generated_ids):
        return ""


class TestTranslateGuard(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        tmp_path = Path(self._tmp.name)
        tsv_path = tmp_path / "empty_tags.tsv"
        tsv_path.write_text("", encoding="utf-8")
        self.td = core.TagDict(tsv_path)
        self.tc = core.TranslationCache(tmp_path / "cache.json")

    def tearDown(self):
        self._tmp.cleanup()

    def test_attribute_error_stops_immediately(self):
        clip = GuardFakeClip(lambda: AttributeError("'CLIPTextModel' object has no attribute 'generate'"))
        items = [f"unknown_tag_{i}" for i in range(nodes.TRANSLATE_BATCH_SIZE + 3)]
        translated, missing, unsupported = nodes._translate_batch_with_retry(clip, items, "en2zh")
        self.assertTrue(unsupported)
        self.assertEqual(translated, {})
        self.assertEqual(missing, items)
        self.assertEqual(clip.generate_calls, 1)

    def test_not_implemented_error_stops_immediately(self):
        clip = GuardFakeClip(lambda: NotImplementedError("generate not supported"))
        items = ["tag_one", "tag_two"]
        translated, missing, unsupported = nodes._translate_batch_with_retry(clip, items, "zh2en")
        self.assertTrue(unsupported)
        self.assertEqual(translated, {})
        self.assertEqual(missing, items)
        self.assertEqual(clip.generate_calls, 1)

    def test_runtime_error_still_retries_per_item(self):
        clip = GuardFakeClip(lambda: RuntimeError("temporary model glitch"))
        items = ["tag_one", "tag_two", "tag_three"]
        translated, missing, unsupported = nodes._translate_batch_with_retry(clip, items, "en2zh")
        self.assertFalse(unsupported)
        self.assertEqual(translated, {})
        self.assertEqual(missing, items)
        # 1 次批量 + 3 次逐条重试
        self.assertEqual(clip.generate_calls, 1 + len(items))

    def test_interrupt_exception_still_raises(self):
        clip = GuardFakeClip(lambda: InterruptProcessingException("user cancelled"))
        with self.assertRaises(InterruptProcessingException):
            nodes._translate_batch_with_retry(clip, ["tag_one"], "en2zh")

    def test_prompt_blocks_run_emits_pb_error_without_raising(self):
        clip = GuardFakeClip(lambda: AttributeError("no generate"))
        node = nodes.PromptBlocks()
        state = json.dumps(
            {
                "v": 1,
                "opts": {"clean": True},
                "out": "这是一句完全没见过的中文测试描述",
                "draft": "这是一句完全没见过的中文测试描述",
                "blocks": [
                    {
                        "id": "b1",
                        "en": "这是一句完全没见过的中文测试描述",
                        "zh": "这是一句完全没见过的中文测试描述",
                        "kind": "sentence",
                    }
                ],
            },
            ensure_ascii=False,
        )
        out = node.run(
            text="这是一句完全没见过的中文测试描述",
            state=state,
            clip=clip,
            tag_dict=self.td,
            cache=self.tc,
        )
        self.assertEqual(clip.generate_calls, 1)
        self.assertEqual(out["ui"].get("pb_error"), ["unsupported_clip"])
        self.assertIsInstance(out["result"][0], str)

    def test_prompt_blocks_annotate_emits_pb_error_without_raising(self):
        clip = GuardFakeClip(lambda: AttributeError("no generate"))
        node = nodes.PromptBlocksAnnotate()
        cond = [["dummy_cond", {}]]
        out = node.annotate(
            conditioning=cond,
            text="unseen_custom_tag_alpha, unseen_custom_tag_beta",
            clip=clip,
            tag_dict=self.td,
            cache=self.tc,
        )
        self.assertEqual(clip.generate_calls, 1)
        self.assertEqual(out["ui"].get("pb_error"), ["unsupported_clip"])
        self.assertIs(out["result"][0], cond)

    def test_prompt_blocks_translate_emits_pb_error_without_raising(self):
        clip = GuardFakeClip(lambda: AttributeError("no generate"))
        node = nodes.PromptBlocksTranslate()
        out = node.translate(
            clip=clip,
            items=json.dumps(["unseen_tag_1", "unseen_tag_2"]),
            direction="en2zh",
            tag_dict=self.td,
            cache=self.tc,
        )
        self.assertEqual(clip.generate_calls, 1)
        self.assertEqual(out["ui"].get("pb_error"), ["unsupported_clip"])
        payload = json.loads(out["result"][0])
        self.assertEqual(payload["missing"], ["unseen_tag_1", "unseen_tag_2"])

    def test_prompt_blocks_translate_runtime_error_has_no_pb_error(self):
        clip = GuardFakeClip(lambda: RuntimeError("transient error"))
        node = nodes.PromptBlocksTranslate()
        out = node.translate(
            clip=clip,
            items=json.dumps(["unseen_tag_1", "unseen_tag_2"]),
            direction="en2zh",
            tag_dict=self.td,
            cache=self.tc,
        )
        self.assertEqual(clip.generate_calls, 3)
        self.assertNotIn("pb_error", out["ui"])


if __name__ == "__main__":
    unittest.main()

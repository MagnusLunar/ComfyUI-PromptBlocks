# -*- coding: utf-8 -*-
"""ComfyUI-PromptBlocks 分类规则与分类表单元测试。"""

from __future__ import annotations

import sys
import tempfile
import unittest
from pathlib import Path

PKG_DIR = Path(__file__).resolve().parent.parent
if str(PKG_DIR) not in sys.path:
    sys.path.insert(0, str(PKG_DIR))

import categorize


class TestCategorize(unittest.TestCase):
    def test_normalize_key(self) -> None:
        self.assertEqual(categorize.normalize_key("(Red_Hair:1.2)"), "red hair")
        self.assertEqual(categorize.normalize_key("  Blue_Eyes  "), "blue eyes")

    def test_is_r18(self) -> None:
        for tag in ("pussy", "sex", "cum on body"):
            self.assertTrue(categorize.is_r18(tag), f"expected r18: {tag}")
        for tag in (
            "sexy", "1girl", "lingerie", "all fours", "garter belt",
            "pantyhose", "see-through",
        ):
            self.assertFalse(categorize.is_r18(tag), f"expected not r18: {tag}")

    def test_rule_category(self) -> None:
        cases = (
            ("holding sword", "action"),
            ("hair ornament", "outfit"),
            ("cat ears", "person"),
            ("red hair", "person"),
            ("white shirt", "outfit"),
            ("smile", "expression"),
            ("from above", "camera"),
            ("sitting", "action"),
            ("katana", "prop"),
            ("night sky", "scene"),
            ("watermark", "style"),
            ("qwertyxyz", None),
        )
        for en, expected in cases:
            self.assertEqual(categorize.rule_category(en), expected, en)

    def test_category_table_temp_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tsv = Path(tmp) / "cats.tsv"
            tsv.write_text(
                "# 注释行\n"
                "\n"
                "1girl\tperson\n"
                "bad_cat\tunknown_group\n"
                "broken_line\n"
                "smile\texpression\n",
                encoding="utf-8",
            )
            tbl = categorize.CategoryTable(tsv)
            self.assertEqual(tbl.get("1girl"), "person")
            self.assertEqual(tbl.get("smile"), "expression")
            self.assertIsNone(tbl.get("bad_cat"))
            self.assertIsNone(tbl.get("broken_line"))

    def test_default_table_readable(self) -> None:
        tbl = categorize.get_default_table()
        self.assertEqual(tbl.get("1girl"), "person")


if __name__ == "__main__":
    unittest.main()

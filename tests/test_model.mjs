import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  analyzeCleanup,
  canWeight,
  CATEGORIES,
  CATEGORY_KEY_SET,
  clauseLike,
  detectWarnings,
  draftFingerprint,
  duplicates,
  formatWeight,
  normalize,
  normalizeCatKey,
  parse,
  parseWeightedSpans,
  serialize,
  weightRange,
} from "../web/model.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function normBlocksForRoundtrip(blocks) {
  return blocks.map((b) => ({
    kind: b.kind,
    en: b.kind === "sentence" ? b.en.replace(/[.!?]$/, "") : b.en,
    w: b.w,
  }));
}

function stripWsAndCommas(s) {
  return s.replace(/[\s,，]+/g, "");
}

test("共用测试向量 parse_vectors.json（与 Python parse.py 严格一致 + 往返不变式）", () => {
  const vecPath = path.join(__dirname, "parse_vectors.json");
  const vectors = JSON.parse(fs.readFileSync(vecPath, "utf-8"));
  assert.ok(vectors.length >= 36, `向量数量不足 36: ${vectors.length}`);

  for (let i = 0; i < vectors.length; i++) {
    const vec = vectors[i];
    const parsed = parse(vec.input);
    const got = parsed.map((b) => ({
      kind: b.kind,
      en: b.en,
      w: b.w,
    }));
    assert.deepEqual(
      got,
      vec.expected,
      `向量 #${i} (${vec.name}) 不一致:\n输入: ${vec.input}`
    );

    // (a) 一阶往返
    const s1 = serialize(parsed);
    const p2 = parse(s1);
    assert.deepEqual(
      normBlocksForRoundtrip(p2),
      normBlocksForRoundtrip(parsed),
      `向量 #${i} (${vec.name}) 一阶往返不一致:\ns1=${s1}`
    );
    // (b) 不动点
    const s2 = serialize(p2);
    assert.equal(s2, s1, `向量 #${i} (${vec.name}) 不动点失败:\ns1=${s1}\ns2=${s2}`);
  }
});

test("共用清洗向量 normalize_vectors.json（与 Python parse.py 严格一致）", () => {
  const vecPath = path.join(__dirname, "normalize_vectors.json");
  const vectors = JSON.parse(fs.readFileSync(vecPath, "utf-8"));
  assert.ok(vectors.length >= 15, `normalize 向量数量不足 15: ${vectors.length}`);

  for (let i = 0; i < vectors.length; i++) {
    const vec = vectors[i];
    const { text, notes } = normalize(vec.input);
    assert.equal(
      text,
      vec.expected_text,
      `normalize 向量 #${i} (${vec.name}) 文本不一致:\n输入: ${vec.input}`
    );
    assert.deepEqual(
      notes,
      vec.expected_notes,
      `normalize 向量 #${i} (${vec.name}) notes 不一致:\n输入: ${vec.input}`
    );
  }
});

test("共用语料 parse_corpus.json（20 条往返 (a)(b) + 句子开头句末段不拆）", () => {
  const corpusPath = path.join(__dirname, "parse_corpus.json");
  const corpus = JSON.parse(fs.readFileSync(corpusPath, "utf-8"));
  assert.equal(corpus.length, 20);

  for (let i = 0; i < corpus.length; i++) {
    const inp = corpus[i].input;
    const p1 = parse(inp);
    const s1 = serialize(p1);
    const p2 = parse(s1);
    const s2 = serialize(p2);

    assert.deepEqual(
      normBlocksForRoundtrip(p2),
      normBlocksForRoundtrip(p1),
      `语料 #${i} 一阶往返不一致`
    );
    assert.equal(s2, s1, `语料 #${i} 不动点失败`);

    // 以句子样片段开头的单段句末文本不被拆开
    const cleaned = normalize(inp).text.replace(/\r\n?/g, "\n").replace(/\n/g, " ").trim();
    if (/[.!?]$/.test(cleaned) && !/[.!?]\s+\S/.test(cleaned)) {
      const firstSeg = cleaned.split(",")[0].trim();
      if (firstSeg && clauseLike(firstSeg)) {
        assert.equal(p1.length, 1, `语料 #${i} 以句子样片段开头但被拆开`);
        assert.equal(p1[0].kind, "sentence");
      }
    }
  }
});

test("analyzeCleanup：统计标点、LoRA、BREAK、SD权重、防呆比例提示及多拆出的标签数", () => {
  const bug =
    "1girl，solo，purple eyes，black and red curved goat horns, thick eyelashes, porcelain skin, slim, tall, wearing a long wool coat, kneeling, (silver pendant: 1.5), (thin stream of clear water pouring into her cupped hands:1.4), bedroom, shadow, <lora:demo:0.8>, BREAK, ((soft light)), [a|b], (horizontal 16:9). the camera is at standing eye height a few steps in front of her.";
  const info = analyzeCleanup(bug);
  assert.ok(info.extraTags >= 8, `应拆出多个标签，实际 ${info.extraTags}`);
  const types = info.notes.map((n) => n.type);
  assert.ok(types.includes("punct"));
  assert.ok(types.includes("lora"));
  assert.ok(types.includes("break"));
  assert.ok(types.includes("sd_weight"));
  assert.ok(types.includes("sd_unsupported"));
  assert.ok(types.includes("fake_weight"));
});

test("自动整理开关：serialize 开关对比、parse 关掉跳过 normalize 但新拆分照常、防呆提示保留", () => {
  const blocks = [
    { id: "1", kind: "tag", en: "1girl", zh: "", w: 1, off: false },
    { id: "2", kind: "tag", en: "solo", zh: "", w: 1, off: false },
    { id: "3", kind: "sentence", en: "She stands quietly by the window", zh: "", w: 1.2, off: false },
    { id: "4", kind: "sentence", en: "Warm sunlight fills the room.", zh: "", w: 1, off: false },
    { id: "5", kind: "tag", en: "bokeh", zh: "", w: 1, off: false },
  ];
  assert.equal(
    serialize(blocks, { clean: true }),
    "1girl, solo. (She stands quietly by the window:1.2). Warm sunlight fills the room. bokeh"
  );
  assert.equal(
    serialize(blocks, { clean: false }),
    "1girl, solo, (She stands quietly by the window:1.2), Warm sunlight fills the room. bokeh"
  );

  // clean: false 跳过 normalize（不删 LoRA、不换 SD 括号），但新拆分规则仍把 6 词标签与句子分开，且保留 fake_weight 提示
  const raw =
    "1girl, solo, purple eyes, black and red curved goat horns, <lora:x:0.8>, ((soft light)), (horizontal 16:9), bedroom, shadow. the camera is at standing eye height in front of her.";
  const infoOff = analyzeCleanup(raw, { clean: false });
  assert.equal(infoOff.text, raw);
  assert.equal(infoOff.extraTags, 0);
  const ens = infoOff.blocks.map((b) => b.en);
  assert.ok(ens.includes("<lora:x:0.8>"));
  assert.ok(ens.includes("((soft light))"));
  assert.ok(ens.includes("black and red curved goat horns"));
  assert.equal(infoOff.blocks[infoOff.blocks.length - 1].kind, "sentence");
  assert.ok(infoOff.notes.some((n) => n.type === "fake_weight"));
  assert.ok(detectWarnings(raw).some((n) => n.type === "fake_weight"));

  // 自动整理关闭时 detectWarnings / analyzeCleanup 也输出 unbalanced，且仍按逗号拆出标签
  const unbal = "smile (happy, blue eyes, long hair, red dress";
  const unbalInfo = analyzeCleanup(unbal, { clean: false });
  assert.deepEqual(unbalInfo.notes, [{ type: "unbalanced", items: ["smile (happy"] }]);
  assert.deepEqual(
    unbalInfo.blocks.map((b) => b.en),
    ["smile (happy", "blue eyes", "long hair", "red dress"]
  );
  assert.deepEqual(detectWarnings("smile \\(happy, (blue eyes:1.2)"), []);
});

test("parse 规则：标签、句子、>=6 词合并、无 >=6 词段数区分、无句末标点分段", () => {
  // 1. 有句末标点 + 第一个 >=6 词开始合并为一个句子块
  const b1 = parse(
    "1girl, solo, blue eyes, a young woman wearing a flowing white dress, standing quietly by the window."
  );
  assert.equal(b1.length, 4);
  assert.deepEqual(
    b1.map((x) => x.kind),
    ["tag", "tag", "tag", "sentence"]
  );
  assert.equal(
    b1[3].en,
    "a young woman wearing a flowing white dress, standing quietly by the window."
  );

  // 2a. 有句末标点、无句子样片段、段数 >=2：全部当标签并去掉结尾句号
  const b2a = parse("1girl, solo, depth of field. Under glowing neon signs, she smiles softly.");
  assert.equal(b2a.length, 4);
  assert.deepEqual(
    b2a.map((x) => x.kind),
    ["tag", "tag", "tag", "sentence"]
  );
  assert.equal(b2a[2].en, "depth of field");
  assert.equal(
    serialize(b2a),
    "1girl, solo, depth of field. Under glowing neon signs, she smiles softly."
  );

  // 2b. 有句末标点、无 >=6 词、段数 <3：前面标签，最后一段成句
  const b2b = parse("1girl, she smiles softly.");
  assert.equal(b2b.length, 2);
  assert.deepEqual(
    b2b.map((x) => x.kind),
    ["tag", "sentence"]
  );
  assert.equal(b2b[1].en, "she smiles softly.");

  // 3. 只有一段且有句末标点：直接是句子
  const b3 = parse("She smiles.");
  assert.equal(b3.length, 1);
  assert.equal(b3[0].kind, "sentence");

  // 4. 无句末标点：按 >=6 词独立区分标签和句子
  const b4 = parse(
    "1girl, a girl standing quietly under warm afternoon sunlight, blue eyes"
  );
  assert.equal(b4.length, 3);
  assert.deepEqual(
    b4.map((x) => x.kind),
    ["tag", "sentence", "tag"]
  );
});

test("parse 规则补充：连续句首大写整体成句 & 段落开头引导词整体成句", () => {
  // 1. 同段落内前一片段有句末标点 + 本片段大写开头 -> 整体算一个句子（含内部逗号）
  const t1 =
    "Soft light falls on her white dress. In the background, blurred stone arches fade into a sunset sky.";
  const b1 = parse(t1);
  assert.equal(b1.length, 2);
  assert.deepEqual(
    b1.map((x) => x.kind),
    ["sentence", "sentence"]
  );
  assert.equal(
    b1[1].en,
    "In the background, blurred stone arches fade into a sunset sky."
  );
  assert.equal(stripWsAndCommas(serialize(b1)), stripWsAndCommas(t1));

  // 2. 段落开头 + 大写引导词（In / Under / She / The 等）-> 整体算一个句子
  const t2 = "In the background, blurred stone arches fade into a sunset sky.";
  const b2 = parse(t2);
  assert.equal(b2.length, 1);
  assert.equal(b2[0].kind, "sentence");
  assert.equal(b2[0].en, t2);
  assert.equal(stripWsAndCommas(serialize(b2)), stripWsAndCommas(t2));

  const t3 = "Under soft lamps, she smiles softly.";
  const b3 = parse(t3);
  assert.equal(b3.length, 1);
  assert.equal(b3[0].kind, "sentence");
  assert.equal(b3[0].en, t3);
  assert.equal(stripWsAndCommas(serialize(b3)), stripWsAndCommas(t3));

  // 3. 词边界保护：Anime / Theme 不应误命中 A / An / The（全当标签并去末尾句号）
  const t4 = "Anime style, Theme park, she smiles.";
  const b4 = parse(t4);
  assert.equal(b4.length, 3);
  assert.deepEqual(
    b4.map((x) => x.kind),
    ["tag", "tag", "tag"]
  );
  assert.equal(b4[2].en, "she smiles");

  // 4. 空行隔开的段落，前段句末标点不传递给新段落（若新段落首段不是引导词则走常规切分）
  const t5 = "The first sentence ends.\n\nMasterpiece, Best quality, she smiles.";
  const b5 = parse(t5);
  assert.equal(b5.length, 4);
  assert.deepEqual(
    b5.map((x) => x.kind),
    ["sentence", "tag", "tag", "tag"]
  );
  assert.equal(b5[3].en, "she smiles");
});

test("parse 规则：整段权重剥离 vs 句内权重保留", () => {
  const b = parse(
    "(silver hair:1.40), 1girl, She holds a (red umbrella:1.25) in the quiet rain."
  );
  assert.equal(b.length, 3);
  assert.equal(b[0].en, "silver hair");
  assert.equal(b[0].w, 1.4);
  assert.equal(b[2].kind, "sentence");
  assert.equal(b[2].w, 1);
  assert.equal(b[2].en, "She holds a (red umbrella:1.25) in the quiet rain.");
});

test("serialize 规则：跳过 off、句子补句号、标签接句子用句号、不产生 ., 或 ,,", () => {
  const blocks = [
    { id: "1", kind: "tag", en: "1girl", zh: "", w: 1, off: false },
    { id: "2", kind: "tag", en: "silver hair", zh: "", w: 1.4, off: false },
    { id: "3", kind: "tag", en: "disabled tag", zh: "", w: 1.5, off: true },
    { id: "4", kind: "sentence", en: "She smiles softly", zh: "", w: 1, off: false },
    { id: "5", kind: "sentence", en: "Warm sunlight fills the room", zh: "", w: 1.2, off: false },
    { id: "6", kind: "tag", en: "bokeh,", zh: "", w: 1, off: false },
  ];
  const out = serialize(blocks);
  assert.equal(
    out,
    "1girl, (silver hair:1.4). She smiles softly. (Warm sunlight fills the room:1.2). bokeh"
  );
  assert.ok(!out.includes(".,"));
  assert.ok(!out.includes(",,"));
  assert.equal(formatWeight(1.4), "1.4");
  assert.equal(formatWeight(1.25), "1.25");
  assert.equal(formatWeight(2.0), "2");
});

test("往返不变量：12 段复杂输入 (a) 一阶一致且 (b) serialize(parse(s1)) == s1", () => {
  const cases = [
    // 1. 标签 + 句子混合
    "1girl, solo, blue eyes, She stands quietly by the window in warm sunlight.",
    // 2. 句内逗号（保留在句子中）
    "masterpiece, a young woman wearing a white silk dress, holding a lace parasol, looking softly toward the camera.",
    // 3. 句末 ., 边界
    "She smiles softly., standing near the garden gate., bokeh",
    // 4. 转义括号 \( \)
    "amiya \\(arknights\\), star \\(symbol\\), 1girl, long hair",
    // 5. 权重 (a:1.4) 与小数点不误切
    "(silver hair:1.4), (soft light:0.85), v2.5 style, lens 1.4 bokeh",
    // 6. 含冒号比例 16:9
    "horizontal 16:9, aspect 4:5, 1girl, cinematic lighting",
    // 7. 中文逗号
    "1girl，solo，long hair，blue eyes，She walks along the sunlit path.",
    // 8. 空行边界与单换行当空格
    "1girl, solo,\nlong hair\n\nA tall girl stands in the rain.\n\nWarm light glows behind her.",
    // 9. 句内权重 + 多句连续 + 问号感叹号
    "1girl, What a (vivid sunset:1.3)! She turns around, smiling brightly.",
    // 10. 省略号
    "1girl, solo, She whispers softly... The wind blows through her hair.",
    // 11. 负权重与整句加权
    "(blurry:-0.5), (A quiet snow-covered courtyard at dawn.:1.2), sharp focus",
    // 12. 括号内带句点与逗号不误切
    "1girl, (soft, dreamy. glow:1.15), depth of field",
  ];

  assert.ok(cases.length >= 8);
  for (const t of cases) {
    const p1 = parse(t);
    const s1 = serialize(p1);
    const p2 = parse(s1);
    const s2 = serialize(p2);
    assert.ok(!s1.includes(".,"), `不应产生 ., : ${s1}`);
    assert.ok(!s1.includes(",,"), `不应产生 ,, : ${s1}`);
    assert.deepEqual(
      normBlocksForRoundtrip(p2),
      normBlocksForRoundtrip(p1),
      `一阶往返不一致:\n原: ${t}\ns1: ${s1}`
    );
    assert.equal(s2, s1, `不动点不一致:\ns1: ${s1}\ns2: ${s2}`);
  }
});

test("canWeight：拦截括号、转义括号、冒号与空串", () => {
  assert.equal(canWeight("silver hair").ok, true);
  assert.equal(canWeight("amiya \\(arknights\\)").ok, false);
  assert.ok(canWeight("amiya (arknights)").reason.includes("括号"));
  assert.equal(canWeight("horizontal 16:9").ok, false);
  assert.ok(canWeight("horizontal 16:9").reason.includes("冒号"));
  assert.equal(canWeight("   ").ok, false);
});

test("weightRange：新增、单词边界对齐、修改、复位去权重、防嵌套", () => {
  const s = "She holds a white lace umbrella in the rain.";

  // 故意从单词中间划选 "hit".."umbr"，应自动对齐为 "white lace umbrella"
  const idxW = s.indexOf("white");
  const idxU = s.indexOf("umbrella");
  const r1 = weightRange(s, idxW + 1, idxU + 4, 1.3);
  assert.equal(r1.ok, true);
  assert.equal(r1.text, "She holds a (white lace umbrella:1.3) in the rain.");

  // 修改已有加权短语权重（选在内部即可）
  const r2 = weightRange(r1.text, r1.start + 3, r1.start + 10, 1.6);
  assert.equal(r2.ok, true);
  assert.equal(r2.text, "She holds a (white lace umbrella:1.6) in the rain.");

  // 禁止嵌套（选区跨出已有 span 边界）
  const rNest = weightRange(r2.text, 0, r2.end + 5, 1.2);
  assert.equal(rNest.ok, false);
  assert.ok(rNest.reason.includes("嵌套"));

  // w=1 去掉权重还原纯文本
  const r3 = weightRange(r2.text, r2.start, r2.end, 1);
  assert.equal(r3.ok, true);
  assert.equal(r3.text, s);

  // 含冒号子串不可加权
  const sRatio = "Shot in horizontal 16:9 framing.";
  const rColon = weightRange(sRatio, 8, 23, 1.2);
  assert.equal(rColon.ok, false);
  assert.ok(rColon.reason.includes("冒号"));
});

test("duplicates：检测多处出现的加权短语，忽略停用块并避免子串误报", () => {
  const b1 = [
    { id: "1", kind: "tag", en: "red dress", zh: "", w: 1.3, off: false },
    { id: "2", kind: "sentence", en: "She wears a red dress in the garden.", zh: "", w: 1, off: false },
  ];
  const d1 = duplicates(b1);
  assert.equal(d1.length, 1);
  assert.equal(d1[0].phrase, "red dress");
  assert.equal(d1[0].count, 2);

  // 停用块不计入最终文本 -> 无警告
  b1[0].off = true;
  assert.equal(duplicates(b1).length, 0);

  // 单词边界不误报（cat 不应匹配 catching）
  const b2 = [
    { id: "1", kind: "tag", en: "cat", zh: "", w: 1.2, off: false },
    { id: "2", kind: "sentence", en: "She is catching a glowing lantern.", zh: "", w: 1, off: false },
  ];
  assert.equal(duplicates(b2).length, 0);

  // parseWeightedSpans 验证
  const spans = parseWeightedSpans("A (blue sky:1.2) and (soft cloud:-0.4).");
  assert.equal(spans.length, 2);
  assert.equal(spans[0].phrase, "blue sky");
  assert.equal(spans[0].weight, 1.2);
  assert.equal(spans[1].weight, -0.4);
});

test("normalizeCatKey & CATEGORIES：去整体权重括号、下划线转空格、小写、合并空白", () => {
  assert.equal(normalizeCatKey("  Long_Hair  "), "long hair");
  assert.equal(normalizeCatKey("(silver_hair:1.25)"), "silver hair");
  assert.equal(normalizeCatKey("Amiya  \\(Arknights\\)"), "amiya \\(arknights\\)");
  assert.equal(normalizeCatKey(""), "");
  assert.equal(CATEGORIES.length, 9);
  assert.equal(CATEGORY_KEY_SET.has("outfit"), true);
  assert.equal(CATEGORY_KEY_SET.has("unknown"), false);
});

test("draftFingerprint：FNV-1a 32 位指纹向量", () => {
  assert.equal(draftFingerprint(""), "0:811c9dc5");
  assert.equal(draftFingerprint("1girl, solo"), "11:7b8a7d8d");
  assert.equal(draftFingerprint("中文，测试"), "15:438d2a4c");
  assert.equal(draftFingerprint("smile 😀"), "10:a78429a0");
  assert.equal(draftFingerprint("masterpiece,\nbest quality"), "25:50eb9046");
});

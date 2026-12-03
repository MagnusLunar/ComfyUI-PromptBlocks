"""积木分类（染色）：词 → 分组。

查找顺序（core.lookup_cat 负责串起来）：
  用户改过的分类（缓存 cat_user） > R18 判定 > 分类表 data/categories.tsv > 模型分类缓存（cat） > 关键词规则 > None（灰色）

本模块只放纯规则和分类表读取，不碰模型、不碰缓存文件。
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Dict, Optional

_WS_RE = re.compile(r"\s+")
_WEIGHT_RE = re.compile(r"^\((.+?)(?::\s*[\d.]+)?\)$")

PKG_DIR = Path(__file__).resolve().parent
DEFAULT_TABLE_PATH = PKG_DIR / "data" / "categories.tsv"

# 分组 key（顺序 = 图例顺序）。句子不在这里：句子积木由前端统一一个颜色，不分类。
CATEGORIES = (
    "person",
    "outfit",
    "expression",
    "action",
    "camera",
    "scene",
    "style",
    "prop",
    "r18",
)

CATEGORY_ZH = {
    "person": "人物",
    "outfit": "服装",
    "expression": "表情",
    "action": "动作",
    "camera": "镜头",
    "scene": "场景环境",
    "style": "画风质量",
    "prop": "道具",
    "r18": "R18",
}


def normalize_key(en: str) -> str:
    """查表用的键：去权重括号和转义、下划线换空格、小写、合并空白。"""
    s = str(en or "").strip()
    m = _WEIGHT_RE.match(s)
    if m:
        s = m.group(1)
    s = s.replace("\\(", "(").replace("\\)", ")").replace("_", " ")
    return _WS_RE.sub(" ", s).strip().lower()


def _compile_word_re(terms: tuple[str, ...]) -> re.Pattern[str]:
    """把词表编译为整词正则；支持末尾 `(s)` / `(e)` 可选后缀。"""
    parts = []
    for t in sorted(terms, key=len, reverse=True):
        if t.endswith("(s)"):
            parts.append(re.escape(t[:-3]) + "s?")
        elif t.endswith("(e)"):
            parts.append(re.escape(t[:-3]) + "e?")
        else:
            parts.append(re.escape(t))
    return re.compile(r"(?<!\w)(?:" + "|".join(parts) + r")(?!\w)", re.IGNORECASE)


R18_EXCEPT = frozenset({
    "1girl", "2girls", "multiple girls", "multiple boys", "solo",
    "against wall", "all fours", "pov", "straddling", "trembling",
    "lingerie", "corset", "garter belt", "garter straps", "latex",
    "open jacket", "open shirt", "bent over", "head down", "legs up",
    "panting", "glistening skin", "babydoll", "bodystocking",
    "black bodystocking", "fishnet bodystocking", "fishnet stockings",
    "lace-top thighhighs", "black silk", "asymmetrical legwear",
    "mismatched legwear", "bedroom eyes", "aroused", "leg lock",
    "legs behind head", "blindfold", "bound wrists", "bound arms",
    "heart-shaped pupils", "hypnosis", "time stop", "body writhe",
    "sweat", "tears", "saliva", "collar and leash",
    "bikini pull", "bra pull", "bra strap slip", "clothes pull",
    "covering nipples", "dress lift", "skirt lift", "shirt lift",
    "pulled by self", "partially undressed", "undressing", "pantyhose",
    "thigh boots", "stiletto heels", "red velvet", "wet cotton",
    "sheer fabric", "see-through", "wet clothes", "torn clothes",
    "unbuttoned shirt", "spread legs", "pov crotch", "tentacles",
    "saliva string",
})

_R18_RE = _compile_word_re((
    "nsfw", "explicit", "nude", "naked", "nipple(s)", "areola(e)",
    "pussy", "vagina", "vaginal", "penis", "cock", "dick", "testicles",
    "cum", "semen", "sex", "fellatio", "blowjob", "handjob", "paizuri",
    "footjob", "masturbation", "orgasm", "anal", "anus", "ahegao",
    "creampie", "bukkake", "erection", "clitoris", "rape", "bondage",
    "bdsm", "shibari", "dildo", "vibrator", "pubic hair", "love juice",
    "after sex", "censored", "mosaic censoring", "bar censor",
    "uncensored", "cameltoe", "pussy juice", "cunnilingus", "irrumatio",
    "deepthroat", "gangbang", "orgy", "threesome", "group sex",
    "double penetration", "prolapse", "lactation", "groping",
    "molestation", "x-ray", "cross-section",
))

_KAOMOJI_EXPR_RE = re.compile(
    r"(?<!\S)(?:"
    + "|".join(re.escape(k) for k in (":d", ":o", ":3", ";d", "^ ^", "> <"))
    + r")(?!\S)",
    re.IGNORECASE,
)

# 按任务单规定顺序：1, 2, 3, 4, 7, 8, 5, 9, 6, 10, 11
_RULE_STEPS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("action", _compile_word_re(("holding",))),  # 1
    ("outfit", _compile_word_re((  # 2 发饰类
        "hair ornament", "hairclip", "hair bow", "hair ribbon", "hairband",
        "hair flower", "hairpin", "hair tie", "scrunchie", "hair bobbles",
        "headband", "hat", "cap", "beret", "crown", "tiara", "headwear",
        "headgear", "headphones", "helmet", "mask", "eyepatch", "glasses",
        "eyewear", "goggles",
    ))),
    ("person", _compile_word_re((  # 3 身体部件
        "animal ears", "cat ears", "fox ears", "ears", "horns", "tail",
        "wings", "halo",
    ))),
    ("style", _compile_word_re((  # 4 元标签 / 画风
        "general", "sensitive", "questionable", "watermark", "signature",
        "username", "twitter username", "artist name", "character name",
        "copyright name", "speech bubble", "text", "english text", "4koma",
        "comic", "dated", "border", "multiple views", "masterpiece",
        "best quality", "quality", "absurdres", "highres", "realistic",
        "photorealistic", "sketch", "monochrome", "greyscale", "lineart",
        "anime", "3d", "chibi", "official art", "traditional media",
        "painting", "watercolor", "cosplay", "parody", "style",
    ))),
    ("expression", _compile_word_re((  # 7 表情（含颜文字在下面单独匹配）
        "smile", "blush", "open mouth", "closed mouth", "looking", "frown",
        "tears", "crying", "angry", "expression", "grin", "smirk", "pout",
        "closed eyes", "tongue", "sweatdrop", "flying sweatdrops",
        "surprised", "embarrassed", "wink", "expressionless", "sad", "happy",
        "wavy mouth",
    ))),
    ("camera", _compile_word_re((  # 8 镜头
        "from above", "from below", "from behind", "from side", "shot",
        "view", "close-up", "portrait", "focus", "cowboy shot", "full body",
        "upper body", "lower body", "dutch angle", "depth of field", "blurry",
        "out of frame", "cropped", "motion lines",
    ))),
    ("outfit", _compile_word_re((  # 5 服装关键词
        "shirt", "skirt", "dress", "uniform", "jacket", "coat", "glove(s)",
        "boot(s)", "shoe(s)", "footwear", "sock(s)", "thighhighs", "pantyhose",
        "legwear", "kneehighs", "ribbon", "bow", "bowtie", "necktie", "tie",
        "collar", "sleeve(s)", "sleeveless", "kimono", "bikini", "swimsuit",
        "panties", "bra", "underwear", "hood", "hoodie", "vest", "shorts",
        "pants", "cape", "scarf", "apron", "earrings", "jewelry", "necklace",
        "choker", "belt", "armor", "leotard", "sweater", "serafuku", "heels",
        "sandals", "frills", "buttons", "zipper", "clothes", "clothing",
        "outfit", "costume", "bodysuit", "cloak", "robe", "sash", "ascot",
        "obi", "neckerchief", "wrist cuffs", "bracelet", "ring", "suspenders",
        "print", "striped", "plaid", "polka dot", "strapless", "highleg",
        "cutout",
    ))),
    ("action", _compile_word_re((  # 9 动作
        "sitting", "standing", "lying", "kneeling", "squatting", "walking",
        "running", "arm(s)", "hand(s)", "leaning", "spread", "crossed",
        "pointing", "reaching", "hug", "hugging", "carrying", "on back",
        "on stomach", "on side", "jumping", "waving", "salute", "stretching",
        "pose", "fighting", "grabbing", "eating", "drinking", "sleeping",
        "head tilt", "mouth hold", "lifted by self", "v",
    ))),
    ("person", _compile_word_re((  # 6 人物
        "hair", "eye(s)", "bangs", "ponytail", "braid", "twintails",
        "two side up", "side up", "sidelocks", "ahoge", "skin", "breast(s)",
        "cleavage", "sideboob", "underboob", "thigh(s)", "leg(s)", "feet",
        "toes", "soles", "navel", "midriff", "stomach", "armpits",
        "collarbone", "back", "ass", "groin", "girl", "boy", "female", "male",
        "child", "eyebrows", "eyelashes", "fang(s)", "teeth", "lips",
        "freckles", "mole", "tan", "tanlines", "muscular", "abs", "pectorals",
        "scar", "tattoo", "piercing", "makeup", "lipstick", "nail polish",
        "fingernails", "pupils", "facial mark", "wet", "sweat", "blood",
        "bandages", "aged down", "siblings", "sisters", "couple", "2boys",
        "3girls", "3boys", "4girls", "6+girls",
    ))),
    ("prop", _compile_word_re((  # 10 道具
        "weapon", "sword", "katana", "gun", "knife", "bow (weapon)", "staff",
        "spear", "shield", "bag", "backpack", "handbag", "phone", "cellphone",
        "smartphone", "book", "umbrella", "cup", "mug", "bottle", "food",
        "fruit", "cake", "candy", "stuffed toy", "stuffed animal", "toy",
        "doll", "instrument", "guitar", "microphone", "fan", "paper", "card",
        "camera", "box", "chain", "bell", "cross", "flag", "lantern",
        "basket", "ball", "key", "broom", "wand",
    ))),
    ("scene", _compile_word_re((  # 11 场景
        "background", "outdoors", "indoors", "sky", "cloud(s)", "day",
        "night", "tree(s)", "water", "room", "bed", "window", "flower(s)",
        "rose", "petals", "leaf", "leaves", "plant", "grass", "city",
        "beach", "forest", "ocean", "sea", "snow", "rain", "sun", "sunlight",
        "moon", "star(s)", "building", "street", "school", "classroom",
        "light", "lighting", "shadow", "sunset", "table", "chair", "wall",
        "floor", "fire", "animal", "cat", "dog", "bird", "bug", "butterfly",
        "fish", "horse", "gradient", "no humans",
    ))),
)


def is_r18(en: str) -> bool:
    """R18 判定（擦边不算）：在例外表为 False，否则命中 R18 关键词为 True。"""
    key = normalize_key(en)
    if not key or key in R18_EXCEPT:
        return False
    return bool(_R18_RE.search(key))


_WORK_NAME_RE = re.compile(r"^[^()]+ \(([^()]+)\)$")
_DISAMBIG_QUALIFIERS = frozenset({
    "weapon", "object", "symbol", "medium", "food", "animal", "plant",
    "instrument", "artist", "style", "cosplay", "meme", "clothing",
})


def rule_category(en: str) -> Optional[str]:
    """关键词规则（不含 R18）。查不到返回 None。"""
    key = normalize_key(en)
    if not key:
        return None
    # 带括号作品名 `xxx (yyy)` = 角色（人物）；`bow (weapon)` 这类消歧义括号除外，交给下面的规则
    m = _WORK_NAME_RE.match(key)
    if m and m.group(1) not in _DISAMBIG_QUALIFIERS:
        return "person"
    for cat, pattern in _RULE_STEPS:
        if pattern.search(key):
            return cat
        if cat == "expression" and _KAOMOJI_EXPR_RE.search(key):
            return "expression"
    return None


class CategoryTable:
    """读取 data/categories.tsv（每行 `en<TAB>cat`，# 开头是注释）。"""

    def __init__(self, path: Optional[Path | str] = None) -> None:
        self.path = Path(path) if path else DEFAULT_TABLE_PATH
        self._data: Optional[Dict[str, str]] = None

    def ensure_loaded(self) -> None:
        if self._data is not None:
            return
        data: Dict[str, str] = {}
        try:
            with open(self.path, encoding="utf-8") as f:
                for line in f:
                    line = line.rstrip("\n")
                    if not line or line.startswith("#"):
                        continue
                    parts = line.split("\t")
                    if len(parts) >= 2 and parts[1] in CATEGORIES:
                        data.setdefault(parts[0], parts[1])
        except FileNotFoundError:
            pass
        self._data = data

    def get(self, key: str) -> Optional[str]:
        """key 必须已经过 normalize_key。"""
        self.ensure_loaded()
        assert self._data is not None
        return self._data.get(key)


_DEFAULT_TABLE: Optional[CategoryTable] = None


def get_default_table() -> CategoryTable:
    global _DEFAULT_TABLE
    if _DEFAULT_TABLE is None:
        _DEFAULT_TABLE = CategoryTable()
    return _DEFAULT_TABLE

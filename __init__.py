# -*- coding: utf-8 -*-
"""ComfyUI-PromptBlocks 节点包入口。"""

from __future__ import annotations

try:
    from .nodes import (
        NODE_CLASS_MAPPINGS,
        NODE_DISPLAY_NAME_MAPPINGS,
        register_routes,
    )
except ImportError:
    from nodes import (
        NODE_CLASS_MAPPINGS,
        NODE_DISPLAY_NAME_MAPPINGS,
        register_routes,
    )

WEB_DIRECTORY = "./web"

try:
    register_routes()
except Exception:
    pass

__all__ = [
    "NODE_CLASS_MAPPINGS",
    "NODE_DISPLAY_NAME_MAPPINGS",
    "WEB_DIRECTORY",
]

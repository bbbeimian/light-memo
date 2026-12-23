"""Configuration management and Windows startup helper for Feishu Memo."""

from __future__ import annotations

import copy
import json
import os
import sys
from pathlib import Path
from typing import Any

IS_FROZEN = bool(getattr(sys, "frozen", False))
if IS_FROZEN:
    PROJECT_ROOT = Path(sys.executable).resolve().parent
    RESOURCE_DIR = Path(getattr(sys, "_MEIPASS", PROJECT_ROOT))
else:
    PROJECT_ROOT = Path(__file__).resolve().parent.parent
    RESOURCE_DIR = PROJECT_ROOT

CONFIG_PATH = PROJECT_ROOT / "config.json"
DATA_DIR = PROJECT_ROOT / "data"
CACHE_PATH = DATA_DIR / "cache.json"

DEFAULT_CONFIG: dict[str, Any] = {
    "feishu": {
        "app_id": "",
        "app_secret": "",
        "app_token": "",
        "table_id": "",
        "fields": {
            "content": "待办内容",
            "status": "状态",
            "pinned": "置顶",
            "created_at": "创建时间",
        },
        "status_values": {
            "todo": "待办",
            "done": "已完成",
            "archived": "已归档",
        },
    },
    "window": {
        "x": None,
        "y": None,
        "width": 300,
        "height": 240,
        "default_width": 300,
        "default_height": 240,
        "mode": "desktop",  # "desktop" | "topmost"
        "opacity": 0.94,
        "theme": "dark",  # "dark" | "light"
    },
    "hotkey": "Alt+Q",
    "sync_interval_seconds": 0,
}


def _deep_merge(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
    result = copy.deepcopy(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = _deep_merge(result[key], value)
        else:
            result[key] = value
    return result


def load_config(path: Path = CONFIG_PATH) -> dict[str, Any]:
    """Load config.json merged with defaults."""
    if not path.exists():
        return copy.deepcopy(DEFAULT_CONFIG)
    try:
        with path.open("r", encoding="utf-8") as f:
            raw = json.load(f)
        if not isinstance(raw, dict):
            return copy.deepcopy(DEFAULT_CONFIG)
        return _deep_merge(DEFAULT_CONFIG, raw)
    except (OSError, json.JSONDecodeError):
        return copy.deepcopy(DEFAULT_CONFIG)


def save_config(config: dict[str, Any], path: Path = CONFIG_PATH) -> None:
    """Persist configuration atomically."""
    path.parent.mkdir(parents=True, exist_ok=True)
    merged = _deep_merge(DEFAULT_CONFIG, config)
    tmp_path = path.with_suffix(".json.tmp")
    with tmp_path.open("w", encoding="utf-8") as f:
        json.dump(merged, f, ensure_ascii=False, indent=2)
    os.replace(tmp_path, path)


def is_feishu_configured(config: dict[str, Any]) -> bool:
    """Return True if all four required Feishu credentials are present."""
    feishu = config.get("feishu", {})
    required = ("app_id", "app_secret", "app_token", "table_id")
    return all(
        bool(str(feishu.get(k, "")).strip())
        and not str(feishu.get(k, "")).startswith("cli_xxxx")
        and not str(feishu.get(k, "")).startswith("xxxx")
        and not str(feishu.get(k, "")).startswith("bascnxxxx")
        and not str(feishu.get(k, "")).startswith("tblxxxx")
        for k in required
    )


def get_startup_shortcut_path() -> Path:
    """Return the Windows Startup folder path for our launcher .vbs."""
    appdata = os.environ.get("APPDATA", "")
    return (
        Path(appdata)
        / "Microsoft"
        / "Windows"
        / "Start Menu"
        / "Programs"
        / "Startup"
        / "FeishuMemo.vbs"
    )


def is_autostart_enabled() -> bool:
    if sys.platform != "win32":
        return False
    return get_startup_shortcut_path().exists()


def set_autostart(enabled: bool) -> bool:
    """Enable or disable Windows login autostart using a silent VBS launcher."""
    if sys.platform != "win32":
        return False
    target = get_startup_shortcut_path()
    if not enabled:
        if target.exists():
            target.unlink()
        return False

    if IS_FROZEN:
        exe_path = Path(sys.executable).resolve()
        vbs_content = (
            'Set WshShell = CreateObject("WScript.Shell")\n'
            f'WshShell.CurrentDirectory = "{PROJECT_ROOT}"\n'
            f'WshShell.Run """{exe_path}""", 1, False\n'
        )
    else:
        pythonw = Path(sys.executable).with_name("pythonw.exe")
        if not pythonw.exists():
            pythonw = Path(sys.executable)

        app_script = PROJECT_ROOT / "windows" / "app.py"
        vbs_content = (
            'Set WshShell = CreateObject("WScript.Shell")\n'
            f'WshShell.CurrentDirectory = "{PROJECT_ROOT}"\n'
            f'WshShell.Run """{pythonw}"" ""{app_script}""", 0, False\n'
        )
    target.parent.mkdir(parents=True, exist_ok=True)
    # Windows Script Host requires UTF-16 LE for non-ASCII (Chinese) executable paths
    target.write_text(vbs_content, encoding="utf-16")
    return True

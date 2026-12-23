"""Build standalone 轻便签.exe cleanly with UTF-8 paths and automatic config backup/restore."""

from __future__ import annotations

import shutil
import subprocess
import sys
import time
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent
APP_NAME = "轻便签"
DIST_APP_DIR = PROJECT_ROOT / "dist" / APP_NAME
EXE_NAME = f"{APP_NAME}.exe"


def _ensure_icon() -> Path:
    """Ensure data/app.ico exists (auto-generated on fresh clone or CI)."""
    ico_path = PROJECT_ROOT / "data" / "app.ico"
    if ico_path.exists():
        return ico_path
    from PIL import Image, ImageDraw

    ico_path.parent.mkdir(parents=True, exist_ok=True)
    img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle((4, 4, 60, 60), radius=14, fill=(38, 128, 235, 255))
    draw.rounded_rectangle((11, 11, 53, 53), radius=9, fill=(255, 255, 255, 245))
    draw.line((21, 33, 29, 41), fill=(38, 128, 235, 255), width=5)
    draw.line((29, 41, 44, 24), fill=(38, 128, 235, 255), width=5)
    img.save(ico_path, format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])
    return ico_path


def main() -> int:
    # 0. Ensure app icon exists before PyInstaller runs
    _ensure_icon()

    # 1. Back up latest runtime config & cache from dist if newer
    dist_cfg = DIST_APP_DIR / "config.json"
    root_cfg = PROJECT_ROOT / "config.json"
    if dist_cfg.exists() and (
        not root_cfg.exists() or dist_cfg.stat().st_mtime > root_cfg.stat().st_mtime
    ):
        shutil.copy2(dist_cfg, root_cfg)

    dist_cache = DIST_APP_DIR / "data" / "cache.json"
    root_cache = PROJECT_ROOT / "data" / "cache.json"
    if dist_cache.exists():
        root_cache.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(dist_cache, root_cache)

    # 2. Close running instance so PyInstaller can replace dist\轻便签 cleanly
    try:
        subprocess.run(
            ["taskkill", "/F", "/IM", EXE_NAME],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=5,
        )
    except Exception:
        pass
    time.sleep(0.5)

    # 3. Run PyInstaller
    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onedir",
        "--noconsole",
        "--name",
        APP_NAME,
        "--icon",
        str(PROJECT_ROOT / "data" / "app.ico"),
        "--add-data",
        f"{PROJECT_ROOT / 'windows' / 'web'};windows\\web",
        "--collect-all",
        "webview",
        "--collect-all",
        "pythonnet",
        "--collect-all",
        "clr_loader",
        str(PROJECT_ROOT / "windows" / "app.py"),
    ]
    print(f"正在打包 {EXE_NAME} ...", flush=True)
    res = subprocess.run(cmd, cwd=str(PROJECT_ROOT))
    if res.returncode != 0:
        print("打包失败，请检查上方报错。", flush=True)
        return res.returncode

    # 4. Restore config, cache & icon into dist folder
    (DIST_APP_DIR / "data").mkdir(parents=True, exist_ok=True)
    if root_cfg.exists():
        shutil.copy2(root_cfg, DIST_APP_DIR / "config.json")
    if root_cache.exists():
        shutil.copy2(root_cache, DIST_APP_DIR / "data" / "cache.json")
    root_ico = PROJECT_ROOT / "data" / "app.ico"
    if root_ico.exists():
        shutil.copy2(root_ico, DIST_APP_DIR / "data" / "app.ico")

    print(f"\n打包成功！输出路径：{DIST_APP_DIR / EXE_NAME}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

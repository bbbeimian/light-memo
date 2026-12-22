"""Create a Start Menu shortcut for Feishu Memo with its custom blue icon so it can be pinned to the Windows taskbar."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from windows.app import _ensure_app_ico


def create_start_menu_shortcut() -> Path:
    ico_path = _ensure_app_ico()
    if not ico_path:
        raise RuntimeError("未能生成应用图标 data/app.ico")

    exe_path = PROJECT_ROOT / "dist" / "轻便签" / "轻便签.exe"
    appdata = os.environ.get("APPDATA", "")
    shortcut_path = (
        Path(appdata)
        / "Microsoft"
        / "Windows"
        / "Start Menu"
        / "Programs"
        / "轻便签.lnk"
    )
    shortcut_path.parent.mkdir(parents=True, exist_ok=True)

    if exe_path.exists():
        target = str(exe_path)
        args = ""
        workdir = str(exe_path.parent)
        icon_loc = f"{exe_path},0"
    else:
        pythonw = Path(sys.executable).with_name("pythonw.exe")
        if not pythonw.exists():
            pythonw = Path(sys.executable)
        app_script = PROJECT_ROOT / "windows" / "app.py"
        target = str(pythonw)
        args = f'"{app_script}"'
        workdir = str(PROJECT_ROOT)
        icon_loc = f"{ico_path},0"

    ps_script = (
        "$ws = New-Object -ComObject WScript.Shell; "
        f"$s = $ws.CreateShortcut('{shortcut_path}'); "
        f"$s.TargetPath = '{target}'; "
        f"$s.Arguments = '{args}'; "
        f"$s.WorkingDirectory = '{workdir}'; "
        f"$s.IconLocation = '{icon_loc}'; "
        "$s.Description = '轻便签 · 飞书多端同步桌面便签'; "
        "$s.Save()"
    )
    subprocess.run(
        ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps_script],
        check=True,
    )
    return shortcut_path


if __name__ == "__main__":
    path = create_start_menu_shortcut()
    print(f"已创建开始菜单快捷方式：{path}")
    print("现在按 Win 键搜索「轻便签」→ 右键「固定到任务栏」，即可使用蓝色图标一键启动/关闭！")

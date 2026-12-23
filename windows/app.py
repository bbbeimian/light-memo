"""Main entry point for Feishu Memo Windows desktop sticky note."""

from __future__ import annotations

import json
import os
import sys
import threading
import time
from pathlib import Path
from typing import Any

# Ensure project root is importable when invoked as `python windows/app.py`
PROJECT_ROOT = Path(__file__).resolve().parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

import webview
from PIL import Image, ImageDraw

from windows.config import (
    CONFIG_PATH,
    DATA_DIR,
    IS_FROZEN,
    RESOURCE_DIR,
    is_autostart_enabled,
    is_feishu_configured,
    load_config,
    save_config,
    set_autostart,
)
from windows.feishu_client import FeishuAPIError, FeishuBitableClient
from windows.store import LocalMemoStore
from windows.win32_helper import (
    GlobalHotkeyManager,
    WindowGeometryTracker,
    apply_window_chrome,
    bring_to_foreground,
    clamp_window_to_screen,
    find_window_by_title,
    get_foreground_window,
    get_screen_size,
    get_window_dpi_scale,
    get_window_rect,
    get_work_area_for_window,
    minimize_window_native,
    restore_foreground_window,
    set_app_user_model_id,
    set_window_mode,
    set_window_opacity,
    set_window_rect,
)

APP_USER_MODEL_ID = "LightMemo.StickyNote"
WINDOW_TITLE = "轻便签 · LightMemo"
WEB_DIR = (RESOURCE_DIR / "windows" / "web") if IS_FROZEN else (Path(__file__).resolve().parent / "web")
THEME_BG_COLORS = {
    "dark": "#181b20",
    "light": "#faf8f2",
    "blue": "#eef5fc",
    "green": "#eff7f2",
    "rose": "#fcf1f3",
}


def _create_tray_image() -> Image.Image:
    """Draw a crisp 64x64 rounded sticky-note + check icon in memory."""
    img = Image.new("RGBA", (64, 64), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle((4, 4, 60, 60), radius=14, fill=(38, 128, 235, 255))
    draw.rounded_rectangle((11, 11, 53, 53), radius=9, fill=(255, 255, 255, 245))
    draw.line((21, 33, 29, 41), fill=(38, 128, 235, 255), width=5)
    draw.line((29, 41, 44, 24), fill=(38, 128, 235, 255), width=5)
    return img


def _ensure_app_ico() -> str | None:
    """Generate a local .ico file for the window and taskbar icon."""
    try:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        ico_path = DATA_DIR / "app.ico"
        if not ico_path.exists():
            img = _create_tray_image()
            img.save(ico_path, format="ICO", sizes=[(16, 16), (32, 32), (48, 48), (64, 64)])
        return str(ico_path)
    except Exception:
        return None


class MemoApp:
    """Coordinates PyWebView window, Feishu API sync, Win32 behavior, and system tray."""

    def __init__(self) -> None:
        self.config: dict[str, Any] = load_config()
        self.store = LocalMemoStore()
        self.client: FeishuBitableClient | None = None
        self._rebuild_client()

        self.window: webview.Window | None = None
        self.hwnd: int = 0
        self._prev_fg_hwnd: int = 0
        self._stop_event = threading.Event()
        self._sync_lock = threading.Lock()
        self._last_event_sync: float = 0.0
        self._hotkey_mgr: GlobalHotkeyManager | None = None
        self._geo_tracker = WindowGeometryTracker(min_logical_w=200, min_logical_h=190)

    def _done_value(self) -> str:
        return self.config["feishu"]["status_values"]["done"]

    def _todo_value(self) -> str:
        return self.config["feishu"]["status_values"]["todo"]

    def _rebuild_client(self) -> None:
        if is_feishu_configured(self.config):
            self.client = FeishuBitableClient(self.config["feishu"])
        else:
            self.client = None

    def _push_js(self, fn_name: str, payload: Any = None) -> None:
        if not self.window:
            return
        try:
            arg = json.dumps(payload, ensure_ascii=False)
            self.window.evaluate_js(f"window.{fn_name} && window.{fn_name}({arg});")
        except Exception:
            pass

    def _persist_window_geometry(self) -> None:
        if not self.hwnd:
            return
        rect = get_window_rect(self.hwnd)
        if not rect:
            return
        x, y, w, h = rect
        scale = get_window_dpi_scale(self.hwnd)
        lx, ly = int(round(x / scale)), int(round(y / scale))
        lw, lh = int(round(w / scale)), int(round(h / scale))
        if lw >= 180 and lh >= 170 and -10000 < lx < 10000 and -10000 < ly < 10000:
            self.config["window"]["x"] = lx
            self.config["window"]["y"] = ly
            self.config["window"]["width"] = lw
            self.config["window"]["height"] = lh
            save_config(self.config)

    def start_drag(self) -> dict[str, Any]:
        if self.hwnd:
            self._geo_tracker.start_drag(self.hwnd, on_done=self._persist_window_geometry)
        return {"ok": True}

    def start_resize(self, edge: str) -> dict[str, Any]:
        valid = {"n", "s", "e", "w", "ne", "nw", "se", "sw"}
        if self.hwnd and edge in valid:
            self._geo_tracker.start_resize(
                self.hwnd, edge, on_done=self._persist_window_geometry
            )
        return {"ok": True}

    def apply_window_size(
        self,
        width: int,
        height: int,
        save_as_default: bool = True,
    ) -> dict[str, Any]:
        """Resize window to logical (width, height), keeping it inside screen bounds."""
        lw = max(200, min(900, int(width)))
        lh = max(190, min(1000, int(height)))
        if save_as_default:
            self.config["window"]["default_width"] = lw
            self.config["window"]["default_height"] = lh
        self.config["window"]["width"] = lw
        self.config["window"]["height"] = lh

        if self.hwnd:
            scale = get_window_dpi_scale(self.hwnd)
            pw = int(round(lw * scale))
            ph = int(round(lh * scale))
            rect = get_window_rect(self.hwnd)
            wl, wt_, wr, wb = get_work_area_for_window(self.hwnd)
            if rect:
                px, py = rect[0], rect[1]
            else:
                margin = int(round(24 * scale))
                px, py = wr - pw - margin, wt_ + margin
            px = max(wl, min(px, wr - pw))
            py = max(wt_, min(py, wb - ph))
            set_window_rect(self.hwnd, px, py, pw, ph)
            self._persist_window_geometry()
        else:
            save_config(self.config)
        return {
            "ok": True,
            "width": lw,
            "height": lh,
            "default_width": self.config["window"]["default_width"],
            "default_height": self.config["window"]["default_height"],
        }

    def set_current_as_default_size(self) -> dict[str, Any]:
        """Lock the current window dimensions as the default startup size."""
        self._persist_window_geometry()
        w = int(self.config["window"].get("width") or 300)
        h = int(self.config["window"].get("height") or 240)
        self.config["window"]["default_width"] = w
        self.config["window"]["default_height"] = h
        save_config(self.config)
        return {"ok": True, "default_width": w, "default_height": h}

    def reset_compact_size(self) -> dict[str, Any]:
        """Resize back to the configured default startup size."""
        dw = int(self.config["window"].get("default_width") or 300)
        dh = int(self.config["window"].get("default_height") or 240)
        return self.apply_window_size(dw, dh, save_as_default=False)

    # ---------- Window / Hotkey / Tray Controls ----------

    def on_window_shown(self) -> None:
        """Called once PyWebView has created the native window."""
        for _ in range(30):
            self.hwnd = find_window_by_title(WINDOW_TITLE)
            if self.hwnd:
                break
            time.sleep(0.05)

        mode = self.config["window"].get("mode", "desktop")
        if mode == "normal":
            mode = "desktop"
            self.config["window"]["mode"] = "desktop"
        if self.hwnd:
            apply_window_chrome(self.hwnd, opacity=float(self.config["window"].get("opacity", 0.94)))
            clamp_window_to_screen(self.hwnd)
            if is_feishu_configured(self.config):
                set_window_mode(self.hwnd, mode)
            else:
                bring_to_foreground(self.hwnd, keep_topmost=True)

        self._start_hotkey()
        self._start_background_sync()

        hotkey_str = self.config.get("hotkey", "Alt+Q")
        hk_status = "已注册" if (self._hotkey_mgr and self._hotkey_mgr.registered) else (
            self._hotkey_mgr.error if self._hotkey_mgr else "未启用"
        )
        print(f"[FeishuMemo] 便签已启动 (模式={mode}, 全局快捷键 {hotkey_str}: {hk_status})", flush=True)

    def _start_hotkey(self) -> None:
        if self._hotkey_mgr:
            self._hotkey_mgr.stop()
        hotkey_str = str(self.config.get("hotkey", "Alt+Q")).strip() or "Alt+Q"
        self._hotkey_mgr = GlobalHotkeyManager(hotkey_str, self.activate_quick_capture)
        self._hotkey_mgr.start()

    def activate_quick_capture(self) -> None:
        """Restore/surface the memo and focus the input box (triggered by Alt+Q)."""
        if not self.window:
            return
        if not self.hwnd:
            self.hwnd = find_window_by_title(WINDOW_TITLE)

        cur_fg = get_foreground_window()
        if cur_fg and cur_fg != self.hwnd:
            self._prev_fg_hwnd = cur_fg

        is_topmost = self.config["window"].get("mode") == "topmost"
        if self.hwnd:
            bring_to_foreground(self.hwnd, keep_topmost=is_topmost)
        self._push_js("onQuickActivate", {})
        self._trigger_event_sync_async(min_age_seconds=5.0)

    def _trigger_event_sync_async(self, min_age_seconds: float = 8.0) -> bool:
        """Run a quiet background sync if enough time elapsed since last sync."""
        if not self.client:
            return False
        now = time.time()
        if (now - self._last_event_sync) < min_age_seconds:
            return False
        self._last_event_sync = now
        threading.Thread(
            target=lambda: self._push_js("onSyncResult", self.sync_now()),
            name="EventSync",
            daemon=True,
        ).start()
        return True

    def sync_if_stale(self, min_age_seconds: float = 8.0) -> dict[str, Any]:
        triggered = self._trigger_event_sync_async(min_age_seconds=float(min_age_seconds))
        return {"ok": True, "triggered": triggered}

    def dismiss_quick_focus(self) -> dict[str, Any]:
        """Return to desktop layer on Esc (if in desktop mode) and restore previous app focus."""
        if self.hwnd and self.config["window"].get("mode", "desktop") != "topmost":
            set_window_mode(self.hwnd, "desktop")
        if self._prev_fg_hwnd and self._prev_fg_hwnd != self.hwnd:
            restore_foreground_window(self._prev_fg_hwnd)
            self._prev_fg_hwnd = 0
        return {"ok": True}

    def _start_background_sync(self) -> None:
        def _loop() -> None:
            if self.client:
                self._last_event_sync = time.time()
                res = self.sync_now()
                self._push_js("onSyncResult", res)

            # 0 = pure event-driven mode (zero idle background thread/network usage)
            while not self._stop_event.is_set():
                raw_interval = int(self.config.get("sync_interval_seconds", 0) or 0)
                if raw_interval <= 0:
                    break
                interval = max(15, raw_interval)
                if self._stop_event.wait(timeout=interval):
                    break
                if self.client:
                    self._last_event_sync = time.time()
                    res = self.sync_now()
                    self._push_js("onSyncResult", res)

        threading.Thread(target=_loop, name="BackgroundSync", daemon=True).start()

    def minimize_window(self) -> dict[str, Any]:
        if self.window:
            self._persist_window_geometry()
            if self.hwnd:
                minimize_window_native(self.hwnd)
            else:
                self.window.minimize()
        return {"ok": True}

    def quit_app(self) -> dict[str, Any]:
        self._stop_event.set()
        self._persist_window_geometry()
        if self._hotkey_mgr:
            self._hotkey_mgr.stop()
        if self.window:
            try:
                self.window.destroy()
            except Exception:
                pass
        return {"ok": True}

    # ---------- JS Bridge API ----------

    def get_initial_state(self) -> dict[str, Any]:
        return {
            "configured": is_feishu_configured(self.config),
            "items": self.store.items,
            "last_sync": self.store.last_sync,
            "autostart": is_autostart_enabled(),
            "hotkey_error": self._hotkey_mgr.error if self._hotkey_mgr else None,
            "config": {
                "feishu": self.config["feishu"],
                "window": self.config["window"],
                "hotkey": self.config.get("hotkey", "Alt+Q"),
                "sync_interval_seconds": self.config.get("sync_interval_seconds", 0),
            },
        }

    def sync_now(self) -> dict[str, Any]:
        if not self.client:
            return {"ok": False, "error": "请先点击右上角设置图标配置飞书多维表格参数"}
        if not self._sync_lock.acquire(blocking=False):
            return {"ok": True, "items": self.store.items, "last_sync": self.store.last_sync, "skipped": True}
        try:
            items = self.client.list_active_memos()
            sorted_items = self.store.replace_all(items, done_value=self._done_value())
            return {"ok": True, "items": sorted_items, "last_sync": self.store.last_sync}
        except FeishuAPIError as exc:
            return {"ok": False, "error": str(exc), "items": self.store.items, "last_sync": self.store.last_sync}
        finally:
            self._sync_lock.release()

    def add_memo(self, content: str, pinned: bool = False) -> dict[str, Any]:
        text = str(content or "").strip()
        if not text:
            return {"ok": False, "error": "内容不能为空"}
        if not self.client:
            return {"ok": False, "error": "尚未配置飞书参数，无法同步"}
        try:
            item = self.client.create_memo(text, pinned=bool(pinned))
            items = self.store.upsert_item(item, done_value=self._done_value())
            return {"ok": True, "item": item, "items": items}
        except FeishuAPIError as exc:
            return {"ok": False, "error": str(exc), "items": self.store.items}

    def toggle_status(self, record_id: str) -> dict[str, Any]:
        if not self.client:
            return {"ok": False, "error": "尚未配置飞书参数"}
        target = next((it for it in self.store.items if it.get("record_id") == record_id), None)
        if not target:
            return {"ok": False, "error": "未找到该条待办"}

        done_val = self._done_value()
        todo_val = self._todo_value()
        new_status = todo_val if target.get("status") == done_val else done_val
        try:
            updated = self.client.update_memo(record_id, status=new_status, existing=target)
            items = self.store.upsert_item(updated, done_value=done_val)
            return {"ok": True, "item": updated, "items": items}
        except FeishuAPIError as exc:
            return {"ok": False, "error": str(exc), "items": self.store.items}

    def toggle_pin(self, record_id: str) -> dict[str, Any]:
        if not self.client:
            return {"ok": False, "error": "尚未配置飞书参数"}
        target = next((it for it in self.store.items if it.get("record_id") == record_id), None)
        if not target:
            return {"ok": False, "error": "未找到该条待办"}

        new_pinned = not bool(target.get("pinned"))
        try:
            updated = self.client.update_memo(record_id, pinned=new_pinned, existing=target)
            items = self.store.upsert_item(updated, done_value=self._done_value())
            return {"ok": True, "item": updated, "items": items}
        except FeishuAPIError as exc:
            return {"ok": False, "error": str(exc), "items": self.store.items}

    def edit_memo(self, record_id: str, content: str) -> dict[str, Any]:
        text = str(content or "").strip()
        if not text:
            return {"ok": False, "error": "待办内容不能为空"}
        if not self.client:
            return {"ok": False, "error": "尚未配置飞书参数"}
        target = next((it for it in self.store.items if it.get("record_id") == record_id), None)
        try:
            updated = self.client.update_memo(record_id, content=text, existing=target)
            items = self.store.upsert_item(updated, done_value=self._done_value())
            return {"ok": True, "item": updated, "items": items}
        except FeishuAPIError as exc:
            return {"ok": False, "error": str(exc), "items": self.store.items}

    def delete_memo(self, record_id: str) -> dict[str, Any]:
        if not self.client:
            return {"ok": False, "error": "尚未配置飞书参数"}
        try:
            self.client.delete_memo(record_id)
            items = self.store.remove_ids({record_id}, done_value=self._done_value())
            return {"ok": True, "items": items}
        except FeishuAPIError as exc:
            return {"ok": False, "error": str(exc), "items": self.store.items}

    def clear_completed(self) -> dict[str, Any]:
        if not self.client:
            return {"ok": False, "error": "尚未配置飞书参数"}
        done_val = self._done_value()
        done_ids = [it["record_id"] for it in self.store.items if it.get("status") == done_val]
        if not done_ids:
            return {"ok": True, "archived_count": 0, "items": self.store.items}
        try:
            count = self.client.archive_memos(done_ids)
            items = self.store.remove_ids(set(done_ids), done_value=done_val)
            return {"ok": True, "archived_count": count, "items": items}
        except FeishuAPIError as exc:
            return {"ok": False, "error": str(exc), "items": self.store.items}

    def toggle_mode(self) -> dict[str, Any]:
        cur = self.config["window"].get("mode", "desktop")
        new_mode = "desktop" if cur == "topmost" else "topmost"
        self.config["window"]["mode"] = new_mode
        save_config(self.config)
        if self.hwnd:
            set_window_mode(self.hwnd, new_mode)
        return {"ok": True, "mode": new_mode}

    def toggle_theme(self) -> dict[str, Any]:
        cur = self.config["window"].get("theme", "dark")
        new_theme = "light" if cur == "dark" else "dark"
        return self.set_theme(new_theme)

    def set_theme(self, theme_name: str) -> dict[str, Any]:
        name = str(theme_name or "light").strip().lower()
        if name not in THEME_BG_COLORS:
            name = "light"
        self.config["window"]["theme"] = name
        save_config(self.config)
        return {"ok": True, "theme": name}

    def set_opacity(self, value: float) -> dict[str, Any]:
        val = max(0.20, min(1.0, float(value)))
        self.config["window"]["opacity"] = round(val, 2)
        save_config(self.config)
        if self.hwnd:
            set_window_opacity(self.hwnd, val)
        return {"ok": True, "opacity": self.config["window"]["opacity"]}

    def set_autostart_enabled(self, enabled: bool) -> dict[str, Any]:
        state = set_autostart(bool(enabled))
        return {"ok": True, "autostart": state}

    def save_settings(self, payload: dict[str, Any]) -> dict[str, Any]:
        """Validate Feishu credentials, save config.json, reload client & hotkey, and sync."""
        feishu_in = payload.get("feishu", {})
        test_cfg = json.loads(json.dumps(self.config))
        for key in ("app_id", "app_secret", "app_token", "table_id"):
            if key in feishu_in:
                test_cfg["feishu"][key] = str(feishu_in[key]).strip()

        if "hotkey" in payload:
            test_cfg["hotkey"] = str(payload["hotkey"]).strip() or "Alt+Q"
        if "sync_interval_seconds" in payload:
            try:
                sec = int(payload["sync_interval_seconds"])
                test_cfg["sync_interval_seconds"] = 0 if sec <= 0 else max(15, sec)
            except (TypeError, ValueError):
                pass

        feishu_vals = test_cfg["feishu"]
        if not (
            feishu_vals.get("app_id")
            and feishu_vals.get("app_secret")
            and feishu_vals.get("app_token")
        ):
            return {"ok": False, "error": "请填写 App ID、App Secret 以及多维表格链接（或 App Token）"}

        probe = FeishuBitableClient(test_cfg["feishu"])
        try:
            check = probe.test_connection()
        except FeishuAPIError as exc:
            return {"ok": False, "error": str(exc)}

        # Persist auto-resolved app_token and table_id (e.g. from a /wiki/ URL)
        test_cfg["feishu"]["app_token"] = check["app_token"]
        test_cfg["feishu"]["table_id"] = check["table_id"]

        self.config = test_cfg
        save_config(self.config)
        self._rebuild_client()
        self._start_hotkey()

        sync_res = self.sync_now()
        warning = None
        if check.get("missing_fields"):
            warning = f"连接成功，但表格缺少推荐字段：{', '.join(check['missing_fields'])}"

        return {
            "ok": True,
            "resolved": {
                "app_token": check["app_token"],
                "table_id": check["table_id"],
            },
            "warning": warning,
            "hotkey_error": self._hotkey_mgr.error if self._hotkey_mgr else None,
            "items": sync_res.get("items", self.store.items),
            "last_sync": sync_res.get("last_sync", self.store.last_sync),
            "sync_error": None if sync_res.get("ok") else sync_res.get("error"),
        }

    def save_geometry(self) -> dict[str, Any]:
        self._persist_window_geometry()
        return {"ok": True}

    def run(self) -> None:
        win_cfg = self.config["window"]
        width = int(win_cfg.get("default_width") or win_cfg.get("width") or 300)
        height = int(win_cfg.get("default_height") or win_cfg.get("height") or 240)
        x = win_cfg.get("x")
        y = win_cfg.get("y")
        if x is None or y is None:
            sw, _sh = get_screen_size()
            x = max(24, sw - width - 24)
            y = 28

        self.window = webview.create_window(
            title=WINDOW_TITLE,
            url=str(WEB_DIR / "index.html"),
            js_api=JsApi(self),
            x=int(x),
            y=int(y),
            width=width,
            height=height,
            min_size=(200, 190),
            frameless=True,
            easy_drag=False,
            resizable=True,
            on_top=(win_cfg.get("mode") == "topmost"),
            background_color=THEME_BG_COLORS.get(win_cfg.get("theme", "dark"), "#181b20"),
        )
        self.window.events.shown += self.on_window_shown
        self.window.events.closing += lambda: self._on_closing()
        webview.start(
            gui="edgechromium",
            http_server=True,
            icon=_ensure_app_ico(),
            debug=bool(os.environ.get("FEISHU_MEMO_DEBUG")),
        )

    def _on_closing(self) -> None:
        self._stop_event.set()
        self._persist_window_geometry()
        if self._hotkey_mgr:
            self._hotkey_mgr.stop()


class JsApi:
    """Clean JS-exposed facade so PyWebView only introspects intended RPC methods."""

    def __init__(self, app: MemoApp) -> None:
        self._app = app

    def get_initial_state(self) -> dict[str, Any]:
        return self._app.get_initial_state()

    def sync_now(self) -> dict[str, Any]:
        return self._app.sync_now()

    def sync_if_stale(self, min_age_seconds: float = 8.0) -> dict[str, Any]:
        return self._app.sync_if_stale(min_age_seconds=min_age_seconds)

    def add_memo(self, content: str, pinned: bool = False) -> dict[str, Any]:
        return self._app.add_memo(content, pinned=pinned)

    def toggle_status(self, record_id: str) -> dict[str, Any]:
        return self._app.toggle_status(record_id)

    def toggle_pin(self, record_id: str) -> dict[str, Any]:
        return self._app.toggle_pin(record_id)

    def edit_memo(self, record_id: str, content: str) -> dict[str, Any]:
        return self._app.edit_memo(record_id, content)

    def delete_memo(self, record_id: str) -> dict[str, Any]:
        return self._app.delete_memo(record_id)

    def clear_completed(self) -> dict[str, Any]:
        return self._app.clear_completed()

    def toggle_mode(self) -> dict[str, Any]:
        return self._app.toggle_mode()

    def toggle_theme(self) -> dict[str, Any]:
        return self._app.toggle_theme()

    def set_theme(self, theme_name: str) -> dict[str, Any]:
        return self._app.set_theme(theme_name)

    def set_opacity(self, value: float) -> dict[str, Any]:
        return self._app.set_opacity(value)

    def set_autostart_enabled(self, enabled: bool) -> dict[str, Any]:
        return self._app.set_autostart_enabled(enabled)

    def save_settings(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self._app.save_settings(payload)

    def dismiss_quick_focus(self) -> dict[str, Any]:
        return self._app.dismiss_quick_focus()

    def minimize_window(self) -> dict[str, Any]:
        return self._app.minimize_window()

    def quit_app(self) -> dict[str, Any]:
        return self._app.quit_app()

    def save_geometry(self) -> dict[str, Any]:
        return self._app.save_geometry()

    def start_drag(self) -> dict[str, Any]:
        return self._app.start_drag()

    def start_resize(self, edge: str) -> dict[str, Any]:
        return self._app.start_resize(edge)

    def reset_compact_size(self) -> dict[str, Any]:
        return self._app.reset_compact_size()

    def apply_window_size(
        self, width: int, height: int, save_as_default: bool = True
    ) -> dict[str, Any]:
        return self._app.apply_window_size(width, height, save_as_default=save_as_default)

    def set_current_as_default_size(self) -> dict[str, Any]:
        return self._app.set_current_as_default_size()


def main() -> None:
    set_app_user_model_id(APP_USER_MODEL_ID)
    # Single-instance guard: if already running, restore and focus the existing window
    existing_hwnd = find_window_by_title(WINDOW_TITLE)
    if existing_hwnd:
        bring_to_foreground(existing_hwnd, keep_topmost=False)
        return
    app = MemoApp()
    app.run()


if __name__ == "__main__":
    main()

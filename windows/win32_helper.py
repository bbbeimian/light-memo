"""Windows Win32 helpers: desktop sticker layer, topmost toggle, opacity, and global hotkey."""

from __future__ import annotations

import ctypes
import ctypes.wintypes as wt
import sys
import threading
from typing import Callable

IS_WINDOWS = sys.platform == "win32"

# Window styles & messages
GWL_EXSTYLE = -20
GWLP_HWNDPARENT = -8

WS_EX_TOOLWINDOW = 0x00000080
WS_EX_APPWINDOW = 0x00040000
WS_EX_LAYERED = 0x00080000

LWA_ALPHA = 0x00000002

HWND_TOP = 0
HWND_BOTTOM = 1
HWND_TOPMOST = -1
HWND_NOTOPMOST = -2

SWP_NOSIZE = 0x0001
SWP_NOMOVE = 0x0002
SWP_NOZORDER = 0x0004
SWP_NOACTIVATE = 0x0010
SWP_FRAMECHANGED = 0x0020
SWP_SHOWWINDOW = 0x0040

SW_HIDE = 0
SW_SHOW = 5
SW_MINIMIZE = 6
SW_RESTORE = 9

DWMWA_WINDOW_CORNER_PREFERENCE = 33
DWMWCP_ROUND = 2

WM_HOTKEY = 0x0312
WM_QUIT = 0x0012

MOD_ALT = 0x0001
MOD_CONTROL = 0x0002
MOD_SHIFT = 0x0004
MOD_WIN = 0x0008
MOD_NOREPEAT = 0x4000

VK_LBUTTON = 0x01
MONITOR_DEFAULTTONEAREST = 0x00000002

if IS_WINDOWS:
    # Use private WinDLL instances so setting argtypes never interferes with
    # pywebview's own calls on the global ctypes.windll.user32 singleton.
    user32 = ctypes.WinDLL("user32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    dwmapi = ctypes.WinDLL("dwmapi", use_last_error=True)
    shell32 = ctypes.WinDLL("shell32", use_last_error=True)

    _LONG_PTR = ctypes.c_ssize_t

    class MONITORINFO(ctypes.Structure):
        _fields_ = [
            ("cbSize", wt.DWORD),
            ("rcMonitor", wt.RECT),
            ("rcWork", wt.RECT),
            ("dwFlags", wt.DWORD),
        ]

    user32.GetWindowLongPtrW.argtypes = [wt.HWND, ctypes.c_int]
    user32.GetWindowLongPtrW.restype = _LONG_PTR
    user32.SetWindowLongPtrW.argtypes = [wt.HWND, ctypes.c_int, _LONG_PTR]
    user32.SetWindowLongPtrW.restype = _LONG_PTR
    user32.SetWindowPos.argtypes = [
        wt.HWND,
        wt.HWND,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        wt.UINT,
    ]
    user32.SetWindowPos.restype = wt.BOOL
    user32.SetLayeredWindowAttributes.argtypes = [wt.HWND, wt.COLORREF, wt.BYTE, wt.DWORD]
    user32.SetLayeredWindowAttributes.restype = wt.BOOL
    user32.GetCursorPos.argtypes = [ctypes.POINTER(wt.POINT)]
    user32.GetCursorPos.restype = wt.BOOL
    user32.GetAsyncKeyState.argtypes = [ctypes.c_int]
    user32.GetAsyncKeyState.restype = ctypes.c_short
    user32.MonitorFromPoint.argtypes = [wt.POINT, wt.DWORD]
    user32.MonitorFromPoint.restype = wt.HMONITOR
    user32.MonitorFromWindow.argtypes = [wt.HWND, wt.DWORD]
    user32.MonitorFromWindow.restype = wt.HMONITOR
    user32.GetMonitorInfoW.argtypes = [wt.HMONITOR, ctypes.POINTER(MONITORINFO)]
    user32.GetMonitorInfoW.restype = wt.BOOL
    try:
        user32.GetDpiForWindow.argtypes = [wt.HWND]
        user32.GetDpiForWindow.restype = wt.UINT
    except AttributeError:
        pass


def parse_hotkey(hotkey_str: str) -> tuple[int, int]:
    """Parse hotkey string like 'Alt+Q' or 'Ctrl+Alt+N' into (modifiers, vk)."""
    mods = MOD_NOREPEAT
    vk = 0
    tokens = [t.strip().upper() for t in hotkey_str.split("+") if t.strip()]
    special_vks = {
        "SPACE": 0x20,
        "ENTER": 0x0D,
        "TAB": 0x09,
        "ESC": 0x1B,
        "BACKSPACE": 0x08,
        "INSERT": 0x2D,
        "DELETE": 0x2E,
        "HOME": 0x24,
        "END": 0x23,
    }
    for i in range(1, 13):
        special_vks[f"F{i}"] = 0x6F + i

    for tok in tokens:
        if tok in ("ALT", "OPTION"):
            mods |= MOD_ALT
        elif tok in ("CTRL", "CONTROL"):
            mods |= MOD_CONTROL
        elif tok == "SHIFT":
            mods |= MOD_SHIFT
        elif tok in ("WIN", "META", "SUPER"):
            mods |= MOD_WIN
        elif tok in special_vks:
            vk = special_vks[tok]
        elif len(tok) == 1 and ("A" <= tok <= "Z" or "0" <= tok <= "9"):
            vk = ord(tok)
        else:
            raise ValueError(f"不支持的快捷键按键：{tok}")

    if vk == 0:
        raise ValueError(f"快捷键缺少主键：{hotkey_str}")
    if mods == MOD_NOREPEAT:
        raise ValueError("全局快捷键至少需要包含一个修饰键（Alt / Ctrl / Shift / Win）")
    return mods, vk


def find_window_by_title(title: str) -> int:
    if not IS_WINDOWS:
        return 0
    return int(user32.FindWindowW(None, title) or 0)


def _find_desktop_shell_owner() -> int:
    """Locate Progman or WorkerW hosting SHELLDLL_DefView (Win10 & Win11 24H2 safe)."""
    if not IS_WINDOWS:
        return 0
    progman = user32.FindWindowW("Progman", None)
    if progman:
        defview = user32.FindWindowExW(progman, 0, "SHELLDLL_DefView", None)
        if defview:
            return int(progman)

    found = [0]
    EnumWindowsProc = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)

    def _callback(hwnd: int, _lparam: int) -> bool:
        defview = user32.FindWindowExW(hwnd, 0, "SHELLDLL_DefView", None)
        if defview:
            found[0] = int(hwnd)
            return False
        return True

    user32.EnumWindows(EnumWindowsProc(_callback), 0)
    return found[0] or int(progman or 0)


def set_app_user_model_id(app_id: str) -> None:
    """Assign an explicit AppUserModelID so Windows groups taskbar icon cleanly under our app."""
    if not IS_WINDOWS or not app_id:
        return
    try:
        shell32.SetCurrentProcessExplicitAppUserModelID(ctypes.c_wchar_p(app_id))
    except Exception:
        pass


def apply_window_chrome(hwnd: int, opacity: float = 0.94) -> None:
    """Apply Win11 rounded corners and layered opacity while staying a standard taskbar window."""
    if not IS_WINDOWS or not hwnd:
        return
    try:
        set_window_opacity(hwnd, opacity)

        # Windows 11 native rounded corners (no-op on Win10)
        pref = ctypes.c_int(DWMWCP_ROUND)
        dwmapi.DwmSetWindowAttribute(
            wt.HWND(hwnd),
            ctypes.c_uint(DWMWA_WINDOW_CORNER_PREFERENCE),
            ctypes.byref(pref),
            ctypes.sizeof(pref),
        )
        user32.SetWindowPos(
            hwnd,
            0,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
        )
    except Exception:
        pass


def set_window_opacity(hwnd: int, opacity: float) -> None:
    if not IS_WINDOWS or not hwnd:
        return
    alpha = max(51, min(255, int(round(opacity * 255))))
    try:
        ex_style = user32.GetWindowLongPtrW(hwnd, GWL_EXSTYLE)
        if not (ex_style & WS_EX_LAYERED):
            user32.SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex_style | WS_EX_LAYERED)
        user32.SetLayeredWindowAttributes(hwnd, 0, alpha, LWA_ALPHA)
    except Exception:
        pass


def set_window_mode(hwnd: int, mode: str) -> None:
    """Switch between 'desktop' (pinned to desktop layer, survives Win+D) and 'topmost'."""
    if not IS_WINDOWS or not hwnd:
        return
    try:
        if mode == "topmost":
            user32.SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, 0)
            user32.SetWindowPos(
                hwnd,
                HWND_TOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            )
        else:
            owner = _find_desktop_shell_owner()
            if owner:
                user32.SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, owner)
            user32.SetWindowPos(
                hwnd,
                HWND_NOTOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            )
            user32.SetWindowPos(
                hwnd,
                HWND_BOTTOM,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            )
    except Exception:
        pass


def get_foreground_window() -> int:
    if not IS_WINDOWS:
        return 0
    return int(user32.GetForegroundWindow() or 0)


def minimize_window_native(hwnd: int) -> None:
    """Detach desktop owner first so standard taskbar minimize works cleanly."""
    if not IS_WINDOWS or not hwnd:
        return
    try:
        user32.SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, 0)
        user32.ShowWindow(hwnd, SW_MINIMIZE)
    except Exception:
        pass


def bring_to_foreground(hwnd: int, keep_topmost: bool = False) -> None:
    """Restore if minimized, detach desktop layer briefly, and focus window cleanly."""
    if not IS_WINDOWS or not hwnd:
        return
    try:
        user32.SetWindowLongPtrW(hwnd, GWLP_HWNDPARENT, 0)
        if user32.IsIconic(hwnd):
            user32.ShowWindow(hwnd, SW_RESTORE)
        else:
            user32.ShowWindow(hwnd, SW_SHOW)

        user32.SetWindowPos(
            hwnd,
            HWND_TOPMOST,
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
        )
        if not keep_topmost:
            user32.SetWindowPos(
                hwnd,
                HWND_NOTOPMOST,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW,
            )

        fg = user32.GetForegroundWindow()
        cur_tid = kernel32.GetCurrentThreadId()
        fg_tid = user32.GetWindowThreadProcessId(fg, None) if fg else 0
        target_tid = user32.GetWindowThreadProcessId(hwnd, None)

        attached_fg = False
        attached_target = False
        if fg_tid and fg_tid != cur_tid:
            attached_fg = bool(user32.AttachThreadInput(cur_tid, fg_tid, True))
        if target_tid and target_tid != cur_tid:
            attached_target = bool(user32.AttachThreadInput(cur_tid, target_tid, True))
        try:
            user32.BringWindowToTop(hwnd)
            user32.SetForegroundWindow(hwnd)
        finally:
            if attached_target:
                user32.AttachThreadInput(cur_tid, target_tid, False)
            if attached_fg:
                user32.AttachThreadInput(cur_tid, fg_tid, False)
    except Exception:
        pass


def restore_foreground_window(prev_hwnd: int) -> None:
    if not IS_WINDOWS or not prev_hwnd:
        return
    try:
        if user32.IsWindow(prev_hwnd):
            user32.SetForegroundWindow(prev_hwnd)
    except Exception:
        pass


def get_window_rect(hwnd: int) -> tuple[int, int, int, int] | None:
    """Return (x, y, width, height) of hwnd, or None if unavailable."""
    if not IS_WINDOWS or not hwnd:
        return None
    rect = wt.RECT()
    if user32.GetWindowRect(hwnd, ctypes.byref(rect)):
        return rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top
    return None


def get_screen_size() -> tuple[int, int]:
    if not IS_WINDOWS:
        return 1920, 1080
    return int(user32.GetSystemMetrics(0)), int(user32.GetSystemMetrics(1))


def get_window_dpi_scale(hwnd: int) -> float:
    if not IS_WINDOWS or not hwnd:
        return 1.0
    try:
        dpi = int(user32.GetDpiForWindow(hwnd))
        if dpi > 0:
            return dpi / 96.0
    except Exception:
        pass
    return 1.0


def get_work_area_for_point(x: int, y: int) -> tuple[int, int, int, int]:
    """Return (left, top, right, bottom) working area of the monitor containing (x, y)."""
    if not IS_WINDOWS:
        return 0, 0, 1920, 1040
    pt = wt.POINT(int(x), int(y))
    hmon = user32.MonitorFromPoint(pt, MONITOR_DEFAULTTONEAREST)
    if hmon:
        info = MONITORINFO()
        info.cbSize = ctypes.sizeof(MONITORINFO)
        if user32.GetMonitorInfoW(hmon, ctypes.byref(info)):
            r = info.rcWork
            return int(r.left), int(r.top), int(r.right), int(r.bottom)
    w, h = get_screen_size()
    return 0, 0, w, h


def get_work_area_for_window(hwnd: int) -> tuple[int, int, int, int]:
    """Return (left, top, right, bottom) working area of the monitor hosting hwnd."""
    if not IS_WINDOWS or not hwnd:
        return 0, 0, 1920, 1040
    hmon = user32.MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST)
    if hmon:
        info = MONITORINFO()
        info.cbSize = ctypes.sizeof(MONITORINFO)
        if user32.GetMonitorInfoW(hmon, ctypes.byref(info)):
            r = info.rcWork
            return int(r.left), int(r.top), int(r.right), int(r.bottom)
    w, h = get_screen_size()
    return 0, 0, w, h


def clamp_drag_rect(
    x: int,
    y: int,
    w: int,
    h: int,
    work_area: tuple[int, int, int, int],
) -> tuple[int, int, int, int]:
    """Clamp dragged window rect strictly inside work_area (never leaves screen)."""
    wl, wt_, wr, wb = work_area
    max_w = max(100, wr - wl)
    max_h = max(100, wb - wt_)
    cw = min(w, max_w)
    ch = min(h, max_h)
    cx = max(wl, min(x, wr - cw))
    cy = max(wt_, min(y, wb - ch))
    return cx, cy, cw, ch


def clamp_resize_rect(
    start_rect: tuple[int, int, int, int],
    dx: int,
    dy: int,
    edge: str,
    min_w: int,
    min_h: int,
    work_area: tuple[int, int, int, int],
) -> tuple[int, int, int, int]:
    """Compute resized (x, y, w, h) clamped to min size and work_area boundaries."""
    sx, sy, sw, sh = start_rect
    left, top, right, bottom = sx, sy, sx + sw, sy + sh
    wl, wt_, wr, wb = work_area

    if "w" in edge:
        left = min(right - min_w, max(wl, left + dx))
    if "e" in edge:
        right = max(left + min_w, min(wr, right + dx))
    if "n" in edge:
        top = min(bottom - min_h, max(wt_, top + dy))
    if "s" in edge:
        bottom = max(top + min_h, min(wb, bottom + dy))

    return left, top, right - left, bottom - top


def set_window_rect(hwnd: int, x: int, y: int, w: int, h: int) -> None:
    if not IS_WINDOWS or not hwnd:
        return
    try:
        user32.SetWindowPos(
            hwnd,
            0,
            int(x),
            int(y),
            int(w),
            int(h),
            SWP_NOZORDER | SWP_NOACTIVATE,
        )
    except Exception:
        pass


def clamp_window_to_screen(hwnd: int) -> None:
    """Ensure hwnd is completely inside its monitor's working area."""
    if not IS_WINDOWS or not hwnd:
        return
    rect = get_window_rect(hwnd)
    if not rect:
        return
    work = get_work_area_for_window(hwnd)
    cx, cy, cw, ch = clamp_drag_rect(*rect, work)
    if (cx, cy, cw, ch) != rect:
        set_window_rect(hwnd, cx, cy, cw, ch)


class WindowGeometryTracker:
    """Smooth 120Hz Win32 physical-pixel drag & 8-edge resize with hard screen clamping."""

    def __init__(self, min_logical_w: int = 200, min_logical_h: int = 190) -> None:
        self.min_logical_w = min_logical_w
        self.min_logical_h = min_logical_h
        self._lock = threading.Lock()
        self._active = False

    def _get_cursor(self) -> tuple[int, int] | None:
        pt = wt.POINT()
        if user32.GetCursorPos(ctypes.byref(pt)):
            return int(pt.x), int(pt.y)
        return None

    def _is_lbutton_down(self) -> bool:
        return bool(user32.GetAsyncKeyState(VK_LBUTTON) & 0x8000)

    def start_drag(self, hwnd: int, on_done: Callable[[], None] | None = None) -> None:
        if not IS_WINDOWS or not hwnd:
            return
        with self._lock:
            if self._active:
                return
            self._active = True
        threading.Thread(
            target=self._run_drag,
            args=(hwnd, on_done),
            name="WindowDrag",
            daemon=True,
        ).start()

    def start_resize(
        self,
        hwnd: int,
        edge: str,
        on_done: Callable[[], None] | None = None,
    ) -> None:
        if not IS_WINDOWS or not hwnd or not edge:
            return
        with self._lock:
            if self._active:
                return
            self._active = True
        threading.Thread(
            target=self._run_resize,
            args=(hwnd, edge, on_done),
            name="WindowResize",
            daemon=True,
        ).start()

    def _run_drag(self, hwnd: int, on_done: Callable[[], None] | None) -> None:
        import time

        try:
            start_cur = self._get_cursor()
            start_rect = get_window_rect(hwnd)
            if not start_cur or not start_rect:
                return
            sx, sy, sw, sh = start_rect
            last_rect = start_rect

            while self._is_lbutton_down():
                cur = self._get_cursor()
                if not cur:
                    break
                dx = cur[0] - start_cur[0]
                dy = cur[1] - start_cur[1]
                work = get_work_area_for_point(cur[0], cur[1])
                nx, ny, nw, nh = clamp_drag_rect(sx + dx, sy + dy, sw, sh, work)
                if (nx, ny, nw, nh) != last_rect:
                    set_window_rect(hwnd, nx, ny, nw, nh)
                    last_rect = (nx, ny, nw, nh)
                time.sleep(0.008)
        finally:
            with self._lock:
                self._active = False
            if on_done:
                try:
                    on_done()
                except Exception:
                    pass

    def _run_resize(
        self,
        hwnd: int,
        edge: str,
        on_done: Callable[[], None] | None,
    ) -> None:
        import time

        try:
            start_cur = self._get_cursor()
            start_rect = get_window_rect(hwnd)
            if not start_cur or not start_rect:
                return
            scale = get_window_dpi_scale(hwnd)
            min_w = int(round(self.min_logical_w * scale))
            min_h = int(round(self.min_logical_h * scale))
            work = get_work_area_for_window(hwnd)
            last_rect = start_rect

            while self._is_lbutton_down():
                cur = self._get_cursor()
                if not cur:
                    break
                dx = cur[0] - start_cur[0]
                dy = cur[1] - start_cur[1]
                nx, ny, nw, nh = clamp_resize_rect(
                    start_rect, dx, dy, edge, min_w, min_h, work
                )
                if (nx, ny, nw, nh) != last_rect:
                    set_window_rect(hwnd, nx, ny, nw, nh)
                    last_rect = (nx, ny, nw, nh)
                time.sleep(0.008)
        finally:
            with self._lock:
                self._active = False
            if on_done:
                try:
                    on_done()
                except Exception:
                    pass


class GlobalHotkeyManager:
    """Dedicated low-overhead Win32 RegisterHotKey listener thread."""

    def __init__(self, hotkey_str: str, callback: Callable[[], None]) -> None:
        self.hotkey_str = hotkey_str
        self.callback = callback
        self._thread: threading.Thread | None = None
        self._thread_id: int | None = None
        self._ready = threading.Event()
        self.registered = False
        self.error: str | None = None

    def start(self) -> bool:
        if not IS_WINDOWS:
            return False
        self.stop()
        self._ready.clear()
        self.registered = False
        self.error = None
        self._thread = threading.Thread(target=self._run, name="GlobalHotkey", daemon=True)
        self._thread.start()
        self._ready.wait(timeout=2.0)
        return self.registered

    def _run(self) -> None:
        self._thread_id = kernel32.GetCurrentThreadId()
        try:
            mods, vk = parse_hotkey(self.hotkey_str)
        except ValueError as exc:
            self.error = str(exc)
            self._ready.set()
            return

        if not user32.RegisterHotKey(None, 1, mods, vk):
            self.error = f"快捷键 {self.hotkey_str} 注册失败（可能被其他软件占用）"
            self._ready.set()
            return

        self.registered = True
        self._ready.set()
        msg = wt.MSG()
        try:
            while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
                if msg.message == WM_HOTKEY and msg.wParam == 1:
                    try:
                        self.callback()
                    except Exception:
                        pass
        finally:
            user32.UnregisterHotKey(None, 1)

    def stop(self) -> None:
        if IS_WINDOWS and self._thread_id and self._thread and self._thread.is_alive():
            try:
                user32.PostThreadMessageW(self._thread_id, WM_QUIT, 0, 0)
            except Exception:
                pass
            self._thread.join(timeout=1.5)
        self._thread = None
        self._thread_id = None
        self.registered = False

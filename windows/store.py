"""Local JSON cache and memo sorting helpers."""

from __future__ import annotations

import json
import os
import time
from pathlib import Path
from typing import Any

from windows.config import CACHE_PATH


def sort_items(items: list[dict[str, Any]], done_value: str = "已完成") -> list[dict[str, Any]]:
    """Sort memos: pinned todos -> normal todos (newest first) -> completed (newest first)."""
    return sorted(
        items,
        key=lambda item: (
            1 if item.get("status") == done_value else 0,
            0 if item.get("pinned") else 1,
            -int(item.get("created_at") or 0),
        ),
    )


class LocalMemoStore:
    """Thread-safe local JSON cache for instant startup and offline resilience."""

    def __init__(self, path: Path = CACHE_PATH) -> None:
        self.path = path
        self.items: list[dict[str, Any]] = []
        self.last_sync: int = 0
        self.load()

    def load(self) -> None:
        if not self.path.exists():
            self.items = []
            self.last_sync = 0
            return
        try:
            with self.path.open("r", encoding="utf-8") as f:
                payload = json.load(f)
            if isinstance(payload, dict):
                self.items = list(payload.get("items", []))
                self.last_sync = int(payload.get("last_sync", 0))
        except (OSError, json.JSONDecodeError, ValueError):
            self.items = []
            self.last_sync = 0

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(".json.tmp")
        with tmp.open("w", encoding="utf-8") as f:
            json.dump(
                {"items": self.items, "last_sync": self.last_sync},
                f,
                ensure_ascii=False,
                indent=2,
            )
        os.replace(tmp, self.path)

    def replace_all(self, items: list[dict[str, Any]], done_value: str = "已完成") -> list[dict[str, Any]]:
        self.items = sort_items(items, done_value=done_value)
        self.last_sync = int(time.time() * 1000)
        self.save()
        return self.items

    def upsert_item(self, item: dict[str, Any], done_value: str = "已完成") -> list[dict[str, Any]]:
        rid = item.get("record_id")
        replaced = False
        for idx, existing in enumerate(self.items):
            if existing.get("record_id") == rid:
                merged = dict(existing)
                merged.update(item)
                if not str(item.get("content") or "").strip() and existing.get("content"):
                    merged["content"] = existing["content"]
                if not item.get("created_at") and existing.get("created_at"):
                    merged["created_at"] = existing["created_at"]
                self.items[idx] = merged
                replaced = True
                break
        if not replaced:
            self.items.append(item)
        self.items = sort_items(self.items, done_value=done_value)
        self.save()
        return self.items

    def remove_ids(self, record_ids: set[str], done_value: str = "已完成") -> list[dict[str, Any]]:
        self.items = [it for it in self.items if it.get("record_id") not in record_ids]
        self.items = sort_items(self.items, done_value=done_value)
        self.save()
        return self.items

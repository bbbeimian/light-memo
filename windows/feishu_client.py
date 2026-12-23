"""Feishu Open Platform Bitable API client for lightweight memo sync."""

from __future__ import annotations

import re
import threading
import time
from typing import Any
from urllib.parse import parse_qs, urlparse

import requests

FEISHU_API_BASE = "https://open.feishu.cn/open-apis"
TOKEN_EXPIRED_CODES = {99991661, 99991663, 99991668}


def parse_feishu_target(raw_token_or_url: str, raw_table_id: str = "") -> tuple[str, str, bool]:
    """Parse a raw token or full Feishu /base/ or /wiki/ URL into (token, table_id, is_wiki)."""
    raw = str(raw_token_or_url or "").strip()
    table_id = str(raw_table_id or "").strip()
    is_wiki = False

    if raw.startswith("http://") or raw.startswith("https://"):
        parsed = urlparse(raw)
        qs = parse_qs(parsed.query)
        if not table_id and qs.get("table"):
            table_id = qs["table"][0].strip()

        m_wiki = re.search(r"/wiki/([A-Za-z0-9]+)", parsed.path)
        m_base = re.search(r"/base/([A-Za-z0-9]+)", parsed.path)
        if m_wiki:
            raw = m_wiki.group(1)
            is_wiki = True
        elif m_base:
            raw = m_base.group(1)
    elif raw.startswith("wiki/"):
        raw = raw.split("/", 1)[1].split("?", 1)[0].strip()
        is_wiki = True

    return raw, table_id, is_wiki


class FeishuAPIError(RuntimeError):
    """Raised when Feishu Open API returns an error or network failure."""

    def __init__(self, message: str, code: int | None = None) -> None:
        super().__init__(message)
        self.code = code


def extract_text(value: Any) -> str:
    """Extract plain string from Feishu text field (supports str or rich-text list)."""
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        parts: list[str] = []
        for seg in value:
            if isinstance(seg, dict):
                parts.append(str(seg.get("text", "")))
            else:
                parts.append(str(seg))
        return "".join(parts)
    return str(value)


class FeishuBitableClient:
    """Minimal, thread-safe client for Feishu Bitable CRUD + batch archive."""

    def __init__(self, feishu_cfg: dict[str, Any], timeout: float = 12.0) -> None:
        self.app_id: str = str(feishu_cfg.get("app_id", "")).strip()
        self.app_secret: str = str(feishu_cfg.get("app_secret", "")).strip()
        token, table_id, is_wiki = parse_feishu_target(
            feishu_cfg.get("app_token", ""),
            feishu_cfg.get("table_id", ""),
        )
        self.app_token: str = token
        self.table_id: str = table_id
        self.is_wiki_token: bool = is_wiki

        fields = feishu_cfg.get("fields", {})
        self.f_content: str = fields.get("content", "待办内容")
        self.f_status: str = fields.get("status", "状态")
        self.f_pinned: str = fields.get("pinned", "置顶")
        self.f_created_at: str = fields.get("created_at", "创建时间")

        statuses = feishu_cfg.get("status_values", {})
        self.s_todo: str = statuses.get("todo", "待办")
        self.s_done: str = statuses.get("done", "已完成")
        self.s_archived: str = statuses.get("archived", "已归档")

        self.timeout = timeout
        self._session = requests.Session()
        self._token_lock = threading.Lock()
        self._token: str | None = None
        self._token_expires_at: float = 0.0

    def _get_token(self, force_refresh: bool = False) -> str:
        with self._token_lock:
            now = time.time()
            if not force_refresh and self._token and now < self._token_expires_at:
                return self._token

            if not self.app_id or not self.app_secret:
                raise FeishuAPIError("尚未配置飞书 App ID 或 App Secret")

            url = f"{FEISHU_API_BASE}/auth/v3/tenant_access_token/internal"
            try:
                resp = self._session.post(
                    url,
                    json={"app_id": self.app_id, "app_secret": self.app_secret},
                    timeout=self.timeout,
                )
                data = resp.json()
            except requests.RequestException as exc:
                raise FeishuAPIError(f"连接飞书认证服务失败：{exc}") from exc
            except ValueError as exc:
                raise FeishuAPIError("飞书认证接口返回了非 JSON 内容") from exc

            if data.get("code") != 0:
                raise FeishuAPIError(
                    f"获取飞书 Token 失败（code={data.get('code')}）：{data.get('msg')}",
                    code=data.get("code"),
                )

            self._token = data["tenant_access_token"]
            expire = int(data.get("expire", 7200))
            self._token_expires_at = now + max(60, expire - 300)
            return self._token

    def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
        retry_on_expired: bool = True,
    ) -> dict[str, Any]:
        token = self._get_token()
        url = f"{FEISHU_API_BASE}{path}"
        headers = {
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json; charset=utf-8",
        }
        try:
            resp = self._session.request(
                method,
                url,
                headers=headers,
                params=params,
                json=json_body,
                timeout=self.timeout,
            )
            data = resp.json()
        except requests.RequestException as exc:
            raise FeishuAPIError(f"请求飞书接口失败：{exc}") from exc
        except ValueError as exc:
            raise FeishuAPIError(f"飞书返回异常响应（HTTP {resp.status_code}）") from exc

        code = data.get("code")
        if code in TOKEN_EXPIRED_CODES and retry_on_expired:
            self._get_token(force_refresh=True)
            return self._request(
                method,
                path,
                params=params,
                json_body=json_body,
                retry_on_expired=False,
            )

        if code != 0:
            raise FeishuAPIError(
                f"飞书接口报错（code={code}）：{data.get('msg')}",
                code=code,
            )
        return data.get("data") or {}

    def _record_to_item(
        self,
        rec: dict[str, Any],
        base: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        fields = rec.get("fields") or {}
        if self.f_content in fields:
            content = extract_text(fields.get(self.f_content)).strip()
        else:
            content = str((base or {}).get("content", "")).strip()

        if self.f_status in fields:
            raw_status = extract_text(fields.get(self.f_status)).strip()
            status = raw_status if raw_status else self.s_todo
        else:
            status = str((base or {}).get("status") or self.s_todo)

        if self.f_pinned in fields:
            pinned = bool(fields.get(self.f_pinned, False))
        else:
            pinned = bool((base or {}).get("pinned", False))

        created_raw = fields.get(self.f_created_at)
        if created_raw is None:
            created_raw = rec.get("created_time")
        if created_raw is None:
            created_raw = (base or {}).get("created_at", 0)
        try:
            created_at = int(created_raw)
        except (TypeError, ValueError):
            created_at = int((base or {}).get("created_at") or 0)

        return {
            "record_id": rec.get("record_id") or (base or {}).get("record_id", ""),
            "content": content,
            "status": status,
            "pinned": pinned,
            "created_at": created_at,
        }

    def resolve_bitable_target(self) -> tuple[str, str]:
        """Resolve /wiki/ node token -> real bitable app_token and auto-detect table_id if empty."""
        if not self.app_token:
            raise FeishuAPIError("尚未填写多维表格链接或 App Token")

        # Resolve wiki node token to underlying bitable app_token
        if self.is_wiki_token:
            node_data = self._request(
                "GET",
                "/wiki/v2/spaces/get_node",
                params={"token": self.app_token},
            )
            node = node_data.get("node") or {}
            obj_type = node.get("obj_type")
            obj_token = node.get("obj_token")
            if obj_type != "bitable" or not obj_token:
                raise FeishuAPIError(f"该知识库节点不是多维表格（obj_type={obj_type}）")
            self.app_token = obj_token
            self.is_wiki_token = False

        # Auto-detect first table_id if omitted
        if not self.table_id:
            tables_data = self._request(
                "GET",
                f"/bitable/v1/apps/{self.app_token}/tables",
                params={"page_size": 20},
            )
            items = tables_data.get("items") or []
            if not items:
                raise FeishuAPIError("该多维表格下未找到任何数据表")
            self.table_id = str(items[0].get("table_id", "")).strip()
            if not self.table_id:
                raise FeishuAPIError("无法自动获取数据表 table_id")

        return self.app_token, self.table_id

    def test_connection(self) -> dict[str, Any]:
        """Verify credentials, resolve wiki/table_id if needed, and check fields."""
        resolved_app_token, resolved_table_id = self.resolve_bitable_target()
        path = f"/bitable/v1/apps/{resolved_app_token}/tables/{resolved_table_id}/fields"
        data = self._request("GET", path, params={"page_size": 50})
        field_names = {item.get("field_name") for item in data.get("items", [])}
        required = {self.f_content, self.f_status, self.f_pinned}
        missing = sorted(required - field_names)
        return {
            "ok": True,
            "app_token": resolved_app_token,
            "table_id": resolved_table_id,
            "field_count": len(field_names),
            "missing_fields": missing,
        }

    def list_active_memos(self) -> list[dict[str, Any]]:
        """Fetch all non-archived memos from Feishu Bitable."""
        path = f"/bitable/v1/apps/{self.app_token}/tables/{self.table_id}/records"
        items: list[dict[str, Any]] = []
        page_token: str | None = None
        filter_expr = f'NOT(CurrentValue.[{self.f_status}]="{self.s_archived}")'

        while True:
            params: dict[str, Any] = {"page_size": 200, "filter": filter_expr}
            if page_token:
                params["page_token"] = page_token
            data = self._request("GET", path, params=params)
            for rec in data.get("items") or []:
                item = self._record_to_item(rec)
                if item["content"] and item["status"] != self.s_archived:
                    items.append(item)
            if not data.get("has_more"):
                break
            page_token = data.get("page_token")
            if not page_token:
                break

        return items

    def create_memo(self, content: str, pinned: bool = False) -> dict[str, Any]:
        """Create a new todo memo in Feishu Bitable."""
        text = content.strip()
        if not text:
            raise FeishuAPIError("待办内容不能为空")

        path = f"/bitable/v1/apps/{self.app_token}/tables/{self.table_id}/records"
        body = {
            "fields": {
                self.f_content: text,
                self.f_status: self.s_todo,
                self.f_pinned: bool(pinned),
            }
        }
        data = self._request("POST", path, json_body=body)
        record = data.get("record") or {}
        item = self._record_to_item(record)
        if not item["created_at"]:
            item["created_at"] = int(time.time() * 1000)
        return item

    def update_memo(
        self,
        record_id: str,
        *,
        content: str | None = None,
        status: str | None = None,
        pinned: bool | None = None,
        existing: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        """Update one or more fields of an existing memo.

        Feishu's PUT /records/{id} returns only the modified fields in `record.fields`,
        so we merge the partial response onto `existing` to avoid wiping untouched fields.
        """
        fields: dict[str, Any] = {}
        if content is not None:
            fields[self.f_content] = content.strip()
        if status is not None:
            fields[self.f_status] = status
        if pinned is not None:
            fields[self.f_pinned] = bool(pinned)
        if not fields:
            raise FeishuAPIError("没有需要更新的字段")

        path = f"/bitable/v1/apps/{self.app_token}/tables/{self.table_id}/records/{record_id}"
        data = self._request("PUT", path, json_body={"fields": fields})
        record = data.get("record") or {}
        merged_base = dict(existing or {})
        merged_base.setdefault("record_id", record_id)
        if content is not None:
            merged_base["content"] = content.strip()
        if status is not None:
            merged_base["status"] = status
        if pinned is not None:
            merged_base["pinned"] = bool(pinned)
        return self._record_to_item(record, base=merged_base)

    def archive_memos(self, record_ids: list[str]) -> int:
        """Batch-update completed memos to archived status (chunks of 500)."""
        if not record_ids:
            return 0
        path = f"/bitable/v1/apps/{self.app_token}/tables/{self.table_id}/records/batch_update"
        archived = 0
        for i in range(0, len(record_ids), 500):
            chunk = record_ids[i : i + 500]
            body = {
                "records": [
                    {"record_id": rid, "fields": {self.f_status: self.s_archived}}
                    for rid in chunk
                ]
            }
            self._request("POST", path, json_body=body)
            archived += len(chunk)
        return archived

    def delete_memo(self, record_id: str) -> None:
        """Permanently delete a single memo record."""
        path = f"/bitable/v1/apps/{self.app_token}/tables/{self.table_id}/records/{record_id}"
        self._request("DELETE", path)

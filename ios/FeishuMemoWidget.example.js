// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: blue; icon-glyph: check-square;

/**
 * 轻便签 · FeishuMemo v2 (iOS 桌面小组件 + 原生级 WebView 极简清单)
 *
 * 亮点：
 * - 秒开：打开瞬间先加载本地缓存（0 等待），后台静默同步飞书最新数据
 * - 丝滑：勾选/置顶/新增/清理均 0ms 乐观更新，后台通过原生 Request 队列写入飞书
 * - 顺手：底部固定拇指输入栏（回车直接连记多条）、点文字弹出底部编辑卡片
 * - 高颜值：桌面小组件采用 Apple 原生 SF Symbols 矢量图标 + 柔和渐变；应用内自动跟随 iOS 深浅色
 */

const CONFIG = {
  appId: "cli_xxxxxxxxxxxxxxxx",
  appSecret: "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  // 可直接粘贴 /wiki/ 或 /base/ 完整链接，或填解析后的 app_token
  appToken: "https://xxx.feishu.cn/wiki/xxxxxxxxxxxxxxxxxxxx",
  // 可留空，首次运行时会自动识别第一张数据表
  tableId: "",

  fields: {
    content: "待办内容",
    status: "状态",
    pinned: "置顶",
    createdAt: "创建时间",
  },
  statusValues: {
    todo: "待办",
    done: "已完成",
    archived: "已归档",
  },
  requestTimeoutSeconds: 8,
};

const API_BASE = "https://open.feishu.cn/open-apis";
const fm = FileManager.local();
const cacheDir = fm.joinPath(fm.documentsDirectory(), "feishu_memo_cache");
if (!fm.fileExists(cacheDir)) fm.createDirectory(cacheDir, true);
const CACHE_FILE = fm.joinPath(cacheDir, "items.json");
const TOKEN_FILE = fm.joinPath(cacheDir, "token.json");
const TARGET_FILE = fm.joinPath(cacheDir, "target.json");

let RESOLVED_TARGET = null;

// ================= 工具与本地缓存 =================

function isConfigured() {
  return (
    CONFIG.appId &&
    !CONFIG.appId.startsWith("cli_xxxx") &&
    CONFIG.appSecret &&
    !CONFIG.appSecret.startsWith("xxxx") &&
    CONFIG.appToken &&
    !CONFIG.appToken.startsWith("bascnxxxx")
  );
}

function readJson(path, fallback) {
  try {
    if (!fm.fileExists(path)) return fallback;
    return JSON.parse(fm.readString(path));
  } catch (_) {
    return fallback;
  }
}

function writeJson(path, obj) {
  try {
    fm.writeString(path, JSON.stringify(obj));
  } catch (_) {}
}

function loadLocalCache() {
  const data = readJson(CACHE_FILE, { items: [], lastSync: 0 });
  return {
    items: Array.isArray(data.items) ? sortItems(data.items) : [],
    lastSync: Number(data.lastSync || 0),
  };
}

function saveLocalCache(items, lastSync = Date.now()) {
  const sorted = sortItems(items);
  writeJson(CACHE_FILE, { items: sorted, lastSync });
  return sorted;
}

function extractText(val) {
  if (val == null) return "";
  if (typeof val === "string") return val;
  if (Array.isArray(val)) return val.map((s) => (s && s.text) || String(s || "")).join("");
  return String(val);
}

function sortItems(items) {
  return [...items].sort((a, b) => {
    const aDone = a.status === CONFIG.statusValues.done ? 1 : 0;
    const bDone = b.status === CONFIG.statusValues.done ? 1 : 0;
    if (aDone !== bDone) return aDone - bDone;
    const aPin = a.pinned ? 0 : 1;
    const bPin = b.pinned ? 0 : 1;
    if (aPin !== bPin) return aPin - bPin;
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
}

function parseFeishuTarget(rawToken, rawTableId) {
  let token = String(rawToken || "").trim();
  let tableId = String(rawTableId || "").trim();
  let isWiki = false;
  if (/^https?:\/\//i.test(token)) {
    const tblMatch = token.match(/[?&]table=([^&#]+)/);
    if (!tableId && tblMatch) tableId = decodeURIComponent(tblMatch[1]);
    const wikiMatch = token.match(/\/wiki\/([A-Za-z0-9]+)/);
    const baseMatch = token.match(/\/base\/([A-Za-z0-9]+)/);
    if (wikiMatch) {
      token = wikiMatch[1];
      isWiki = true;
    } else if (baseMatch) {
      token = baseMatch[1];
    }
  }
  return { token, tableId, isWiki };
}

// ================= 飞书 Open API 客户端 =================

async function getTenantToken(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh) {
    const cached = readJson(TOKEN_FILE, null);
    if (cached && cached.token && cached.expiresAt > now) {
      return cached.token;
    }
  }
  const req = new Request(`${API_BASE}/auth/v3/tenant_access_token/internal`);
  req.method = "POST";
  req.timeoutInterval = CONFIG.requestTimeoutSeconds;
  req.headers = { "Content-Type": "application/json; charset=utf-8" };
  req.body = JSON.stringify({
    app_id: CONFIG.appId.trim(),
    app_secret: CONFIG.appSecret.trim(),
  });
  const res = await req.loadJSON();
  if (res.code !== 0) {
    throw new Error(`飞书认证失败(${res.code}): ${res.msg}`);
  }
  const expiresAt = now + Math.max(60, (res.expire || 7200) - 300) * 1000;
  writeJson(TOKEN_FILE, { token: res.tenant_access_token, expiresAt });
  return res.tenant_access_token;
}

async function feishuRequest(method, path, body = null, retry = true) {
  const token = await getTenantToken(false);
  const req = new Request(`${API_BASE}${path}`);
  req.method = method;
  req.timeoutInterval = CONFIG.requestTimeoutSeconds;
  req.headers = {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json; charset=utf-8",
  };
  if (body !== null) {
    req.body = JSON.stringify(body);
  }
  const res = await req.loadJSON();
  if ([99991661, 99991663, 99991668].includes(res.code) && retry) {
    await getTenantToken(true);
    return feishuRequest(method, path, body, false);
  }
  if (res.code !== 0) {
    throw new Error(`飞书接口报错(${res.code}): ${res.msg}`);
  }
  return res.data || {};
}

function recordToItem(rec) {
  const f = rec.fields || {};
  const content = extractText(f[CONFIG.fields.content]).trim();
  const rawStatus = extractText(f[CONFIG.fields.status]).trim();
  return {
    recordId: rec.record_id,
    content,
    status: rawStatus || CONFIG.statusValues.todo,
    pinned: Boolean(f[CONFIG.fields.pinned]),
    createdAt: Number(f[CONFIG.fields.createdAt] || rec.created_time || Date.now()),
  };
}

async function getResolvedTarget() {
  if (RESOLVED_TARGET) return RESOLVED_TARGET;
  const parsed = parseFeishuTarget(CONFIG.appToken, CONFIG.tableId);
  const key = `${parsed.token}|${parsed.tableId}|${parsed.isWiki}`;
  const cached = readJson(TARGET_FILE, null);
  if (cached && cached.key === key && cached.appToken && cached.tableId) {
    RESOLVED_TARGET = { appToken: cached.appToken, tableId: cached.tableId };
    return RESOLVED_TARGET;
  }

  let appToken = parsed.token;
  let tableId = parsed.tableId;

  if (parsed.isWiki) {
    const nodeData = await feishuRequest(
      "GET",
      `/wiki/v2/spaces/get_node?token=${encodeURIComponent(appToken)}`
    );
    const node = nodeData.node || {};
    if (node.obj_type !== "bitable" || !node.obj_token) {
      throw new Error(`该知识库节点不是多维表格(${node.obj_type})`);
    }
    appToken = node.obj_token;
  }

  if (!tableId) {
    const tablesData = await feishuRequest(
      "GET",
      `/bitable/v1/apps/${appToken}/tables?page_size=20`
    );
    const first = (tablesData.items || [])[0];
    if (!first || !first.table_id) {
      throw new Error("无法自动识别数据表 table_id");
    }
    tableId = first.table_id;
  }

  RESOLVED_TARGET = { appToken, tableId };
  writeJson(TARGET_FILE, { key, appToken, tableId });
  return RESOLVED_TARGET;
}

async function fetchActiveMemos() {
  const { appToken, tableId } = await getResolvedTarget();
  const filter = encodeURIComponent(
    `NOT(CurrentValue.[${CONFIG.fields.status}]="${CONFIG.statusValues.archived}")`
  );
  let pageToken = "";
  const items = [];
  while (true) {
    let url = `/bitable/v1/apps/${appToken}/tables/${tableId}/records?page_size=200&filter=${filter}`;
    if (pageToken) url += `&page_token=${encodeURIComponent(pageToken)}`;
    const data = await feishuRequest("GET", url);
    for (const rec of data.items || []) {
      const it = recordToItem(rec);
      if (it.content && it.status !== CONFIG.statusValues.archived) {
        items.push(it);
      }
    }
    if (!data.has_more || !data.page_token) break;
    pageToken = data.page_token;
  }
  return saveLocalCache(items, Date.now());
}

async function createMemo(content, pinned = false) {
  const { appToken, tableId } = await getResolvedTarget();
  const data = await feishuRequest(
    "POST",
    `/bitable/v1/apps/${appToken}/tables/${tableId}/records`,
    {
      fields: {
        [CONFIG.fields.content]: content.trim(),
        [CONFIG.fields.status]: CONFIG.statusValues.todo,
        [CONFIG.fields.pinned]: Boolean(pinned),
      },
    }
  );
  const item = recordToItem(data.record || {});
  const cache = loadLocalCache();
  const next = [item, ...cache.items.filter((x) => x.recordId !== item.recordId)];
  saveLocalCache(next, Date.now());
  return item;
}

async function updateMemo(recordId, fields) {
  const { appToken, tableId } = await getResolvedTarget();
  const data = await feishuRequest(
    "PUT",
    `/bitable/v1/apps/${appToken}/tables/${tableId}/records/${recordId}`,
    { fields }
  );
  // 飞书 PUT 接口仅回传本次更新的字段，需要与本地缓存合并以保留未改动字段
  const rec = data.record || {};
  const rf = rec.fields || {};
  const cache = loadLocalCache();
  const prev = cache.items.find((x) => x.recordId === recordId) || {};
  const hasField = (obj, k) => Object.prototype.hasOwnProperty.call(obj, k);
  const item = {
    recordId: rec.record_id || recordId,
    content: hasField(rf, CONFIG.fields.content)
      ? extractText(rf[CONFIG.fields.content]).trim()
      : hasField(fields, CONFIG.fields.content)
      ? String(fields[CONFIG.fields.content] || "").trim()
      : prev.content || "",
    status: hasField(rf, CONFIG.fields.status)
      ? extractText(rf[CONFIG.fields.status]).trim() || CONFIG.statusValues.todo
      : hasField(fields, CONFIG.fields.status)
      ? String(fields[CONFIG.fields.status] || CONFIG.statusValues.todo)
      : prev.status || CONFIG.statusValues.todo,
    pinned: hasField(rf, CONFIG.fields.pinned)
      ? Boolean(rf[CONFIG.fields.pinned])
      : hasField(fields, CONFIG.fields.pinned)
      ? Boolean(fields[CONFIG.fields.pinned])
      : Boolean(prev.pinned),
    createdAt: Number(
      rf[CONFIG.fields.createdAt] || rec.created_time || prev.createdAt || Date.now()
    ),
  };
  const next = cache.items.map((x) => (x.recordId === recordId ? item : x));
  saveLocalCache(next, Date.now());
  return item;
}

async function deleteMemo(recordId) {
  const { appToken, tableId } = await getResolvedTarget();
  await feishuRequest(
    "DELETE",
    `/bitable/v1/apps/${appToken}/tables/${tableId}/records/${recordId}`
  );
  const cache = loadLocalCache();
  const next = cache.items.filter((x) => x.recordId !== recordId);
  saveLocalCache(next, Date.now());
}

async function archiveCompleted(recordIds) {
  if (!recordIds || recordIds.length === 0) return 0;
  const { appToken, tableId } = await getResolvedTarget();
  for (let i = 0; i < recordIds.length; i += 500) {
    const chunk = recordIds.slice(i, i + 500);
    await feishuRequest(
      "POST",
      `/bitable/v1/apps/${appToken}/tables/${tableId}/records/batch_update`,
      {
        records: chunk.map((id) => ({
          record_id: id,
          fields: { [CONFIG.fields.status]: CONFIG.statusValues.archived },
        })),
      }
    );
  }
  const idSet = new Set(recordIds);
  const cache = loadLocalCache();
  saveLocalCache(
    cache.items.filter((x) => !idSet.has(x.recordId)),
    Date.now()
  );
  return recordIds.length;
}

// ================= 高颜值 iOS 桌面小组件 (SF Symbols) =================

function addSfIcon(stack, symbolName, size, color) {
  const sym = SFSymbol.named(symbolName);
  if (!sym) return null;
  sym.applyFont(Font.mediumSystemFont(size));
  const img = stack.addImage(sym.image);
  img.imageSize = new Size(size, size);
  img.tintColor = color;
  return img;
}

function buildWidget(items, lastSync, errorMsg = null) {
  const widget = new ListWidget();
  const family = config.widgetFamily || "medium";
  const isSmall = family === "small";
  const isLarge = family === "large";

  // 柔和双色渐变底（自适应深浅色）
  const grad = new LinearGradient();
  grad.locations = [0, 1];
  grad.colors = [
    Color.dynamic(new Color("#FDFBF7"), new Color("#191D26")),
    Color.dynamic(new Color("#F4F0E6"), new Color("#12151C")),
  ];
  widget.backgroundGradient = grad;
  widget.setPadding(isSmall ? 12 : 14, isSmall ? 12 : 16, isSmall ? 10 : 12, isSmall ? 12 : 16);
  widget.refreshAfterDate = new Date(Date.now() + 15 * 60 * 1000);

  const textColor = Color.dynamic(new Color("#1D222B"), new Color("#F2F4F8"));
  const subColor = Color.dynamic(new Color("#868E9B"), new Color("#7E8796"));
  const accentColor = Color.dynamic(new Color("#2563EB"), new Color("#60A5FA"));
  const accentSoft = Color.dynamic(new Color("#2563EB", 0.12), new Color("#60A5FA", 0.18));
  const pinColor = Color.dynamic(new Color("#D97706"), new Color("#FBBF24"));
  const doneColor = Color.dynamic(new Color("#9CA3AF"), new Color("#5B6372"));
  const dividerColor = Color.dynamic(new Color("#1D222B", 0.08), new Color("#FFFFFF", 0.09));

  const todos = items.filter((it) => it.status !== CONFIG.statusValues.done);
  const dones = items.filter((it) => it.status === CONFIG.statusValues.done);

  // Header
  const header = widget.addStack();
  header.layoutHorizontally();
  header.centerAlignContent();

  addSfIcon(header, "checklist", isSmall ? 13 : 15, accentColor);
  header.addSpacer(5);

  const titleTxt = header.addText("轻便签");
  titleTxt.font = Font.semiboldSystemFont(isSmall ? 13 : 15);
  titleTxt.textColor = textColor;

  if (!isSmall) {
    header.addSpacer(6);
    const badge = header.addStack();
    badge.backgroundColor = accentSoft;
    badge.cornerRadius = 8;
    badge.setPadding(2, 7, 2, 7);
    const badgeTxt = badge.addText(`${todos.length}`);
    badgeTxt.font = Font.semiboldSystemFont(11);
    badgeTxt.textColor = accentColor;
  }

  header.addSpacer();

  // "+" 快捷新增胶囊按钮（点击直接弹出 iOS 原生输入框）
  const addBtn = header.addStack();
  addBtn.layoutHorizontally();
  addBtn.centerAlignContent();
  addBtn.backgroundColor = accentColor;
  addBtn.cornerRadius = 12;
  addBtn.setPadding(isSmall ? 3 : 4, isSmall ? 7 : 9, isSmall ? 3 : 4, isSmall ? 7 : 10);
  addBtn.url = `${URLScheme.forRunningScript()}?action=add`;
  addSfIcon(addBtn, "plus", isSmall ? 11 : 12, Color.white());
  if (!isSmall) {
    addBtn.addSpacer(3);
    const addLabel = addBtn.addText("记一条");
    addLabel.font = Font.semiboldSystemFont(11);
    addLabel.textColor = Color.white();
  }

  widget.addSpacer(isSmall ? 7 : 9);

  // 细分割线
  const line = widget.addStack();
  line.backgroundColor = dividerColor;
  line.size = new Size(0, 1);

  widget.addSpacer(isSmall ? 7 : 9);

  if (errorMsg) {
    const errRow = widget.addStack();
    errRow.layoutHorizontally();
    errRow.centerAlignContent();
    addSfIcon(errRow, "exclamationmark.triangle.fill", 13, new Color("#EF4444"));
    errRow.addSpacer(6);
    const errTxt = errRow.addText(errorMsg);
    errTxt.font = Font.systemFont(12);
    errTxt.textColor = new Color("#EF4444");
    widget.addSpacer();
    return widget;
  }

  const maxLines = isSmall ? 4 : isLarge ? 10 : 4;
  const visible = [...todos, ...dones].slice(0, maxLines);

  if (visible.length === 0) {
    widget.addSpacer();
    const emptyBox = widget.addStack();
    emptyBox.layoutHorizontally();
    emptyBox.centerAlignContent();
    emptyBox.addSpacer();
    addSfIcon(emptyBox, "checkmark.seal.fill", 16, new Color("#10B981"));
    emptyBox.addSpacer(6);
    const emptyTxt = emptyBox.addText("清空了，此刻很轻松");
    emptyTxt.font = Font.mediumSystemFont(isSmall ? 12 : 13.5);
    emptyTxt.textColor = subColor;
    emptyBox.addSpacer();
    widget.addSpacer();
  } else {
    for (let i = 0; i < visible.length; i++) {
      const item = visible[i];
      const isDone = item.status === CONFIG.statusValues.done;
      const row = widget.addStack();
      row.layoutHorizontally();
      row.centerAlignContent();

      if (isDone) {
        addSfIcon(row, "checkmark.circle.fill", 13, doneColor);
      } else if (item.pinned) {
        addSfIcon(row, "star.circle.fill", 13, pinColor);
      } else {
        addSfIcon(row, "circle", 13, accentColor);
      }
      row.addSpacer(7);

      const label = row.addText(item.content);
      label.font = item.pinned && !isDone
        ? Font.mediumSystemFont(isSmall ? 12 : 13.5)
        : Font.regularSystemFont(isSmall ? 12 : 13.5);
      label.textColor = isDone ? doneColor : textColor;
      label.lineLimit = isSmall && visible.length <= 3 ? 2 : 1;

      if (i < visible.length - 1) {
        widget.addSpacer(isLarge ? 7 : 6);
      }
    }
    widget.addSpacer();
  }

  // Footer
  const footer = widget.addStack();
  footer.layoutHorizontally();
  footer.centerAlignContent();

  const t = lastSync ? new Date(lastSync) : new Date();
  const hh = String(t.getHours()).padStart(2, "0");
  const mm = String(t.getMinutes()).padStart(2, "0");
  const syncTxt = footer.addText(`${hh}:${mm} 已同步`);
  syncTxt.font = Font.regularSystemFont(10);
  syncTxt.textColor = subColor;

  if (items.length > maxLines) {
    footer.addSpacer();
    const moreTxt = footer.addText(`+${items.length - maxLines} 条`);
    moreTxt.font = Font.mediumSystemFont(10);
    moreTxt.textColor = accentColor;
  }

  return widget;
}

// ================= 快速录入弹窗（小组件「+」按钮专用） =================

async function promptQuickAdd() {
  const alert = new Alert();
  alert.title = "记一条轻便签";
  alert.addTextField("计划、待办或随手灵感…");
  alert.addAction("保存");
  alert.addAction("保存并置顶 ★");
  alert.addCancelAction("取消");
  const idx = await alert.presentAlert();
  if (idx === -1) return false;
  const text = (alert.textFieldValue(0) || "").trim();
  if (!text) return false;
  await createMemo(text, idx === 1);
  return true;
}

// ================= 原生级 WebView 极简管理界面 =================

function buildWebAppHtml(initialState) {
  const safeJson = JSON.stringify(initialState).replace(/</g, "\\u003c");
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover" />
<title>轻便签</title>
<style>
  :root {
    --bg: #F6F4EE;
    --card: #FFFFFF;
    --card-pressed: #F0EDE5;
    --text: #1B2028;
    --muted: #7C8492;
    --done: #A0A7B4;
    --border: rgba(27, 32, 40, 0.07);
    --accent: #2563EB;
    --accent-soft: rgba(37, 99, 235, 0.11);
    --pin: #D97706;
    --pin-soft: rgba(217, 119, 6, 0.11);
    --danger: #DC2626;
    --ok: #10B981;
    --header-bg: rgba(246, 244, 238, 0.86);
    --input-bg: #FFFFFF;
    --shadow: 0 2px 10px rgba(27, 32, 40, 0.05);
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #11141B;
      --card: #1B202B;
      --card-pressed: #232A38;
      --text: #F2F4F8;
      --muted: #8690A2;
      --done: #5C6575;
      --border: rgba(255, 255, 255, 0.08);
      --accent: #60A5FA;
      --accent-soft: rgba(96, 165, 250, 0.16);
      --pin: #FBBF24;
      --pin-soft: rgba(251, 191, 36, 0.14);
      --danger: #F87171;
      --ok: #34D399;
      --header-bg: rgba(17, 20, 27, 0.86);
      --input-bg: #1E2430;
      --shadow: 0 4px 16px rgba(0, 0, 0, 0.28);
    }
  }
  * { box-sizing: border-box; margin: 0; padding: 0; -webkit-tap-highlight-color: transparent; }
  html, body {
    height: 100%;
    background: var(--bg);
    color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", sans-serif;
    font-size: 15px;
    overscroll-behavior: none;
  }
  .app {
    display: flex;
    flex-direction: column;
    height: 100vh;
    height: 100dvh;
  }
  /* 顶栏 */
  .topbar {
    position: sticky;
    top: 0;
    z-index: 20;
    padding: calc(12px + env(safe-area-inset-top)) 16px 12px;
    background: var(--header-bg);
    -webkit-backdrop-filter: blur(18px);
    backdrop-filter: blur(18px);
    border-bottom: 1px solid var(--border);
    display: flex;
    align-items: center;
    justify-content: space-between;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .dot {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--ok);
    transition: background 0.25s;
  }
  .dot.syncing { background: var(--accent); animation: pulse 1s infinite; }
  .dot.error { background: var(--danger); }
  @keyframes pulse { 0%,100% { opacity: 1; } 50% { opacity: 0.3; } }
  .title {
    font-size: 19px;
    font-weight: 700;
    letter-spacing: -0.2px;
    line-height: 1.2;
    display: inline-flex;
    align-items: center;
    transform: translateY(-0.5px);
  }
  .pill {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 20px;
    min-width: 20px;
    padding: 0 6.5px;
    border-radius: 999px;
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
    font-size: 12px;
    font-weight: 600;
    line-height: 20px;
    font-variant-numeric: tabular-nums;
    background: var(--accent-soft);
    color: var(--accent);
    flex-shrink: 0;
  }
  .pill-sm {
    height: 18px;
    min-width: 18px;
    padding: 0 5.5px;
    font-size: 11px;
    line-height: 18px;
  }
  .pill-muted {
    background: var(--border);
    color: var(--muted);
  }
  .top-actions { display: flex; align-items: center; gap: 8px; }
  .chip-btn {
    border: 1px solid var(--border);
    height: 34px;
    padding: 0 8px 0 12px;
    border-radius: 999px;
    background: var(--card);
    color: var(--text);
    font-size: 13px;
    font-weight: 600;
    line-height: 1.2;
    box-shadow: var(--shadow);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    cursor: pointer;
  }
  .chip-btn .chip-label {
    display: inline-flex;
    align-items: center;
    line-height: 1.2;
    transform: translateY(-0.2px);
  }
  .chip-btn:active { transform: scale(0.95); background: var(--card-pressed); }
  .sheet-close {
    border: none;
    height: 30px;
    padding: 0 12px;
    border-radius: 999px;
    background: var(--bg);
    color: var(--muted);
    font-size: 12.5px;
    font-weight: 600;
    line-height: 1.2;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }
  .icon-btn {
    width: 34px;
    height: 34px;
    border-radius: 50%;
    border: 1px solid var(--border);
    background: var(--card);
    color: var(--muted);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-shadow: var(--shadow);
    cursor: pointer;
  }
  .icon-btn svg { width: 17px; height: 17px; display: block; }
  .icon-btn:active { transform: scale(0.93); background: var(--card-pressed); }
  .icon-btn.spinning svg { animation: spin 0.9s linear infinite; }
  @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
  .hidden { display: none !important; }

  /* 列表区 */
  .list-wrap {
    flex: 1;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    padding: 12px 16px 20px;
  }
  .sync-sub {
    font-size: 11.5px;
    color: var(--muted);
    padding: 0 2px 10px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    line-height: 1;
  }
  .card-group {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .memo-card {
    background: var(--card);
    border-radius: 14px;
    box-shadow: var(--shadow);
    border: 1px solid var(--border);
    display: flex;
    align-items: center;
    min-height: 52px;
    padding: 4px 6px 4px 4px;
    transition: transform 0.14s ease, opacity 0.2s ease, background 0.14s ease;
  }
  .memo-card:active { background: var(--card-pressed); }
  .memo-card.pinned:not(.done) {
    border-color: rgba(217, 119, 6, 0.28);
    background: linear-gradient(90deg, var(--pin-soft) 0%, var(--card) 26%);
  }
  .memo-card.done { opacity: 0.72; }

  /* 44px 触控复选框 */
  .check-hit {
    width: 44px;
    height: 44px;
    border: none;
    background: transparent;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    cursor: pointer;
  }
  .check-circle {
    width: 22px;
    height: 22px;
    border-radius: 50%;
    border: 2px solid var(--accent);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: #FFF;
    font-size: 12px;
    font-weight: 700;
    transition: all 0.18s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .check-circle svg {
    width: 12px;
    height: 12px;
    display: block;
  }
  .memo-card.pinned:not(.done) .check-circle { border-color: var(--pin); }
  .memo-card.done .check-circle {
    border-color: var(--accent);
    background: var(--accent);
    transform: scale(0.95);
  }

  .memo-body {
    flex: 1;
    min-width: 0;
    padding: 10px 4px;
    line-height: 1.42;
    word-break: break-word;
    font-size: 15.5px;
  }
  .memo-card.done .memo-body {
    color: var(--done);
    text-decoration: line-through;
  }
  .pin-hit {
    width: 38px;
    height: 42px;
    border: none;
    background: transparent;
    color: var(--muted);
    font-size: 16px;
    opacity: 0.42;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    cursor: pointer;
  }
  .pin-hit.active { color: var(--pin); opacity: 1; }

  .sec-label {
    margin: 18px 2px 10px;
    font-size: 12px;
    font-weight: 600;
    line-height: 1.2;
    color: var(--muted);
    display: flex;
    align-items: center;
    gap: 6px;
  }
  .sec-label .sec-title {
    display: inline-flex;
    align-items: center;
    line-height: 1.2;
    transform: translateY(-0.35px);
  }
  .sec-label::after {
    content: "";
    flex: 1;
    height: 1px;
    background: var(--border);
    margin-left: 2px;
  }

  .empty {
    margin-top: 64px;
    text-align: center;
    color: var(--muted);
  }
  .empty-badge {
    width: 52px;
    height: 52px;
    border-radius: 50%;
    background: var(--accent-soft);
    color: var(--accent);
    font-size: 24px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    margin-bottom: 12px;
  }
  .empty p { font-size: 14px; }

  /* 底部单手输入栏 */
  .composer {
    padding: 10px 16px calc(10px + env(safe-area-inset-bottom));
    background: var(--header-bg);
    -webkit-backdrop-filter: blur(18px);
    backdrop-filter: blur(18px);
    border-top: 1px solid var(--border);
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .composer input {
    flex: 1;
    min-width: 0;
    height: 42px;
    border-radius: 21px;
    border: 1px solid var(--border);
    background: var(--input-bg);
    color: var(--text);
    padding: 0 16px;
    font-size: 15px;
    outline: none;
    box-shadow: var(--shadow);
  }
  .composer input:focus { border-color: var(--accent); }
  .send-btn {
    width: 42px;
    height: 42px;
    border-radius: 50%;
    border: none;
    background: var(--accent);
    color: #FFF;
    font-size: 21px;
    font-weight: 500;
    line-height: 1;
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
  }
  .send-btn:active { transform: scale(0.92); }

  /* 底部编辑抽屉 */
  .sheet-mask {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.42);
    z-index: 40;
    display: flex;
    align-items: flex-end;
    justify-content: center;
  }
  .sheet {
    width: 100%;
    background: var(--card);
    border-radius: 20px 20px 0 0;
    padding: 16px 16px calc(18px + env(safe-area-inset-bottom));
    box-shadow: 0 -8px 30px rgba(0, 0, 0, 0.2);
  }
  .sheet-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 12px;
    font-weight: 700;
    font-size: 16px;
  }
  .sheet textarea {
    width: 100%;
    min-height: 78px;
    border-radius: 12px;
    border: 1px solid var(--border);
    background: var(--bg);
    color: var(--text);
    padding: 11px 12px;
    font-size: 15px;
    font-family: inherit;
    outline: none;
    resize: none;
  }
  .sheet textarea:focus { border-color: var(--accent); }
  .sheet-btns {
    margin-top: 12px;
    display: grid;
    grid-template-columns: 1fr 1fr 1.3fr;
    gap: 8px;
  }
  .sbtn {
    height: 40px;
    border-radius: 11px;
    border: none;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
  }
  .sbtn-del { background: rgba(220, 38, 38, 0.12); color: var(--danger); }
  .sbtn-pin { background: var(--pin-soft); color: var(--pin); }
  .sbtn-save { background: var(--accent); color: #FFF; }

  .toast {
    position: fixed;
    left: 50%;
    bottom: calc(74px + env(safe-area-inset-bottom));
    transform: translateX(-50%);
    padding: 8px 14px;
    border-radius: 999px;
    background: rgba(20, 24, 32, 0.9);
    color: #FFF;
    font-size: 13px;
    z-index: 60;
    max-width: 86%;
    text-align: center;
  }
</style>
</head>
<body>
<div class="app">
  <header class="topbar">
    <div class="brand">
      <span class="dot syncing" id="syncDot"></span>
      <span class="title">轻便签</span>
      <span class="pill" id="todoPill">0</span>
    </div>
    <div class="top-actions">
      <button class="chip-btn hidden" id="clearBtn">
        <span class="chip-label">清理</span>
        <span class="pill pill-sm" id="donePill">0</span>
      </button>
      <button class="icon-btn" id="refreshBtn" aria-label="同步">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
          <path d="M3 3v5h5" />
          <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
          <path d="M16 16h5v5" />
        </svg>
      </button>
    </div>
  </header>

  <main class="list-wrap">
    <div class="sync-sub">
      <span id="syncText">正在后台同步飞书…</span>
      <span>点文字可编辑</span>
    </div>
    <div class="card-group" id="todoGroup"></div>
    <div class="sec-label hidden" id="doneHeader">
      <span class="sec-title">已完成</span>
      <span class="pill pill-sm pill-muted" id="doneSecCount">0</span>
    </div>
    <div class="card-group" id="doneGroup"></div>
    <div class="empty hidden" id="emptyBox">
      <div class="empty-badge">✓</div>
      <p>清空了，此刻很轻松</p>
    </div>
  </main>

  <footer class="composer">
    <input id="newInput" type="text" placeholder="随手记一条…" enterkeyhint="send" autocomplete="off" />
    <button class="send-btn" id="sendBtn" aria-label="添加">＋</button>
  </footer>
</div>

<div class="sheet-mask hidden" id="editMask">
  <div class="sheet">
    <div class="sheet-head">
      <span>编辑便签</span>
      <button class="sheet-close" id="closeSheetBtn">关闭</button>
    </div>
    <textarea id="editArea" placeholder="输入内容…"></textarea>
    <div class="sheet-btns">
      <button class="sbtn sbtn-del" id="sheetDelBtn">彻底删除</button>
      <button class="sbtn sbtn-pin" id="sheetPinBtn">置顶</button>
      <button class="sbtn sbtn-save" id="sheetSaveBtn">保存修改</button>
    </div>
  </div>
</div>

<div class="toast hidden" id="toast"></div>

<script>
(function () {
  var INITIAL = /*__INITIAL_STATE__*/;
  var DONE_VAL = INITIAL.doneValue || "已完成";
  var TODO_VAL = INITIAL.todoValue || "待办";

  var state = {
    items: INITIAL.items || [],
    lastSync: INITIAL.lastSync || 0,
    editingId: null,
    pendingMutations: 0
  };

  // ---- JS <-> Scriptable 原生无 CORS RPC 桥 ----
  var rpcSeq = 0;
  var rpcQueue = [];
  var rpcPending = {};
  var rpcNotifying = false;

  window.__popRpcQueue = function () {
    var batch = rpcQueue.splice(0, rpcQueue.length);
    rpcNotifying = false;
    return JSON.stringify(batch);
  };

  window.__rpcResolve = function (id, res) {
    var cb = rpcPending[id];
    if (cb) {
      delete rpcPending[id];
      cb(res);
    }
  };

  function callNative(action, payload) {
    return new Promise(function (resolve) {
      var id = "r" + (++rpcSeq);
      rpcPending[id] = resolve;
      rpcQueue.push({ id: id, action: action, payload: payload || {} });
      if (!rpcNotifying) {
        rpcNotifying = true;
        window.location.href = "memo-rpc://flush?" + Date.now();
      }
    });
  }

  // ---- DOM 引用 ----
  var els = {
    syncDot: document.getElementById("syncDot"),
    syncText: document.getElementById("syncText"),
    todoPill: document.getElementById("todoPill"),
    donePill: document.getElementById("donePill"),
    doneSecCount: document.getElementById("doneSecCount"),
    clearBtn: document.getElementById("clearBtn"),
    refreshBtn: document.getElementById("refreshBtn"),
    todoGroup: document.getElementById("todoGroup"),
    doneHeader: document.getElementById("doneHeader"),
    doneGroup: document.getElementById("doneGroup"),
    emptyBox: document.getElementById("emptyBox"),
    newInput: document.getElementById("newInput"),
    sendBtn: document.getElementById("sendBtn"),
    editMask: document.getElementById("editMask"),
    editArea: document.getElementById("editArea"),
    closeSheetBtn: document.getElementById("closeSheetBtn"),
    sheetDelBtn: document.getElementById("sheetDelBtn"),
    sheetPinBtn: document.getElementById("sheetPinBtn"),
    sheetSaveBtn: document.getElementById("sheetSaveBtn"),
    toast: document.getElementById("toast")
  };

  var toastTimer = null;
  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.classList.add("hidden"); }, 2200);
  }

  function setStatus(mode, text) {
    els.syncDot.className = "dot" + (mode === "syncing" ? " syncing" : mode === "error" ? " error" : "");
    els.refreshBtn.classList.toggle("spinning", mode === "syncing");
    if (text) els.syncText.textContent = text;
  }

  function formatTime(ts) {
    if (!ts) return "未同步";
    var d = new Date(ts);
    var hh = String(d.getHours()).padStart(2, "0");
    var mm = String(d.getMinutes()).padStart(2, "0");
    return "已同步 · " + hh + ":" + mm;
  }

  function sortList(list) {
    return list.slice().sort(function (a, b) {
      var ad = a.status === DONE_VAL ? 1 : 0;
      var bd = b.status === DONE_VAL ? 1 : 0;
      if (ad !== bd) return ad - bd;
      var ap = a.pinned ? 0 : 1;
      var bp = b.pinned ? 0 : 1;
      if (ap !== bp) return ap - bp;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
  }

  function render() {
    var sorted = sortList(state.items);
    var todos = sorted.filter(function (x) { return x.status !== DONE_VAL; });
    var dones = sorted.filter(function (x) { return x.status === DONE_VAL; });

    els.todoPill.textContent = String(todos.length);
    els.donePill.textContent = String(dones.length);
    if (els.doneSecCount) els.doneSecCount.textContent = String(dones.length);
    els.clearBtn.classList.toggle("hidden", dones.length === 0);
    els.doneHeader.classList.toggle("hidden", dones.length === 0);
    els.emptyBox.classList.toggle("hidden", sorted.length > 0);

    els.todoGroup.innerHTML = "";
    els.doneGroup.innerHTML = "";

    todos.forEach(function (it) { els.todoGroup.appendChild(makeCard(it, false)); });
    dones.forEach(function (it) { els.doneGroup.appendChild(makeCard(it, true)); });
  }

  function makeCard(item, isDone) {
    var card = document.createElement("div");
    card.className = "memo-card" + (isDone ? " done" : "") + (item.pinned ? " pinned" : "");

    var checkBtn = document.createElement("button");
    checkBtn.className = "check-hit";
    var circle = document.createElement("span");
    circle.className = "check-circle";
    if (isDone) {
      circle.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>';
    }
    checkBtn.appendChild(circle);
    checkBtn.addEventListener("click", function () { toggleItem(item.recordId); });

    var body = document.createElement("div");
    body.className = "memo-body";
    body.textContent = item.content;
    body.addEventListener("click", function () { openEditSheet(item.recordId); });

    var pinBtn = document.createElement("button");
    pinBtn.className = "pin-hit" + (item.pinned ? " active" : "");
    pinBtn.textContent = item.pinned ? "★" : "☆";
    pinBtn.addEventListener("click", function () { togglePin(item.recordId); });

    card.appendChild(checkBtn);
    card.appendChild(body);
    card.appendChild(pinBtn);
    return card;
  }

  // ---- 0ms 乐观操作 ----

  function doSync(silent) {
    if (!silent) setStatus("syncing", "正在同步飞书…");
    var syncToken = state.pendingMutations;
    callNative("sync").then(function (res) {
      if (res && res.ok) {
        if (!silent || state.pendingMutations === syncToken) {
          state.items = res.items || [];
          state.lastSync = res.lastSync || Date.now();
          render();
        }
        setStatus("ok", formatTime(state.lastSync || Date.now()));
      } else {
        setStatus("error", "同步失败（显示本地缓存）");
        if (!silent && res && res.error) showToast(res.error);
      }
    });
  }

  function addMemo() {
    var text = els.newInput.value.trim();
    if (!text) return;
    els.newInput.value = "";

    var tempId = "tmp_" + Date.now();
    state.pendingMutations++;
    state.items.unshift({
      recordId: tempId,
      content: text,
      status: TODO_VAL,
      pinned: false,
      createdAt: Date.now()
    });
    render();
    setStatus("syncing", "正在保存…");

    callNative("add", { tempId: tempId, content: text, pinned: false }).then(function (res) {
      if (res && res.ok && res.item) {
        state.items = state.items.map(function (x) {
          return x.recordId === tempId ? res.item : x;
        });
        state.lastSync = Date.now();
        render();
        setStatus("ok", formatTime(state.lastSync));
      } else {
        state.items = state.items.filter(function (x) { return x.recordId !== tempId; });
        render();
        setStatus("error", "写入失败");
        showToast((res && res.error) || "新增失败");
      }
    });
  }

  function toggleItem(recordId) {
    var item = state.items.find(function (x) { return x.recordId === recordId; });
    if (!item) return;
    var prev = item.status;
    state.pendingMutations++;
    item.status = prev === DONE_VAL ? TODO_VAL : DONE_VAL;
    render();
    setStatus("syncing", "同步中…");

    callNative("toggleStatus", { recordId: recordId, status: item.status }).then(function (res) {
      if (res && res.ok) {
        state.lastSync = Date.now();
        setStatus("ok", formatTime(state.lastSync));
      } else {
        item.status = prev;
        render();
        setStatus("error", "同步失败");
        showToast((res && res.error) || "更新失败");
      }
    });
  }

  function togglePin(recordId) {
    var item = state.items.find(function (x) { return x.recordId === recordId; });
    if (!item) return;
    var prev = item.pinned;
    state.pendingMutations++;
    item.pinned = !prev;
    render();
    setStatus("syncing", "同步中…");

    callNative("togglePin", { recordId: recordId, pinned: item.pinned }).then(function (res) {
      if (res && res.ok) {
        state.lastSync = Date.now();
        setStatus("ok", formatTime(state.lastSync));
      } else {
        item.pinned = prev;
        render();
        setStatus("error", "同步失败");
        showToast((res && res.error) || "置顶失败");
      }
    });
  }

  function clearDone() {
    var doneIds = state.items
      .filter(function (x) { return x.status === DONE_VAL; })
      .map(function (x) { return x.recordId; });
    if (doneIds.length === 0) return;

    var snapshot = state.items.slice();
    var idSet = {};
    doneIds.forEach(function (id) { idSet[id] = true; });
    state.pendingMutations++;
    state.items = state.items.filter(function (x) { return !idSet[x.recordId]; });
    render();
    setStatus("syncing", "正在归档…");

    callNative("archive", { recordIds: doneIds }).then(function (res) {
      if (res && res.ok) {
        state.lastSync = Date.now();
        setStatus("ok", formatTime(state.lastSync));
        showToast("已归档 " + doneIds.length + " 条到飞书后台");
      } else {
        state.items = snapshot;
        render();
        setStatus("error", "归档失败");
        showToast((res && res.error) || "归档失败");
      }
    });
  }

  // ---- 编辑底部抽屉 ----

  function openEditSheet(recordId) {
    var item = state.items.find(function (x) { return x.recordId === recordId; });
    if (!item) return;
    state.editingId = recordId;
    els.editArea.value = item.content;
    els.sheetPinBtn.textContent = item.pinned ? "取消置顶" : "置顶 ★";
    els.editMask.classList.remove("hidden");
  }

  function closeEditSheet() {
    state.editingId = null;
    els.editMask.classList.add("hidden");
  }

  els.closeSheetBtn.addEventListener("click", closeEditSheet);
  els.editMask.addEventListener("click", function (e) {
    if (e.target === els.editMask) closeEditSheet();
  });

  els.sheetSaveBtn.addEventListener("click", function () {
    var id = state.editingId;
    var text = els.editArea.value.trim();
    if (!id || !text) return;
    var item = state.items.find(function (x) { return x.recordId === id; });
    if (!item) return;
    var prev = item.content;
    item.content = text;
    closeEditSheet();
    render();
    setStatus("syncing", "正在保存…");

    callNative("edit", { recordId: id, content: text }).then(function (res) {
      if (res && res.ok) {
        state.lastSync = Date.now();
        setStatus("ok", formatTime(state.lastSync));
      } else {
        item.content = prev;
        render();
        setStatus("error", "保存失败");
        showToast((res && res.error) || "修改失败");
      }
    });
  });

  els.sheetPinBtn.addEventListener("click", function () {
    var id = state.editingId;
    closeEditSheet();
    if (id) togglePin(id);
  });

  els.sheetDelBtn.addEventListener("click", function () {
    var id = state.editingId;
    closeEditSheet();
    if (!id) return;
    var snapshot = state.items.slice();
    state.items = state.items.filter(function (x) { return x.recordId !== id; });
    render();
    setStatus("syncing", "删除中…");

    callNative("delete", { recordId: id }).then(function (res) {
      if (res && res.ok) {
        state.lastSync = Date.now();
        setStatus("ok", formatTime(state.lastSync));
        showToast("已删除");
      } else {
        state.items = snapshot;
        render();
        setStatus("error", "删除失败");
        showToast((res && res.error) || "删除失败");
      }
    });
  });

  // ---- 绑定主事件 ----
  els.sendBtn.addEventListener("click", addMemo);
  els.newInput.addEventListener("keydown", function (e) {
    if (e.key === "Enter") {
      e.preventDefault();
      addMemo();
    }
  });
  els.refreshBtn.addEventListener("click", function () { doSync(false); });
  els.clearBtn.addEventListener("click", clearDone);

  // ---- 瞬间首屏渲染 + 后台静默同步 ----
  render();
  setStatus("syncing", state.lastSync ? formatTime(state.lastSync) + " · 更新中" : "正在连接飞书…");
  setTimeout(function () { doSync(true); }, 60);
})();
</script>
</body>
</html>`;
  return html.replace("/*__INITIAL_STATE__*/", safeJson);
}

async function presentWebManager() {
  const cached = loadLocalCache();
  const wv = new WebView();

  // 维护临时 ID -> 飞书真实 recordId 映射，防止刚新增马上勾选找不到 ID
  const tempIdMap = new Map();
  let rpcChain = Promise.resolve();

  function resolveId(id) {
    return tempIdMap.get(id) || id;
  }

  async function executeRpc(call) {
    const { action, payload } = call;
    try {
      if (action === "sync") {
        const items = await fetchActiveMemos();
        return { ok: true, items, lastSync: Date.now() };
      }
      if (action === "add") {
        const item = await createMemo(payload.content, Boolean(payload.pinned));
        if (payload.tempId && item.recordId) {
          tempIdMap.set(payload.tempId, item.recordId);
        }
        return { ok: true, item };
      }
      if (action === "toggleStatus") {
        const rid = resolveId(payload.recordId);
        const item = await updateMemo(rid, { [CONFIG.fields.status]: payload.status });
        return { ok: true, item };
      }
      if (action === "togglePin") {
        const rid = resolveId(payload.recordId);
        const item = await updateMemo(rid, { [CONFIG.fields.pinned]: Boolean(payload.pinned) });
        return { ok: true, item };
      }
      if (action === "edit") {
        const rid = resolveId(payload.recordId);
        const item = await updateMemo(rid, { [CONFIG.fields.content]: String(payload.content || "").trim() });
        return { ok: true, item };
      }
      if (action === "delete") {
        const rid = resolveId(payload.recordId);
        await deleteMemo(rid);
        return { ok: true };
      }
      if (action === "archive") {
        const ids = (payload.recordIds || []).map(resolveId);
        const count = await archiveCompleted(ids);
        return { ok: true, count };
      }
      return { ok: false, error: "未知操作：" + action };
    } catch (err) {
      return { ok: false, error: String((err && err.message) || err) };
    }
  }

  function drainRpcQueue() {
    rpcChain = rpcChain.then(async () => {
      try {
        const raw = await wv.evaluateJavaScript("window.__popRpcQueue()", false);
        const batch = JSON.parse(raw || "[]");
        for (const call of batch) {
          const res = await executeRpc(call);
          const js = `window.__rpcResolve(${JSON.stringify(call.id)}, ${JSON.stringify(res)})`;
          await wv.evaluateJavaScript(js, false);
        }
      } catch (_) {}
    });
  }

  wv.shouldAllowRequest = (req) => {
    const url = (req && req.url) || "";
    if (url.startsWith("memo-rpc://")) {
      Timer.schedule(0.01, false, drainRpcQueue);
      return false;
    }
    return true;
  };

  const html = buildWebAppHtml({
    items: cached.items,
    lastSync: cached.lastSync,
    doneValue: CONFIG.statusValues.done,
    todoValue: CONFIG.statusValues.todo,
  });

  await wv.loadHTML(html);
  await wv.present(false);

  // Push fresh widget snapshot immediately when closing the app sheet
  try {
    const latest = loadLocalCache();
    Script.setWidget(buildWidget(latest.items, latest.lastSync));
  } catch (_) {}
}

// ================= 主入口 =================

async function main() {
  if (!isConfigured()) {
    const msg = "请在脚本顶部 CONFIG 填入飞书参数";
    if (config.runsInWidget) {
      Script.setWidget(buildWidget([], 0, msg));
    } else {
      const a = new Alert();
      a.title = "尚未配置飞书参数";
      a.message = msg;
      a.addAction("好");
      await a.presentAlert();
    }
    Script.complete();
    return;
  }

  if (config.runsInWidget) {
    let items = [];
    let lastSync = 0;
    let errMsg = null;
    try {
      items = await fetchActiveMemos();
      lastSync = Date.now();
    } catch (err) {
      const cached = loadLocalCache();
      items = cached.items;
      lastSync = cached.lastSync;
      if (items.length === 0) errMsg = String((err && err.message) || err);
    }
    Script.setWidget(buildWidget(items, lastSync, errMsg));
    Script.complete();
    return;
  }

  const action = (args.queryParameters && args.queryParameters.action) || "";
  if (action === "add") {
    try {
      await promptQuickAdd();
    } catch (err) {
      const a = new Alert();
      a.title = "写入飞书失败";
      a.message = String((err && err.message) || err);
      a.addAction("好");
      await a.presentAlert();
    }
    Script.complete();
    return;
  }

  const quickText = (args.queryParameters && args.queryParameters.text) || "";
  if (quickText.trim()) {
    await createMemo(quickText.trim(), false);
    Script.complete();
    return;
  }

  await presentWebManager();
  Script.complete();
}

await main();

/* Frontend controller for Feishu Memo Windows sticky note */

const state = {
  items: [],
  configured: false,
  config: null,
  autostart: false,
  lastSync: 0,
  doneValue: "已完成",
  todoValue: "待办",
};

const els = {
  syncDot: document.getElementById("syncDot"),
  todoCount: document.getElementById("todoCount"),
  doneCount: document.getElementById("doneCount"),
  syncBtn: document.getElementById("syncBtn"),
  modeBtn: document.getElementById("modeBtn"),
  appearanceBtn: document.getElementById("appearanceBtn"),
  appearanceBar: document.getElementById("appearanceBar"),
  quickOpacityRange: document.getElementById("quickOpacityRange"),
  quickOpacityLabel: document.getElementById("quickOpacityLabel"),
  settingsBtn: document.getElementById("settingsBtn"),
  minBtn: document.getElementById("minBtn"),
  closeBtn: document.getElementById("closeBtn"),
  lockCurrentSizeBtn: document.getElementById("lockCurrentSizeBtn"),
  defaultSizeLabel: document.getElementById("defaultSizeLabel"),
  newMemoInput: document.getElementById("newMemoInput"),
  addBtn: document.getElementById("addBtn"),
  setupBanner: document.getElementById("setupBanner"),
  openSetupBtn: document.getElementById("openSetupBtn"),
  memoList: document.getElementById("memoList"),
  emptyState: document.getElementById("emptyState"),
  syncInfo: document.getElementById("syncInfo"),
  clearDoneBtn: document.getElementById("clearDoneBtn"),
  settingsModal: document.getElementById("settingsModal"),
  closeSettingsBtn: document.getElementById("closeSettingsBtn"),
  cancelSettingsBtn: document.getElementById("cancelSettingsBtn"),
  saveSettingsBtn: document.getElementById("saveSettingsBtn"),
  cfgAppId: document.getElementById("cfgAppId"),
  cfgAppSecret: document.getElementById("cfgAppSecret"),
  cfgAppToken: document.getElementById("cfgAppToken"),
  cfgTableId: document.getElementById("cfgTableId"),
  cfgHotkey: document.getElementById("cfgHotkey"),
  cfgInterval: document.getElementById("cfgInterval"),
  cfgAutostart: document.getElementById("cfgAutostart"),
  settingsMsg: document.getElementById("settingsMsg"),
  toast: document.getElementById("toast"),
};

let toastTimer = null;

function showToast(msg, duration = 2200) {
  els.toast.textContent = msg;
  els.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add("hidden"), duration);
}

function setSyncVisual(status, text) {
  els.syncDot.classList.remove("syncing", "error");
  els.syncBtn.classList.toggle("spinning", status === "syncing");
  if (status === "syncing") els.syncDot.classList.add("syncing");
  if (status === "error") els.syncDot.classList.add("error");
  if (text) els.syncInfo.textContent = text;
}

function formatSyncTime(ts) {
  if (!ts) return "未同步";
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `上次同步 ${hh}:${mm}`;
}

function applyTheme(theme) {
  const valid = ["light", "dark", "blue", "green", "rose"];
  const safeTheme = valid.includes(theme) ? theme : "light";
  document.documentElement.setAttribute("data-theme", safeTheme);
  document.querySelectorAll(".swatch-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.theme === safeTheme);
  });
}

function applyModeButton(mode) {
  const isTop = mode === "topmost";
  els.modeBtn.classList.toggle("active", isTop);
  els.modeBtn.title = isTop ? "当前：悬浮置顶（点击切回贴桌面）" : "当前：贴桌面模式（Win+D不消失，点击切换悬浮置顶）";
}

function sortLocal(items) {
  return [...items].sort((a, b) => {
    const aDone = a.status === state.doneValue ? 1 : 0;
    const bDone = b.status === state.doneValue ? 1 : 0;
    if (aDone !== bDone) return aDone - bDone;
    const aPin = a.pinned ? 0 : 1;
    const bPin = b.pinned ? 0 : 1;
    if (aPin !== bPin) return aPin - bPin;
    return (b.created_at || 0) - (a.created_at || 0);
  });
}

function renderList() {
  const sorted = sortLocal(state.items);
  const todos = sorted.filter((it) => it.status !== state.doneValue);
  const dones = sorted.filter((it) => it.status === state.doneValue);

  els.todoCount.textContent = String(todos.length);
  els.doneCount.textContent = String(dones.length);
  els.clearDoneBtn.classList.toggle("hidden", dones.length === 0);
  els.setupBanner.classList.toggle("hidden", state.configured);

  els.memoList.innerHTML = "";
  if (sorted.length === 0) {
    els.memoList.appendChild(els.emptyState);
    els.emptyState.classList.remove("hidden");
    return;
  }

  todos.forEach((item) => els.memoList.appendChild(createItemNode(item, false)));

  if (dones.length > 0) {
    const divider = document.createElement("div");
    divider.className = "section-divider";
    const label = document.createElement("span");
    label.textContent = "已完成";
    const countBadge = document.createElement("span");
    countBadge.className = "badge badge-sm badge-muted";
    countBadge.textContent = String(dones.length);
    divider.appendChild(label);
    divider.appendChild(countBadge);
    els.memoList.appendChild(divider);
    dones.forEach((item) => els.memoList.appendChild(createItemNode(item, true)));
  }
}

function createItemNode(item, isDone) {
  const row = document.createElement("div");
  row.className = `memo-item${isDone ? " done" : ""}${item.pinned ? " pinned" : ""}`;
  row.dataset.id = item.record_id;

  const checkBtn = document.createElement("button");
  checkBtn.className = "check-box";
  checkBtn.textContent = isDone ? "✓" : "";
  checkBtn.title = isDone ? "恢复为待办" : "标记已完成";
  checkBtn.addEventListener("click", () => handleToggleStatus(item.record_id));

  const textSpan = document.createElement("div");
  textSpan.className = "memo-text";
  if (item.pinned && !isDone) {
    const pinTag = document.createElement("span");
    pinTag.className = "pin-tag";
    pinTag.textContent = "★";
    textSpan.appendChild(pinTag);
  }
  textSpan.appendChild(document.createTextNode(item.content));
  textSpan.title = "双击修改内容";
  textSpan.addEventListener("dblclick", () => beginInlineEdit(row, textSpan, item));

  const actions = document.createElement("div");
  actions.className = "item-actions";

  const pinBtn = document.createElement("button");
  pinBtn.className = `mini-btn${item.pinned ? " pin-active" : ""}`;
  pinBtn.textContent = "★";
  pinBtn.title = item.pinned ? "取消置顶" : "置顶";
  pinBtn.addEventListener("click", () => handleTogglePin(item.record_id));

  const delBtn = document.createElement("button");
  delBtn.className = "mini-btn danger";
  delBtn.textContent = "✕";
  delBtn.title = "彻底删除";
  delBtn.addEventListener("click", () => handleDelete(item.record_id));

  actions.appendChild(pinBtn);
  actions.appendChild(delBtn);

  row.appendChild(checkBtn);
  row.appendChild(textSpan);
  row.appendChild(actions);
  return row;
}

function beginInlineEdit(row, textSpan, item) {
  const input = document.createElement("input");
  input.type = "text";
  input.className = "edit-input";
  input.value = item.content;
  row.replaceChild(input, textSpan);
  input.focus();
  input.select();

  let finished = false;
  const commit = async () => {
    if (finished) return;
    finished = true;
    const nextVal = input.value.trim();
    if (!nextVal || nextVal === item.content) {
      renderList();
      return;
    }
    const prev = item.content;
    item.content = nextVal;
    renderList();
    setSyncVisual("syncing", "正在保存…");
    const res = await window.pywebview.api.edit_memo(item.record_id, nextVal);
    if (!res.ok) {
      item.content = prev;
      renderList();
      setSyncVisual("error", "保存失败");
      showToast(res.error || "修改失败");
    } else {
      state.items = res.items;
      renderList();
      setSyncVisual("ok", formatSyncTime(Date.now()));
    }
  };

  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commit();
    } else if (e.key === "Escape") {
      finished = true;
      e.stopPropagation();
      renderList();
    }
  });
  input.addEventListener("blur", commit);
}

// ---------- Actions (Optimistic UI + Background Feishu API) ----------

async function handleAddMemo() {
  const text = els.newMemoInput.value.trim();
  if (!text) return;
  if (!state.configured) {
    openSettings();
    showToast("请先配置飞书多维表格参数");
    return;
  }

  els.newMemoInput.value = "";
  const tempId = `temp_${Date.now()}`;
  const optimistic = {
    record_id: tempId,
    content: text,
    status: state.todoValue,
    pinned: false,
    created_at: Date.now(),
  };
  state.items.unshift(optimistic);
  renderList();

  setSyncVisual("syncing", "正在写入飞书…");
  const res = await window.pywebview.api.add_memo(text, false);
  if (res.ok) {
    state.items = res.items;
    state.lastSync = Date.now();
    renderList();
    setSyncVisual("ok", formatSyncTime(state.lastSync));
  } else {
    state.items = state.items.filter((it) => it.record_id !== tempId);
    renderList();
    setSyncVisual("error", "写入失败");
    showToast(res.error || "新增失败");
  }
}

async function handleToggleStatus(recordId) {
  const target = state.items.find((it) => it.record_id === recordId);
  if (!target) return;
  const prevStatus = target.status;
  target.status = prevStatus === state.doneValue ? state.todoValue : state.doneValue;
  renderList();

  setSyncVisual("syncing", "同步状态中…");
  const res = await window.pywebview.api.toggle_status(recordId);
  if (res.ok) {
    state.items = res.items;
    renderList();
    setSyncVisual("ok", formatSyncTime(Date.now()));
  } else {
    target.status = prevStatus;
    renderList();
    setSyncVisual("error", "同步失败");
    showToast(res.error || "更新状态失败");
  }
}

async function handleTogglePin(recordId) {
  const target = state.items.find((it) => it.record_id === recordId);
  if (!target) return;
  const prevPinned = target.pinned;
  target.pinned = !prevPinned;
  renderList();

  setSyncVisual("syncing", "同步置顶中…");
  const res = await window.pywebview.api.toggle_pin(recordId);
  if (res.ok) {
    state.items = res.items;
    renderList();
    setSyncVisual("ok", formatSyncTime(Date.now()));
  } else {
    target.pinned = prevPinned;
    renderList();
    setSyncVisual("error", "同步失败");
    showToast(res.error || "置顶更新失败");
  }
}

async function handleDelete(recordId) {
  const snapshot = [...state.items];
  state.items = state.items.filter((it) => it.record_id !== recordId);
  renderList();

  setSyncVisual("syncing", "删除中…");
  const res = await window.pywebview.api.delete_memo(recordId);
  if (res.ok) {
    state.items = res.items;
    renderList();
    setSyncVisual("ok", formatSyncTime(Date.now()));
  } else {
    state.items = snapshot;
    renderList();
    setSyncVisual("error", "删除失败");
    showToast(res.error || "删除失败");
  }
}

async function handleClearCompleted() {
  const snapshot = [...state.items];
  state.items = state.items.filter((it) => it.status !== state.doneValue);
  renderList();

  setSyncVisual("syncing", "正在归档已完成…");
  const res = await window.pywebview.api.clear_completed();
  if (res.ok) {
    state.items = res.items;
    renderList();
    setSyncVisual("ok", formatSyncTime(Date.now()));
    showToast(`已归档 ${res.archived_count} 条记录到飞书后台`);
  } else {
    state.items = snapshot;
    renderList();
    setSyncVisual("error", "归档失败");
    showToast(res.error || "归档失败");
  }
}

async function handleSyncNow() {
  if (!state.configured) {
    openSettings();
    return;
  }
  setSyncVisual("syncing", "同步中…");
  const res = await window.pywebview.api.sync_now();
  onSyncResult(res);
}

// ---------- Settings Modal ----------

function openSettings() {
  const f = (state.config && state.config.feishu) || {};
  els.cfgAppId.value = f.app_id || "";
  els.cfgAppSecret.value = f.app_secret || "";
  els.cfgAppToken.value = f.app_token || "";
  els.cfgTableId.value = f.table_id || "";
  els.cfgHotkey.value = (state.config && state.config.hotkey) || "Alt+Q";
  els.cfgInterval.value = state.config && state.config.sync_interval_seconds != null
    ? state.config.sync_interval_seconds
    : 0;
  els.cfgAutostart.checked = Boolean(state.autostart);
  els.settingsMsg.classList.add("hidden");
  els.settingsModal.classList.remove("hidden");
}

function closeSettings() {
  els.settingsModal.classList.add("hidden");
}

async function saveSettings() {
  els.saveSettingsBtn.disabled = true;
  els.saveSettingsBtn.textContent = "测试连接中…";
  els.settingsMsg.classList.add("hidden");

  const payload = {
    feishu: {
      app_id: els.cfgAppId.value.trim(),
      app_secret: els.cfgAppSecret.value.trim(),
      app_token: els.cfgAppToken.value.trim(),
      table_id: els.cfgTableId.value.trim(),
    },
    hotkey: els.cfgHotkey.value.trim() || "Alt+Q",
    sync_interval_seconds: Math.max(0, Number(els.cfgInterval.value) || 0),
  };

  const res = await window.pywebview.api.save_settings(payload);
  els.saveSettingsBtn.disabled = false;
  els.saveSettingsBtn.textContent = "测试连接并保存";

  if (!res.ok) {
    els.settingsMsg.textContent = res.error || "连接失败";
    els.settingsMsg.classList.add("error");
    els.settingsMsg.classList.remove("hidden");
    return;
  }

  state.configured = true;
  state.config.feishu = {
    ...state.config.feishu,
    ...payload.feishu,
    ...(res.resolved || {}),
  };
  state.config.hotkey = payload.hotkey;
  state.config.sync_interval_seconds = payload.sync_interval_seconds;
  state.items = res.items || [];
  state.lastSync = res.last_sync || Date.now();
  renderList();
  setSyncVisual("ok", formatSyncTime(state.lastSync));
  closeSettings();

  if (res.warning) {
    showToast(res.warning, 4000);
  } else if (res.hotkey_error) {
    showToast(`已保存，但${res.hotkey_error}`, 3500);
  } else {
    showToast("飞书连接成功，已同步！");
  }
}

// ---------- Callbacks from Python Backend ----------

window.onSyncResult = function (res) {
  if (!res) return;
  if (res.ok) {
    state.items = res.items || [];
    state.lastSync = res.last_sync || Date.now();
    renderList();
    setSyncVisual("ok", formatSyncTime(state.lastSync));
  } else {
    setSyncVisual("error", "同步异常");
    if (res.error) showToast(res.error, 3000);
  }
};

window.onQuickActivate = function () {
  if (!els.settingsModal.classList.contains("hidden")) return;
  els.newMemoInput.focus();
  els.newMemoInput.select();
};

window.onModeChanged = function (res) {
  if (res && res.mode) {
    state.config.window.mode = res.mode;
    applyModeButton(res.mode);
  }
};

window.onAutostartChanged = function (res) {
  if (res) state.autostart = Boolean(res.autostart);
};

window.onOpacityChanged = function (res) {
  if (res && typeof res.opacity === "number") {
    syncOpacityUI(Math.round(res.opacity * 100));
  }
};

function syncOpacityUI(pct) {
  const clamped = Math.max(20, Math.min(100, Math.round(pct)));
  if (state.config && state.config.window) {
    state.config.window.opacity = clamped / 100;
  }
  els.quickOpacityRange.value = String(clamped);
  els.quickOpacityLabel.textContent = `${clamped}%`;
  document.querySelectorAll(".preset-btn").forEach((btn) => {
    btn.classList.toggle("active", Number(btn.dataset.opacity) === clamped);
  });
}

function syncDefaultSizeUI(w, h) {
  const dw = Math.round(Number(w) || 300);
  const dh = Math.round(Number(h) || 240);
  if (els.defaultSizeLabel) {
    els.defaultSizeLabel.textContent = `${dw}×${dh}`;
  }
  document.querySelectorAll(".size-preset-btn").forEach((btn) => {
    const match = Number(btn.dataset.w) === dw && Number(btn.dataset.h) === dh;
    btn.classList.toggle("active", match);
  });
}

async function applyOpacityPct(pct) {
  syncOpacityUI(pct);
  await window.pywebview.api.set_opacity(pct / 100);
}

// ---------- Window Drag & 8-Edge Resize (Screen-Clamped) ----------

const dragHeader = document.getElementById("dragHeader");
if (dragHeader) {
  dragHeader.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    if (e.target.closest("button")) return;
    if (window.pywebview && window.pywebview.api) {
      window.pywebview.api.start_drag();
    }
  });
}

document.querySelectorAll(".resize-handle").forEach((handle) => {
  handle.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const edge = handle.dataset.edge;
    if (edge && window.pywebview && window.pywebview.api) {
      window.pywebview.api.start_resize(edge);
    }
  });
});

// ---------- Wire Events & Bootstrap ----------

els.addBtn.addEventListener("click", handleAddMemo);
els.newMemoInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    handleAddMemo();
  }
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!els.settingsModal.classList.contains("hidden")) {
      closeSettings();
    } else if (!els.appearanceBar.classList.contains("hidden")) {
      els.appearanceBar.classList.add("hidden");
      els.appearanceBtn.classList.remove("active");
    } else if (window.pywebview && window.pywebview.api) {
      window.pywebview.api.dismiss_quick_focus();
    }
  }
});

els.appearanceBtn.addEventListener("click", () => {
  const willShow = els.appearanceBar.classList.contains("hidden");
  els.appearanceBar.classList.toggle("hidden", !willShow);
  els.appearanceBtn.classList.toggle("active", willShow);
});

document.querySelectorAll(".swatch-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const nextTheme = btn.dataset.theme;
    applyTheme(nextTheme);
    const res = await window.pywebview.api.set_theme(nextTheme);
    if (res && res.ok && state.config && state.config.window) {
      state.config.window.theme = res.theme;
    }
  });
});

els.quickOpacityRange.addEventListener("input", () => {
  applyOpacityPct(Number(els.quickOpacityRange.value));
});

document.querySelectorAll(".preset-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    applyOpacityPct(Number(btn.dataset.opacity));
  });
});

els.syncBtn.addEventListener("click", handleSyncNow);
els.modeBtn.addEventListener("click", async () => {
  const res = await window.pywebview.api.toggle_mode();
  if (res.ok) {
    state.config.window.mode = res.mode;
    applyModeButton(res.mode);
    showToast(res.mode === "topmost" ? "已切换为：悬浮置顶" : "已切换为：贴桌面模式 (Win+D不消失)");
  }
});
els.settingsBtn.addEventListener("click", openSettings);
els.openSetupBtn.addEventListener("click", openSettings);
els.closeSettingsBtn.addEventListener("click", closeSettings);
els.cancelSettingsBtn.addEventListener("click", closeSettings);
els.saveSettingsBtn.addEventListener("click", saveSettings);
els.minBtn.addEventListener("click", () => window.pywebview.api.minimize_window());
els.closeBtn.addEventListener("click", () => window.pywebview.api.quit_app());
els.lockCurrentSizeBtn.addEventListener("click", async () => {
  const res = await window.pywebview.api.set_current_as_default_size();
  if (res && res.ok) {
    syncDefaultSizeUI(res.default_width, res.default_height);
    showToast(`已锁定默认大小：${res.default_width}×${res.default_height}`);
  }
});
document.querySelectorAll(".size-preset-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const w = Number(btn.dataset.w);
    const h = Number(btn.dataset.h);
    const res = await window.pywebview.api.apply_window_size(w, h, true);
    if (res && res.ok) {
      syncDefaultSizeUI(res.default_width, res.default_height);
      showToast(`已设为默认大小：${res.default_width}×${res.default_height}`);
    }
  });
});
els.clearDoneBtn.addEventListener("click", handleClearCompleted);

els.cfgAutostart.addEventListener("change", async () => {
  const res = await window.pywebview.api.set_autostart_enabled(els.cfgAutostart.checked);
  if (res.ok) state.autostart = res.autostart;
});

async function init() {
  const data = await window.pywebview.api.get_initial_state();
  state.configured = Boolean(data.configured);
  state.config = data.config;
  state.items = data.items || [];
  state.lastSync = data.last_sync || 0;
  state.autostart = Boolean(data.autostart);
  if (data.config && data.config.feishu && data.config.feishu.status_values) {
    state.doneValue = data.config.feishu.status_values.done || "已完成";
    state.todoValue = data.config.feishu.status_values.todo || "待办";
  }

  applyTheme(state.config.window.theme);
  applyModeButton(state.config.window.mode);
  syncOpacityUI(Math.round((state.config.window.opacity || 0.94) * 100));
  syncDefaultSizeUI(
    state.config.window.default_width || state.config.window.width || 300,
    state.config.window.default_height || state.config.window.height || 240
  );
  renderList();
  setSyncVisual(state.configured ? "ok" : "error", state.configured ? formatSyncTime(state.lastSync) : "待配置飞书");
  if (data.hotkey_error) {
    showToast(data.hotkey_error, 3500);
  }
}

function triggerEventSync() {
  if (!state.configured) return;
  if (!els.settingsModal.classList.contains("hidden")) return;
  if (window.pywebview && window.pywebview.api && window.pywebview.api.sync_if_stale) {
    window.pywebview.api.sync_if_stale(8);
  }
}

window.addEventListener("focus", triggerEventSync);
document.documentElement.addEventListener("mouseenter", triggerEventSync);

window.addEventListener("pywebviewready", init);

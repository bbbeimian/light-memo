package com.feishumemo.app

import android.content.Context
import org.json.JSONArray

class MemoStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(PREF_NAME, Context.MODE_PRIVATE)

    fun loadConfig(): FeishuConfig = FeishuConfig(
        appId = prefs.getString(KEY_APP_ID, "")?.trim().orEmpty(),
        appSecret = prefs.getString(KEY_APP_SECRET, "")?.trim().orEmpty(),
        appToken = prefs.getString(KEY_APP_TOKEN, "")?.trim().orEmpty(),
        tableId = prefs.getString(KEY_TABLE_ID, "")?.trim().orEmpty()
    )

    fun saveConfig(cfg: FeishuConfig) {
        prefs.edit()
            .putString(KEY_APP_ID, cfg.appId.trim())
            .putString(KEY_APP_SECRET, cfg.appSecret.trim())
            .putString(KEY_APP_TOKEN, cfg.appToken.trim())
            .putString(KEY_TABLE_ID, cfg.tableId.trim())
            .remove(KEY_TOKEN)
            .remove(KEY_TOKEN_EXP)
            .apply()
    }

    fun getCachedToken(): String? {
        val token = prefs.getString(KEY_TOKEN, null)
        val exp = prefs.getLong(KEY_TOKEN_EXP, 0L)
        if (!token.isNullOrBlank() && System.currentTimeMillis() < exp) {
            return token
        }
        return null
    }

    fun saveToken(token: String, expiresAtMillis: Long) {
        prefs.edit()
            .putString(KEY_TOKEN, token)
            .putLong(KEY_TOKEN_EXP, expiresAtMillis)
            .apply()
    }

    fun clearToken() {
        prefs.edit().remove(KEY_TOKEN).remove(KEY_TOKEN_EXP).apply()
    }

    fun loadItems(): List<MemoItem> {
        val raw = prefs.getString(KEY_ITEMS, null) ?: return emptyList()
        return try {
            val arr = JSONArray(raw)
            val list = ArrayList<MemoItem>(arr.length())
            for (i in 0 until arr.length()) {
                val obj = arr.optJSONObject(i) ?: continue
                val item = MemoItem.fromJson(obj)
                if (item.recordId.isNotBlank() && item.content.isNotBlank()) {
                    list.add(item)
                }
            }
            sortMemos(list)
        } catch (_: Exception) {
            emptyList()
        }
    }

    fun getLastSync(): Long = prefs.getLong(KEY_LAST_SYNC, 0L)

    fun replaceAll(items: List<MemoItem>, syncTime: Long = System.currentTimeMillis()): List<MemoItem> {
        val sorted = sortMemos(items)
        prefs.edit()
            .putString(KEY_ITEMS, sorted.toJsonArray().toString())
            .putLong(KEY_LAST_SYNC, syncTime)
            .commit()
        return sorted
    }

    fun upsertItem(item: MemoItem): List<MemoItem> {
        val current = loadItems().toMutableList()
        val idx = current.indexOfFirst { it.recordId == item.recordId }
        if (idx >= 0) current[idx] = item else current.add(0, item)
        return replaceAll(current)
    }

    fun removeIds(ids: Set<String>): List<MemoItem> {
        val next = loadItems().filterNot { it.recordId in ids }
        return replaceAll(next)
    }

    companion object {
        private const val PREF_NAME = "feishu_memo_prefs"
        private const val KEY_APP_ID = "app_id"
        private const val KEY_APP_SECRET = "app_secret"
        private const val KEY_APP_TOKEN = "app_token"
        private const val KEY_TABLE_ID = "table_id"
        private const val KEY_TOKEN = "tenant_token"
        private const val KEY_TOKEN_EXP = "tenant_token_exp"
        private const val KEY_ITEMS = "cached_items"
        private const val KEY_LAST_SYNC = "last_sync"
    }
}

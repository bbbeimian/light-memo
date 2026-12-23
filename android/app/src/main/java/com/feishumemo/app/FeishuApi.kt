package com.feishumemo.app

import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

class FeishuApiException(message: String) : Exception(message)

data class ParsedTarget(
    val token: String,
    val tableId: String,
    val isWiki: Boolean
)

data class ConnectionCheckResult(
    val resolvedAppToken: String,
    val resolvedTableId: String,
    val missingFields: List<String>
)

class FeishuApi(private val store: MemoStore) {

    fun parseTarget(rawTokenOrUrl: String, rawTableId: String = ""): ParsedTarget {
        var token = rawTokenOrUrl.trim()
        var tableId = rawTableId.trim()
        var isWiki = false

        if (token.startsWith("http://", ignoreCase = true) || token.startsWith("https://", ignoreCase = true)) {
            val uri = Uri.parse(token)
            if (tableId.isBlank()) {
                tableId = uri.getQueryParameter("table")?.trim().orEmpty()
            }
            val path = uri.path.orEmpty()
            val wikiMatch = Regex("/wiki/([A-Za-z0-9]+)").find(path)
            val baseMatch = Regex("/base/([A-Za-z0-9]+)").find(path)
            when {
                wikiMatch != null -> {
                    token = wikiMatch.groupValues[1]
                    isWiki = true
                }
                baseMatch != null -> {
                    token = baseMatch.groupValues[1]
                }
            }
        } else if (token.startsWith("wiki/")) {
            token = token.removePrefix("wiki/").substringBefore("?").trim()
            isWiki = true
        }
        return ParsedTarget(token = token, tableId = tableId, isWiki = isWiki)
    }

    private fun httpJson(
        method: String,
        urlStr: String,
        bearerToken: String? = null,
        body: JSONObject? = null
    ): JSONObject {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 10_000
            readTimeout = 12_000
            setRequestProperty("Content-Type", "application/json; charset=utf-8")
            if (!bearerToken.isNullOrBlank()) {
                setRequestProperty("Authorization", "Bearer $bearerToken")
            }
            if (body != null) {
                doOutput = true
            }
        }
        try {
            if (body != null) {
                OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { writer ->
                    writer.write(body.toString())
                }
            }
            val status = conn.responseCode
            val stream = if (status in 200..299) conn.inputStream else (conn.errorStream ?: conn.inputStream)
            val text = BufferedReader(InputStreamReader(stream, Charsets.UTF_8)).use { it.readText() }
            if (text.isBlank()) {
                throw FeishuApiException("飞书返回空响应（HTTP $status）")
            }
            return JSONObject(text)
        } catch (e: FeishuApiException) {
            throw e
        } catch (e: Exception) {
            throw FeishuApiException("网络请求失败：${e.message ?: e.javaClass.simpleName}")
        } finally {
            conn.disconnect()
        }
    }

    private fun getTenantToken(cfg: FeishuConfig, forceRefresh: Boolean = false): String {
        if (!forceRefresh) {
            store.getCachedToken()?.let { return it }
        }
        if (cfg.appId.isBlank() || cfg.appSecret.isBlank()) {
            throw FeishuApiException("尚未配置飞书 App ID 或 App Secret")
        }
        val body = JSONObject().apply {
            put("app_id", cfg.appId)
            put("app_secret", cfg.appSecret)
        }
        val res = httpJson("POST", "$API_BASE/auth/v3/tenant_access_token/internal", body = body)
        val code = res.optInt("code", -1)
        if (code != 0) {
            throw FeishuApiException("飞书认证失败($code)：${res.optString("msg")}")
        }
        val token = res.optString("tenant_access_token")
        val expireSec = res.optLong("expire", 7200L)
        val expMillis = System.currentTimeMillis() + maxOf(60L, expireSec - 300L) * 1000L
        store.saveToken(token, expMillis)
        return token
    }

    private fun request(
        cfg: FeishuConfig,
        method: String,
        pathWithQuery: String,
        body: JSONObject? = null,
        retryOnExpired: Boolean = true
    ): JSONObject {
        val token = getTenantToken(cfg, forceRefresh = false)
        val res = httpJson(method, "$API_BASE$pathWithQuery", bearerToken = token, body = body)
        val code = res.optInt("code", -1)
        if (code in TOKEN_EXPIRED_CODES && retryOnExpired) {
            store.clearToken()
            getTenantToken(cfg, forceRefresh = true)
            return request(cfg, method, pathWithQuery, body, retryOnExpired = false)
        }
        if (code != 0) {
            throw FeishuApiException("飞书接口报错($code)：${res.optString("msg")}")
        }
        return res.optJSONObject("data") ?: JSONObject()
    }

    fun resolveTarget(cfg: FeishuConfig): Pair<String, String> {
        val parsed = parseTarget(cfg.appToken, cfg.tableId)
        if (parsed.token.isBlank()) {
            throw FeishuApiException("尚未填写多维表格链接或 App Token")
        }
        var appToken = parsed.token
        var tableId = parsed.tableId

        if (parsed.isWiki) {
            val encoded = URLEncoder.encode(appToken, "UTF-8")
            val data = request(cfg, "GET", "/wiki/v2/spaces/get_node?token=$encoded")
            val node = data.optJSONObject("node")
            val objType = node?.optString("obj_type").orEmpty()
            val objToken = node?.optString("obj_token").orEmpty()
            if (objType != "bitable" || objToken.isBlank()) {
                throw FeishuApiException("该知识库节点不是多维表格（obj_type=$objType）")
            }
            appToken = objToken
        }

        if (tableId.isBlank()) {
            val tablesData = request(cfg, "GET", "/bitable/v1/apps/$appToken/tables?page_size=20")
            val items = tablesData.optJSONArray("items")
            val first = items?.optJSONObject(0)
            tableId = first?.optString("table_id")?.trim().orEmpty()
            if (tableId.isBlank()) {
                throw FeishuApiException("未能自动识别数据表 Table ID")
            }
        }
        return appToken to tableId
    }

    fun testAndResolve(rawCfg: FeishuConfig): ConnectionCheckResult {
        store.clearToken()
        val (appToken, tableId) = resolveTarget(rawCfg)
        val resolvedCfg = rawCfg.copy(appToken = appToken, tableId = tableId)
        val data = request(resolvedCfg, "GET", "/bitable/v1/apps/$appToken/tables/$tableId/fields?page_size=50")
        val items = data.optJSONArray("items") ?: JSONArray()
        val existing = HashSet<String>()
        for (i in 0 until items.length()) {
            items.optJSONObject(i)?.optString("field_name")?.let { existing.add(it) }
        }
        val required = listOf(
            MemoConstants.FIELD_CONTENT,
            MemoConstants.FIELD_STATUS,
            MemoConstants.FIELD_PINNED
        )
        val missing = required.filterNot { it in existing }
        return ConnectionCheckResult(appToken, tableId, missing)
    }

    private fun extractText(value: Any?): String {
        if (value == null || value === JSONObject.NULL) return ""
        if (value is String) return value
        if (value is JSONArray) {
            val sb = StringBuilder()
            for (i in 0 until value.length()) {
                val seg = value.opt(i)
                if (seg is JSONObject) sb.append(seg.optString("text", ""))
                else if (seg != null) sb.append(seg.toString())
            }
            return sb.toString()
        }
        return value.toString()
    }

    private fun recordToItem(rec: JSONObject): MemoItem {
        val fields = rec.optJSONObject("fields") ?: JSONObject()
        val content = extractText(fields.opt(MemoConstants.FIELD_CONTENT)).trim()
        val status = extractText(fields.opt(MemoConstants.FIELD_STATUS)).trim()
            .ifBlank { MemoConstants.STATUS_TODO }
        val pinned = fields.optBoolean(MemoConstants.FIELD_PINNED, false)
        val createdAt = fields.optLong(
            MemoConstants.FIELD_CREATED_AT,
            rec.optLong("created_time", System.currentTimeMillis())
        )
        return MemoItem(
            recordId = rec.optString("record_id", ""),
            content = content,
            status = status,
            pinned = pinned,
            createdAt = createdAt
        )
    }

    private fun ensureReadyConfig(): FeishuConfig {
        val cfg = store.loadConfig()
        if (!cfg.isConfigured()) {
            throw FeishuApiException("请先点击右上角设置图标配置飞书参数")
        }
        if (cfg.tableId.isBlank() || cfg.appToken.contains("/wiki/") || cfg.appToken.contains("/base/")) {
            val (appToken, tableId) = resolveTarget(cfg)
            val resolved = cfg.copy(appToken = appToken, tableId = tableId)
            store.saveConfig(resolved)
            return resolved
        }
        return cfg
    }

    fun listActiveMemos(): List<MemoItem> {
        val cfg = ensureReadyConfig()
        val filterExpr = "NOT(CurrentValue.[${MemoConstants.FIELD_STATUS}]=\"${MemoConstants.STATUS_ARCHIVED}\")"
        val encodedFilter = URLEncoder.encode(filterExpr, "UTF-8")
        val items = ArrayList<MemoItem>()
        var pageToken = ""

        while (true) {
            var path = "/bitable/v1/apps/${cfg.appToken}/tables/${cfg.tableId}/records?page_size=200&filter=$encodedFilter"
            if (pageToken.isNotBlank()) {
                path += "&page_token=${URLEncoder.encode(pageToken, "UTF-8")}"
            }
            val data = request(cfg, "GET", path)
            val arr = data.optJSONArray("items") ?: JSONArray()
            for (i in 0 until arr.length()) {
                val rec = arr.optJSONObject(i) ?: continue
                val item = recordToItem(rec)
                if (item.recordId.isNotBlank() &&
                    item.content.isNotBlank() &&
                    item.status != MemoConstants.STATUS_ARCHIVED
                ) {
                    items.add(item)
                }
            }
            if (!data.optBoolean("has_more", false)) break
            pageToken = data.optString("page_token", "")
            if (pageToken.isBlank()) break
        }
        return store.replaceAll(items)
    }

    fun createMemo(content: String, pinned: Boolean = false): MemoItem {
        val text = content.trim()
        if (text.isBlank()) throw FeishuApiException("待办内容不能为空")
        val cfg = ensureReadyConfig()
        val body = JSONObject().apply {
            put(
                "fields",
                JSONObject().apply {
                    put(MemoConstants.FIELD_CONTENT, text)
                    put(MemoConstants.FIELD_STATUS, MemoConstants.STATUS_TODO)
                    put(MemoConstants.FIELD_PINNED, pinned)
                }
            )
        }
        val data = request(cfg, "POST", "/bitable/v1/apps/${cfg.appToken}/tables/${cfg.tableId}/records", body)
        val item = recordToItem(data.optJSONObject("record") ?: JSONObject())
        store.upsertItem(item)
        return item
    }

    fun updateMemo(
        recordId: String,
        content: String? = null,
        status: String? = null,
        pinned: Boolean? = null
    ): MemoItem {
        val cfg = ensureReadyConfig()
        val existing = store.loadItems().firstOrNull { it.recordId == recordId }
        val fields = JSONObject().apply {
            if (content != null) put(MemoConstants.FIELD_CONTENT, content.trim())
            if (status != null) put(MemoConstants.FIELD_STATUS, status)
            if (pinned != null) put(MemoConstants.FIELD_PINNED, pinned)
        }
        val body = JSONObject().apply { put("fields", fields) }
        val data = request(
            cfg,
            "PUT",
            "/bitable/v1/apps/${cfg.appToken}/tables/${cfg.tableId}/records/$recordId",
            body
        )
        // Feishu PUT /records/{id} only echoes updated fields; preserve untouched fields from cache.
        val rec = data.optJSONObject("record") ?: JSONObject()
        val recFields = rec.optJSONObject("fields") ?: JSONObject()
        val item = MemoItem(
            recordId = rec.optString("record_id", "").ifBlank { recordId },
            content = when {
                recFields.has(MemoConstants.FIELD_CONTENT) ->
                    extractText(recFields.opt(MemoConstants.FIELD_CONTENT)).trim()
                content != null -> content.trim()
                else -> existing?.content.orEmpty()
            },
            status = when {
                recFields.has(MemoConstants.FIELD_STATUS) ->
                    extractText(recFields.opt(MemoConstants.FIELD_STATUS)).trim()
                        .ifBlank { MemoConstants.STATUS_TODO }
                status != null -> status
                else -> existing?.status ?: MemoConstants.STATUS_TODO
            },
            pinned = when {
                recFields.has(MemoConstants.FIELD_PINNED) ->
                    recFields.optBoolean(MemoConstants.FIELD_PINNED, false)
                pinned != null -> pinned
                else -> existing?.pinned ?: false
            },
            createdAt = when {
                recFields.has(MemoConstants.FIELD_CREATED_AT) ->
                    recFields.optLong(
                        MemoConstants.FIELD_CREATED_AT,
                        existing?.createdAt ?: System.currentTimeMillis()
                    )
                rec.has("created_time") ->
                    rec.optLong("created_time", existing?.createdAt ?: System.currentTimeMillis())
                else -> existing?.createdAt ?: System.currentTimeMillis()
            }
        )
        store.upsertItem(item)
        return item
    }

    fun deleteMemo(recordId: String) {
        val cfg = ensureReadyConfig()
        request(cfg, "DELETE", "/bitable/v1/apps/${cfg.appToken}/tables/${cfg.tableId}/records/$recordId")
        store.removeIds(setOf(recordId))
    }

    fun archiveMemos(recordIds: List<String>): Int {
        if (recordIds.isEmpty()) return 0
        val cfg = ensureReadyConfig()
        var count = 0
        for (chunk in recordIds.chunked(500)) {
            val recordsArr = JSONArray()
            for (rid in chunk) {
                recordsArr.put(
                    JSONObject().apply {
                        put("record_id", rid)
                        put("fields", JSONObject().apply {
                            put(MemoConstants.FIELD_STATUS, MemoConstants.STATUS_ARCHIVED)
                        })
                    }
                )
            }
            val body = JSONObject().apply { put("records", recordsArr) }
            request(cfg, "POST", "/bitable/v1/apps/${cfg.appToken}/tables/${cfg.tableId}/records/batch_update", body)
            count += chunk.size
        }
        store.removeIds(recordIds.toSet())
        return count
    }

    companion object {
        private const val API_BASE = "https://open.feishu.cn/open-apis"
        private val TOKEN_EXPIRED_CODES = setOf(99991661, 99991663, 99991668)
    }
}

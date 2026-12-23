package com.feishumemo.app

import android.annotation.SuppressLint
import android.content.res.Configuration
import android.os.Bundle
import android.webkit.JavascriptInterface
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.ConcurrentHashMap

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var store: MemoStore
    private lateinit var api: FeishuApi
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val tempIdMap = ConcurrentHashMap<String, String>()
    private var pageReady = false

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        store = MemoStore(this)
        api = FeishuApi(store)

        val bgColor = ContextCompat.getColor(this, R.color.app_bg)
        configureSystemBars()

        val root = FrameLayout(this).apply {
            setBackgroundColor(bgColor)
        }

        webView = WebView(this).apply {
            setBackgroundColor(bgColor)
            overScrollMode = WebView.OVER_SCROLL_NEVER
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.cacheMode = WebSettings.LOAD_NO_CACHE
            settings.allowFileAccess = false
            settings.builtInZoomControls = false
            webChromeClient = WebChromeClient()
            webViewClient = object : WebViewClient() {
                override fun onPageFinished(view: WebView?, url: String?) {
                    pageReady = true
                }
            }
            addJavascriptInterface(NativeBridge(), "AndroidBridge")
        }
        root.addView(
            webView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )

        // Apply systemBars + IME insets cleanly on Android 15 (eliminates bottom white bar & keyboard overlap)
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            view.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            insets
        }

        setContentView(root)
        ViewCompat.requestApplyInsets(root)
        webView.loadUrl("file:///android_asset/index.html")
    }

    private fun configureSystemBars() {
        val isNight = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) ==
            Configuration.UI_MODE_NIGHT_YES
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.isAppearanceLightStatusBars = !isNight
        controller.isAppearanceLightNavigationBars = !isNight
    }

    override fun onResume() {
        super.onResume()
        if (pageReady) {
            val cached = buildStateJson()
            runOnUiThread {
                webView.evaluateJavascript("window.__onAppResume && window.__onAppResume($cached);", null)
            }
        }
    }

    override fun onPause() {
        super.onPause()
        MemoWidgetProvider.updateAllWidgets(this)
    }

    override fun onDestroy() {
        super.onDestroy()
        scope.cancel()
        webView.destroy()
    }

    private fun buildStateJson(): String {
        val cfg = store.loadConfig()
        return JSONObject().apply {
            put("configured", cfg.isConfigured())
            put("config", cfg.toJson())
            put("items", store.loadItems().toJsonArray())
            put("lastSync", store.getLastSync())
            put("todoValue", MemoConstants.STATUS_TODO)
            put("doneValue", MemoConstants.STATUS_DONE)
        }.toString()
    }

    private fun resolveRecordId(id: String): String = tempIdMap[id] ?: id

    inner class NativeBridge {

        @JavascriptInterface
        fun getInitialState(): String = buildStateJson()

        @JavascriptInterface
        fun call(callId: String, action: String, payloadJson: String) {
            scope.launch {
                val payload = try {
                    JSONObject(payloadJson.ifBlank { "{}" })
                } catch (_: Exception) {
                    JSONObject()
                }
                val result = handleAction(action, payload)
                val quotedId = JSONObject.quote(callId)
                val resultStr = result.toString()
                runOnUiThread {
                    if (!isFinishing && !isDestroyed) {
                        webView.evaluateJavascript(
                            "window.__nativeResolve && window.__nativeResolve($quotedId, $resultStr);",
                            null
                        )
                    }
                }
            }
        }
    }

    private fun handleAction(action: String, payload: JSONObject): JSONObject {
        return try {
            when (action) {
                "sync" -> {
                    val items = api.listActiveMemos()
                    MemoWidgetProvider.updateAllWidgets(this)
                    JSONObject().apply {
                        put("ok", true)
                        put("items", items.toJsonArray())
                        put("lastSync", store.getLastSync())
                    }
                }
                "add" -> {
                    val content = payload.optString("content", "").trim()
                    val pinned = payload.optBoolean("pinned", false)
                    val tempId = payload.optString("tempId", "")
                    if (tempId.isNotBlank() && content.isNotBlank()) {
                        store.upsertItem(
                            MemoItem(tempId, content, MemoConstants.STATUS_TODO, pinned, System.currentTimeMillis())
                        )
                        MemoWidgetProvider.updateAllWidgets(this)
                    }
                    try {
                        val item = api.createMemo(content, pinned)
                        if (tempId.isNotBlank()) {
                            if (item.recordId.isNotBlank()) tempIdMap[tempId] = item.recordId
                            store.removeIds(setOf(tempId))
                        }
                        store.upsertItem(item)
                        MemoWidgetProvider.updateAllWidgets(this)
                        JSONObject().apply {
                            put("ok", true)
                            put("item", item.toJson())
                            put("items", store.loadItems().toJsonArray())
                            put("lastSync", store.getLastSync())
                        }
                    } catch (e: Exception) {
                        if (tempId.isNotBlank()) {
                            store.removeIds(setOf(tempId))
                            MemoWidgetProvider.updateAllWidgets(this)
                        }
                        throw e
                    }
                }
                "toggleStatus" -> {
                    val rid = resolveRecordId(payload.optString("recordId", ""))
                    val status = payload.optString("status", MemoConstants.STATUS_DONE)
                    val prev = store.loadItems().firstOrNull { it.recordId == rid }
                    if (prev != null) {
                        store.upsertItem(prev.copy(status = status))
                        MemoWidgetProvider.updateAllWidgets(this)
                    }
                    try {
                        val item = api.updateMemo(rid, status = status)
                        MemoWidgetProvider.updateAllWidgets(this)
                        JSONObject().apply {
                            put("ok", true)
                            put("item", item.toJson())
                            put("lastSync", store.getLastSync())
                        }
                    } catch (e: Exception) {
                        if (prev != null) {
                            store.upsertItem(prev)
                            MemoWidgetProvider.updateAllWidgets(this)
                        }
                        throw e
                    }
                }
                "togglePin" -> {
                    val rid = resolveRecordId(payload.optString("recordId", ""))
                    val pinned = payload.optBoolean("pinned", false)
                    val prev = store.loadItems().firstOrNull { it.recordId == rid }
                    if (prev != null) {
                        store.upsertItem(prev.copy(pinned = pinned))
                        MemoWidgetProvider.updateAllWidgets(this)
                    }
                    try {
                        val item = api.updateMemo(rid, pinned = pinned)
                        MemoWidgetProvider.updateAllWidgets(this)
                        JSONObject().apply {
                            put("ok", true)
                            put("item", item.toJson())
                            put("lastSync", store.getLastSync())
                        }
                    } catch (e: Exception) {
                        if (prev != null) {
                            store.upsertItem(prev)
                            MemoWidgetProvider.updateAllWidgets(this)
                        }
                        throw e
                    }
                }
                "edit" -> {
                    val rid = resolveRecordId(payload.optString("recordId", ""))
                    val content = payload.optString("content", "").trim()
                    val prev = store.loadItems().firstOrNull { it.recordId == rid }
                    if (prev != null && content.isNotBlank()) {
                        store.upsertItem(prev.copy(content = content))
                        MemoWidgetProvider.updateAllWidgets(this)
                    }
                    try {
                        val item = api.updateMemo(rid, content = content)
                        MemoWidgetProvider.updateAllWidgets(this)
                        JSONObject().apply {
                            put("ok", true)
                            put("item", item.toJson())
                            put("lastSync", store.getLastSync())
                        }
                    } catch (e: Exception) {
                        if (prev != null) {
                            store.upsertItem(prev)
                            MemoWidgetProvider.updateAllWidgets(this)
                        }
                        throw e
                    }
                }
                "delete" -> {
                    val rid = resolveRecordId(payload.optString("recordId", ""))
                    val prev = store.loadItems().firstOrNull { it.recordId == rid }
                    store.removeIds(setOf(rid))
                    MemoWidgetProvider.updateAllWidgets(this)
                    try {
                        api.deleteMemo(rid)
                        MemoWidgetProvider.updateAllWidgets(this)
                        JSONObject().apply {
                            put("ok", true)
                            put("lastSync", store.getLastSync())
                        }
                    } catch (e: Exception) {
                        if (prev != null) {
                            store.upsertItem(prev)
                            MemoWidgetProvider.updateAllWidgets(this)
                        }
                        throw e
                    }
                }
                "archive" -> {
                    val arr = payload.optJSONArray("recordIds") ?: JSONArray()
                    val ids = ArrayList<String>(arr.length())
                    for (i in 0 until arr.length()) {
                        val id = resolveRecordId(arr.optString(i, ""))
                        if (id.isNotBlank()) ids.add(id)
                    }
                    val prevAll = store.loadItems()
                    store.removeIds(ids.toSet())
                    MemoWidgetProvider.updateAllWidgets(this)
                    try {
                        val count = api.archiveMemos(ids)
                        MemoWidgetProvider.updateAllWidgets(this)
                        JSONObject().apply {
                            put("ok", true)
                            put("count", count)
                            put("lastSync", store.getLastSync())
                        }
                    } catch (e: Exception) {
                        store.replaceAll(prevAll, store.getLastSync())
                        MemoWidgetProvider.updateAllWidgets(this)
                        throw e
                    }
                }
                "saveConfig" -> {
                    val rawCfg = FeishuConfig(
                        appId = payload.optString("app_id", "").trim(),
                        appSecret = payload.optString("app_secret", "").trim(),
                        appToken = payload.optString("app_token", "").trim(),
                        tableId = payload.optString("table_id", "").trim()
                    )
                    if (!rawCfg.isConfigured()) {
                        return JSONObject().apply {
                            put("ok", false)
                            put("error", "请完整填写 App ID、App Secret 以及多维表格链接")
                        }
                    }
                    val check = api.testAndResolve(rawCfg)
                    val resolvedCfg = rawCfg.copy(
                        appToken = check.resolvedAppToken,
                        tableId = check.resolvedTableId
                    )
                    store.saveConfig(resolvedCfg)
                    val items = api.listActiveMemos()
                    MemoWidgetProvider.updateAllWidgets(this)
                    JSONObject().apply {
                        put("ok", true)
                        put("config", resolvedCfg.toJson())
                        put("items", items.toJsonArray())
                        put("lastSync", store.getLastSync())
                        if (check.missingFields.isNotEmpty()) {
                            put("warning", "连接成功，但表格缺少推荐字段：${check.missingFields.joinToString("、")}")
                        }
                    }
                }
                else -> JSONObject().apply {
                    put("ok", false)
                    put("error", "未知操作：$action")
                }
            }
        } catch (e: Exception) {
            JSONObject().apply {
                put("ok", false)
                put("error", e.message ?: "操作失败")
            }
        }
    }
}

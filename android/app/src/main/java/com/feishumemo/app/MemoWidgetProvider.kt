package com.feishumemo.app

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.widget.RemoteViews
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

class MemoWidgetProvider : AppWidgetProvider() {

    override fun onUpdate(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetIds: IntArray
    ) {
        for (id in appWidgetIds) {
            renderWidget(context, appWidgetManager, id)
        }
        // Trigger a silent background refresh when widget updates
        val pendingResult = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val store = MemoStore(context)
                if (store.loadConfig().isConfigured()) {
                    FeishuApi(store).listActiveMemos()
                    updateAllWidgets(context)
                }
            } catch (_: Exception) {
            } finally {
                pendingResult.finish()
            }
        }
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        when (intent.action) {
            ACTION_TOGGLE_ITEM -> {
                val recordId = intent.getStringExtra(EXTRA_RECORD_ID).orEmpty()
                if (recordId.isBlank()) return
                handleInPlaceToggle(context, recordId)
            }
            ACTION_REFRESH_WIDGET -> {
                handleManualRefresh(context)
            }
        }
    }

    private fun handleInPlaceToggle(context: Context, recordId: String) {
        val store = MemoStore(context)
        val items = store.loadItems()
        val target = items.firstOrNull { it.recordId == recordId } ?: return
        val newStatus = if (target.isDone) MemoConstants.STATUS_TODO else MemoConstants.STATUS_DONE

        // 0ms optimistic local update right on Home Screen
        store.upsertItem(target.copy(status = newStatus))
        updateAllWidgets(context)

        val pendingResult = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                FeishuApi(store).updateMemo(recordId, status = newStatus)
                updateAllWidgets(context)
            } catch (_: Exception) {
                // Revert if network failed
                store.upsertItem(target)
                updateAllWidgets(context)
            } finally {
                pendingResult.finish()
            }
        }
    }

    private fun handleManualRefresh(context: Context) {
        val store = MemoStore(context)
        if (!store.loadConfig().isConfigured()) {
            updateAllWidgets(context, statusOverride = "请先点标题配置飞书同步")
            return
        }
        // Immediate visual feedback so tapping the refresh icon is unmistakably responsive
        updateAllWidgets(context, statusOverride = "正在同步飞书…")

        val pendingResult = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                FeishuApi(store).listActiveMemos()
                updateAllWidgets(context)
            } catch (e: Exception) {
                val msg = (e.message ?: "网络异常").take(24)
                updateAllWidgets(context, statusOverride = "同步失败：$msg")
            } finally {
                pendingResult.finish()
            }
        }
    }

    companion object {
        const val ACTION_TOGGLE_ITEM = "com.feishumemo.app.ACTION_TOGGLE_ITEM"
        const val ACTION_REFRESH_WIDGET = "com.feishumemo.app.ACTION_REFRESH_WIDGET"
        const val EXTRA_RECORD_ID = "extra_record_id"
        private val mainHandler = Handler(Looper.getMainLooper())

        fun updateAllWidgets(context: Context, statusOverride: String? = null) {
            val appCtx = context.applicationContext
            val mgr = AppWidgetManager.getInstance(appCtx)
            val cn = ComponentName(appCtx, MemoWidgetProvider::class.java)
            val ids = mgr.getAppWidgetIds(cn)
            if (ids.isEmpty()) return
            for (id in ids) {
                renderWidget(appCtx, mgr, id, statusOverride)
            }
            mgr.notifyAppWidgetViewDataChanged(ids, R.id.widget_list)
            // Follow-up notify prevents tablet launcher race between updateAppWidget and RemoteViewsService
            mainHandler.postDelayed({
                try {
                    val freshIds = mgr.getAppWidgetIds(cn)
                    if (freshIds.isNotEmpty()) {
                        mgr.notifyAppWidgetViewDataChanged(freshIds, R.id.widget_list)
                    }
                } catch (_: Exception) {
                }
            }, 160L)
        }

        private fun renderWidget(
            context: Context,
            appWidgetManager: AppWidgetManager,
            appWidgetId: Int,
            statusOverride: String? = null
        ) {
            val store = MemoStore(context)
            val cfg = store.loadConfig()
            val items = store.loadItems()
            val todoCount = items.count { !it.isDone }

            val views = RemoteViews(context.packageName, R.layout.widget_memo)
            views.setTextViewText(R.id.widget_count, todoCount.toString())

            val footerText = when {
                !statusOverride.isNullOrBlank() -> statusOverride
                !cfg.isConfigured() -> "点击标题配置飞书同步"
                else -> {
                    val ts = store.getLastSync()
                    if (ts > 0L) {
                        val fmt = SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(ts))
                        "轻触条目直接勾选 · $fmt 已同步"
                    } else {
                        "轻触条目直接勾选"
                    }
                }
            }
            views.setTextViewText(R.id.widget_footer, footerText)

            // Header -> open MainActivity
            val openAppIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val openAppPi = PendingIntent.getActivity(
                context,
                1001,
                openAppIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            views.setOnClickPendingIntent(R.id.widget_header_open, openAppPi)
            views.setOnClickPendingIntent(R.id.widget_empty, openAppPi)

            // "+" button -> launch transparent QuickAddActivity bottom sheet
            val quickAddIntent = Intent(context, QuickAddActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            }
            val quickAddPi = PendingIntent.getActivity(
                context,
                1002,
                quickAddIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            views.setOnClickPendingIntent(R.id.widget_add_btn, quickAddPi)

            // Refresh icon -> broadcast manual refresh
            val refreshIntent = Intent(context, MemoWidgetProvider::class.java).apply {
                action = ACTION_REFRESH_WIDGET
            }
            val refreshPi = PendingIntent.getBroadcast(
                context,
                1003,
                refreshIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            views.setOnClickPendingIntent(R.id.widget_refresh_btn, refreshPi)

            // Bind RemoteViewsService to ListView
            val serviceIntent = Intent(context, MemoWidgetService::class.java).apply {
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
                data = Uri.parse(toUri(Intent.URI_INTENT_SCHEME))
            }
            views.setRemoteAdapter(R.id.widget_list, serviceIntent)
            views.setEmptyView(R.id.widget_list, R.id.widget_empty)

            // Explicit PendingIntent template with FLAG_MUTABLE (Android 14/15 compliant)
            val toggleTemplate = Intent(context, MemoWidgetProvider::class.java).apply {
                action = ACTION_TOGGLE_ITEM
            }
            val togglePi = PendingIntent.getBroadcast(
                context,
                1004,
                toggleTemplate,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE
            )
            views.setPendingIntentTemplate(R.id.widget_list, togglePi)

            appWidgetManager.updateAppWidget(appWidgetId, views)
        }
    }
}

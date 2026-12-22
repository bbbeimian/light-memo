package com.feishumemo.app

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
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
        val pendingResult = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val store = MemoStore(context)
                if (store.loadConfig().isConfigured()) {
                    FeishuApi(store).listActiveMemos()
                }
                updateAllWidgets(context)
            } catch (_: Exception) {
                updateAllWidgets(context)
            } finally {
                pendingResult.finish()
            }
        }
    }

    companion object {
        const val ACTION_TOGGLE_ITEM = "com.feishumemo.app.ACTION_TOGGLE_ITEM"
        const val ACTION_REFRESH_WIDGET = "com.feishumemo.app.ACTION_REFRESH_WIDGET"
        const val EXTRA_RECORD_ID = "extra_record_id"

        fun updateAllWidgets(context: Context) {
            val mgr = AppWidgetManager.getInstance(context)
            val cn = ComponentName(context, MemoWidgetProvider::class.java)
            val ids = mgr.getAppWidgetIds(cn)
            if (ids.isEmpty()) return
            for (id in ids) {
                renderWidget(context, mgr, id)
            }
            mgr.notifyAppWidgetViewDataChanged(ids, R.id.widget_list)
        }

        private fun renderWidget(
            context: Context,
            appWidgetManager: AppWidgetManager,
            appWidgetId: Int
        ) {
            val store = MemoStore(context)
            val cfg = store.loadConfig()
            val items = store.loadItems()
            val todoCount = items.count { !it.isDone }

            val views = RemoteViews(context.packageName, R.layout.widget_memo)
            views.setTextViewText(R.id.widget_count, todoCount.toString())

            val footerText = if (!cfg.isConfigured()) {
                "点击标题配置飞书同步"
            } else {
                val ts = store.getLastSync()
                if (ts > 0L) {
                    val fmt = SimpleDateFormat("HH:mm", Locale.getDefault()).format(Date(ts))
                    "轻触条目直接勾选 · $fmt 已同步"
                } else {
                    "轻触条目直接勾选"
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

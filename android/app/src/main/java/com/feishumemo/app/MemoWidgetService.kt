package com.feishumemo.app

import android.content.Context
import android.content.Intent
import android.os.Binder
import android.widget.RemoteViews
import android.widget.RemoteViewsService

/**
 * Fallback RemoteViewsService for Android 8-11 (API 26-30).
 * Android 12+ uses atomic RemoteViews.RemoteCollectionItems directly in MemoWidgetProvider.
 */
class MemoWidgetService : RemoteViewsService() {
    override fun onGetViewFactory(intent: Intent): RemoteViewsFactory {
        return MemoWidgetFactory(applicationContext)
    }
}

private class MemoWidgetFactory(private val context: Context) : RemoteViewsService.RemoteViewsFactory {
    private val store = MemoStore(context)
    private var items: List<MemoItem> = emptyList()

    override fun onCreate() {
        items = store.loadItems()
    }

    override fun onDataSetChanged() {
        val identity = Binder.clearCallingIdentity()
        try {
            items = store.loadItems()
        } finally {
            Binder.restoreCallingIdentity(identity)
        }
    }

    override fun onDestroy() {
        items = emptyList()
    }

    override fun getCount(): Int = items.size

    override fun getViewAt(position: Int): RemoteViews {
        val item = items.getOrNull(position)
            ?: return RemoteViews(context.packageName, R.layout.widget_memo_item)
        return MemoWidgetProvider.buildItemRemoteView(context, item)
    }

    override fun getLoadingView(): RemoteViews? = null
    override fun getViewTypeCount(): Int = 1
    override fun getItemId(position: Int): Long {
        val id = items.getOrNull(position)?.recordId ?: return position.toLong()
        return (id.hashCode().toLong() shl 16) or (position.toLong() and 0xFFFFL)
    }
    override fun hasStableIds(): Boolean = true
}

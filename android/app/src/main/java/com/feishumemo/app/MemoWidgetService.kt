package com.feishumemo.app

import android.content.Context
import android.content.Intent
import android.graphics.Paint
import android.os.Binder
import android.widget.RemoteViews
import android.widget.RemoteViewsService
import androidx.core.content.ContextCompat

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
        val rv = RemoteViews(context.packageName, R.layout.widget_memo_item)
        if (position !in items.indices) return rv
        val item = items[position]

        val iconRes = when {
            item.isDone -> R.drawable.ic_check_done
            item.pinned -> R.drawable.ic_check_pinned
            else -> R.drawable.ic_check_todo
        }
        rv.setImageViewResource(R.id.item_check_icon, iconRes)
        rv.setTextViewText(R.id.item_text, item.content)

        val textColor = ContextCompat.getColor(
            context,
            if (item.isDone) R.color.widget_done else R.color.widget_text
        )
        rv.setTextColor(R.id.item_text, textColor)
        val flags = if (item.isDone) {
            Paint.STRIKE_THRU_TEXT_FLAG or Paint.ANTI_ALIAS_FLAG
        } else {
            Paint.ANTI_ALIAS_FLAG
        }
        rv.setInt(R.id.item_text, "setPaintFlags", flags)

        // Tap row directly on the Home Screen to toggle todo <-> done in-place!
        val fillIn = Intent().apply {
            putExtra(MemoWidgetProvider.EXTRA_RECORD_ID, item.recordId)
        }
        rv.setOnClickFillInIntent(R.id.widget_item_row, fillIn)
        return rv
    }

    override fun getLoadingView(): RemoteViews? = null
    override fun getViewTypeCount(): Int = 1
    override fun getItemId(position: Int): Long =
        items.getOrNull(position)?.recordId?.hashCode()?.toLong() ?: position.toLong()
    override fun hasStableIds(): Boolean = true
}

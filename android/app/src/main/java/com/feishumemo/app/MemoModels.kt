package com.feishumemo.app

import org.json.JSONArray
import org.json.JSONObject

object MemoConstants {
    const val FIELD_CONTENT = "待办内容"
    const val FIELD_STATUS = "状态"
    const val FIELD_PINNED = "置顶"
    const val FIELD_CREATED_AT = "创建时间"

    const val STATUS_TODO = "待办"
    const val STATUS_DONE = "已完成"
    const val STATUS_ARCHIVED = "已归档"
}

data class FeishuConfig(
    val appId: String = "",
    val appSecret: String = "",
    val appToken: String = "",
    val tableId: String = ""
) {
    fun isConfigured(): Boolean {
        return appId.isNotBlank() &&
            !appId.startsWith("cli_xxxx") &&
            appSecret.isNotBlank() &&
            !appSecret.startsWith("xxxx") &&
            appToken.isNotBlank() &&
            !appToken.startsWith("bascnxxxx")
    }

    fun toJson(): JSONObject = JSONObject().apply {
        put("app_id", appId)
        put("app_secret", appSecret)
        put("app_token", appToken)
        put("table_id", tableId)
    }
}

data class MemoItem(
    val recordId: String,
    val content: String,
    val status: String = MemoConstants.STATUS_TODO,
    val pinned: Boolean = false,
    val createdAt: Long = 0L
) {
    val isDone: Boolean get() = status == MemoConstants.STATUS_DONE

    fun toJson(): JSONObject = JSONObject().apply {
        put("recordId", recordId)
        put("content", content)
        put("status", status)
        put("pinned", pinned)
        put("createdAt", createdAt)
    }

    companion object {
        fun fromJson(obj: JSONObject): MemoItem = MemoItem(
            recordId = obj.optString("recordId", ""),
            content = obj.optString("content", ""),
            status = obj.optString("status", MemoConstants.STATUS_TODO)
                .ifBlank { MemoConstants.STATUS_TODO },
            pinned = obj.optBoolean("pinned", false),
            createdAt = obj.optLong("createdAt", 0L)
        )
    }
}

fun sortMemos(items: List<MemoItem>): List<MemoItem> {
    return items.sortedWith(
        compareBy<MemoItem>(
            { if (it.isDone) 1 else 0 },
            { if (it.pinned) 0 else 1 },
            { -it.createdAt }
        )
    )
}

fun List<MemoItem>.toJsonArray(): JSONArray {
    val arr = JSONArray()
    forEach { arr.put(it.toJson()) }
    return arr
}

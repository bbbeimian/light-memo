package com.feishumemo.app

import android.content.Intent
import android.os.Bundle
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.EditText
import android.widget.ImageButton
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class QuickAddActivity : AppCompatActivity() {

    private lateinit var store: MemoStore
    private lateinit var api: FeishuApi
    private var pinned = false
    private var submitting = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        store = MemoStore(this)
        api = FeishuApi(store)

        if (!store.loadConfig().isConfigured()) {
            Toast.makeText(this, "请先配置飞书多维表格参数", Toast.LENGTH_SHORT).show()
            startActivity(Intent(this, MainActivity::class.java))
            finish()
            return
        }

        setContentView(R.layout.activity_quick_add)

        val backdrop = findViewById<View>(R.id.quick_add_backdrop)
        val card = findViewById<View>(R.id.quick_add_card)
        val input = findViewById<EditText>(R.id.quick_input)
        val pinToggle = findViewById<TextView>(R.id.quick_pin_toggle)
        val sendBtn = findViewById<ImageButton>(R.id.quick_send_btn)

        // Cap card width nicely on wide tablet screens so it floats cleanly above the keyboard
        val density = resources.displayMetrics.density
        val maxCardWidthPx = (560 * density).toInt()
        val horizontalPadPx = (12 * density).toInt()
        val availWidth = resources.displayMetrics.widthPixels - horizontalPadPx * 2
        if (availWidth > maxCardWidthPx) {
            val lp = card.layoutParams
            lp.width = maxCardWidthPx
            card.layoutParams = lp
        }

        // Lift the quick-add card cleanly above the IME keyboard on Android 15 edge-to-edge
        ViewCompat.setOnApplyWindowInsetsListener(backdrop) { view, insets ->
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            val bottomInset = maxOf(ime.bottom, bars.bottom)
            view.setPadding(
                horizontalPadPx + bars.left,
                bars.top,
                horizontalPadPx + bars.right,
                bottomInset
            )
            insets
        }
        ViewCompat.requestApplyInsets(backdrop)

        backdrop.setOnClickListener { finish() }
        card.setOnClickListener { /* consume click inside sheet */ }

        pinToggle.setOnClickListener {
            pinned = !pinned
            pinToggle.text = if (pinned) "★ 已置顶" else "☆ 置顶"
            pinToggle.setTextColor(
                ContextCompat.getColor(
                    this,
                    if (pinned) R.color.pin else R.color.widget_muted
                )
            )
        }

        val submit = {
            val text = input.text.toString().trim()
            if (text.isNotEmpty() && !submitting) {
                submitting = true
                submitQuickMemo(text, pinned)
            }
        }

        sendBtn.setOnClickListener { submit() }
        input.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_SEND || actionId == EditorInfo.IME_ACTION_DONE) {
                submit()
                true
            } else {
                false
            }
        }

        input.requestFocus()
        input.postDelayed({
            val imm = getSystemService(INPUT_METHOD_SERVICE) as? InputMethodManager
            imm?.showSoftInput(input, InputMethodManager.SHOW_IMPLICIT)
        }, 80)
    }

    private fun submitQuickMemo(content: String, isPinned: Boolean) {
        val tempId = "tmp_${System.currentTimeMillis()}"
        val optimistic = MemoItem(
            recordId = tempId,
            content = content,
            status = MemoConstants.STATUS_TODO,
            pinned = isPinned,
            createdAt = System.currentTimeMillis()
        )
        // Optimistic immediate widget update & close sheet for snappy UX
        store.upsertItem(optimistic)
        MemoWidgetProvider.updateAllWidgets(this)
        finish()

        val appCtx = applicationContext
        CoroutineScope(Dispatchers.IO).launch {
            try {
                val created = api.createMemo(content, isPinned)
                store.removeIds(setOf(tempId))
                store.upsertItem(created)
                MemoWidgetProvider.updateAllWidgets(appCtx)
            } catch (e: Exception) {
                store.removeIds(setOf(tempId))
                MemoWidgetProvider.updateAllWidgets(appCtx)
                withContext(Dispatchers.Main) {
                    Toast.makeText(appCtx, "写入飞书失败：${e.message}", Toast.LENGTH_LONG).show()
                }
            }
        }
    }
}

package com.easoft.momoagent

import android.accessibilityservice.AccessibilityService
import android.os.Bundle
import android.telecom.TelecomManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo

/** Only handles a foreground phone dialog during an explicitly started session. */
class UssdAccessibilityService : AccessibilityService() {
    companion object {
        var connected = false
            private set
        private var activeService: UssdAccessibilityService? = null

        fun cancelCarrierPrompt(): Boolean = activeService?.cancelCarrierPrompt() == true
    }

    override fun onServiceConnected() {
        connected = true
        activeService = this
        UssdSession.initialize(applicationContext)
    }

    private fun cancelCarrierPrompt(): Boolean {
        val telecom = getSystemService(TelecomManager::class.java)
        val allowed = listOfNotNull("com.android.phone", "com.android.server.telecom", telecom?.defaultDialerPackage).toSet()
        val root = rootInActiveWindow ?: return false
        if (root.packageName?.toString() !in allowed) return false
        val nodes = mutableListOf<AccessibilityNodeInfo>()
        fun visit(node: AccessibilityNodeInfo) {
            if (nodes.size >= 200) return
            nodes.add(node)
            for (i in 0 until node.childCount) node.getChild(i)?.let { visit(it) }
        }
        visit(root)
        val cancel = nodes.firstOrNull {
            it.isClickable && it.isEnabled && it.isVisibleToUser &&
                it.text?.toString()?.trim()?.equals("cancel", ignoreCase = true) == true
        }
        if (cancel?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true) return true
        return performGlobalAction(GLOBAL_ACTION_BACK)
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (!UssdSession.observing) return
        val telecom = getSystemService(TelecomManager::class.java)
        val allowed = listOfNotNull("com.android.phone", "com.android.server.telecom", telecom?.defaultDialerPackage).toSet()
        if (event?.packageName?.toString() !in allowed) return
        val root = rootInActiveWindow ?: return
        if (root.packageName?.toString() !in allowed) return

        val nodes = mutableListOf<AccessibilityNodeInfo>()
        fun visit(node: AccessibilityNodeInfo) {
            if (nodes.size >= 200) return
            nodes.add(node)
            for (i in 0 until node.childCount) node.getChild(i)?.let { visit(it) }
        }
        visit(root)
        // Check protected fields before reading any text. Never read editable values.
        if (nodes.any { it.isPassword && it.isVisibleToUser }) {
            UssdSession.observeAuthorization()
            return
        }
        val prompt = nodes.filter { it.isVisibleToUser && !it.isEditable && it.className?.toString() != "android.widget.EditText" }
            .mapNotNull { it.text?.toString() }.joinToString("\n")
        val inputs = nodes.filter { it.isEditable && it.isEnabled && it.isVisibleToUser }
        // MTN can render the completed cash-in receipt as a full-screen result
        // instead of a dialog. Once the PIN screen was observed, the receipt
        // itself is sufficient evidence; do not require an OK/Close button.
        if (inputs.isEmpty() && UssdSession.isPremiumPayment && UssdSession.authorizationSeen) {
            val outcome = UssdResultPolicy.outcome(prompt, UssdSession.phone, UssdSession.amount,
                UssdSession.referenceSubmitted, UssdSession.authorizationSeen, UssdSession.isFinancialService, true)
            if (outcome != null) {
                try { UssdSession.complete(outcome, UssdResultPolicy.transactionId(prompt)) } catch (_: Exception) { UssdSession.pause("needs_attention") }
                return
            }
        }
        if (UssdSession.referenceSubmitted && Regex("\\b(pin|password|passcode)\\b", RegexOption.IGNORE_CASE).containsMatchIn(prompt) && inputs.isNotEmpty()) {
            UssdSession.observeAuthorization()
            return
        }
        val isDialog = nodes.any { it.isClickable && it.isVisibleToUser && it.text?.toString()?.trim()?.lowercase() in setOf("cancel", "dismiss", "ok", "close", "done") }
        if (inputs.isEmpty() && isDialog && (UssdSession.index > 0 || UssdSession.isService)) {
            if (UssdSession.isService && !UssdSession.isFinancialService) {
                // The carrier displays balances/statements directly. Never turn an
                // auxiliary response into a cash-in/out payment receipt.
                val terminal = nodes.any { it.isClickable && it.isVisibleToUser && it.text?.toString()?.trim()?.lowercase() in setOf("ok", "close", "done", "dismiss") }
                if (terminal) UssdSession.finish("completed")
                return
            }
            val outcome = UssdResultPolicy.outcome(prompt, UssdSession.phone, UssdSession.amount,
                UssdSession.referenceSubmitted, UssdSession.authorizationSeen, UssdSession.isFinancialService, UssdSession.isPremiumPayment)
            if (outcome != null) {
                try { UssdSession.complete(outcome, UssdResultPolicy.transactionId(prompt)) } catch (_: Exception) { UssdSession.pause("needs_attention") }
                return
            }
            if (UssdSession.isPremiumPayment) {
                val terminal = nodes.any { it.isClickable && it.isVisibleToUser && it.text?.toString()?.trim()?.lowercase() in setOf("ok", "close", "done", "dismiss") }
                if (terminal) {
                    UssdSession.finish("completed")
                    return
                }
            }
            if (UssdSession.authorizationSeen) UssdSession.pause("needs_attention")
        }
        // Continue observing terminal results after PIN hand-off; never enter anything then.
        if (UssdSession.status != "running") return
        if (prompt == UssdSession.lastPrompt) return
        val step = UssdSession.steps.getOrNull(UssdSession.index) ?: return
        val allowBundleMenu = UssdSession.serviceAction == "BUNDLE" && step.replyKind == "menu_option"
        if (UssdFlowPolicy.needsUser(prompt, step.confirmPhone, allowBundleMenu)) {
            UssdSession.pause("awaiting_authorization")
            return
        }
        if (inputs.isEmpty()) return // The carrier may still be loading.
        if (inputs.size != 1) { UssdSession.pause("needs_attention"); return }
        // USSD reply dialogs have a cancel/dismiss action; ordinary dialer fields must not be filled.
        if (nodes.none { it.isClickable && it.isVisibleToUser && it.text?.toString()?.trim()?.lowercase() in setOf("cancel", "dismiss") }) {
            UssdSession.pause("needs_attention")
            return
        }
        if (!UssdFlowPolicy.mayReply(prompt, step.prompt, false, step.confirmPhone, step.replyKind, allowBundleMenu)) {
            UssdSession.pause("needs_attention")
            return
        }
        val button = nodes.firstOrNull {
            it.isClickable && it.isEnabled && it.isVisibleToUser &&
                it.text?.toString()?.trim()?.lowercase() in setOf("send", "reply", "next", "ok")
        }
        if (button == null) { UssdSession.pause("needs_attention"); return }
        UssdSession.lastPrompt = prompt
        val args = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, step.reply) }
        if (!inputs.single().performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) {
            UssdSession.pause("needs_attention")
            return
        }
        // Prevent duplicate events from submitting a step twice.
        if (!button.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
            UssdSession.pause("needs_attention")
            return
        }
        UssdSession.advance()
    }

    override fun onInterrupt() { UssdSession.finish("stopped") }
    override fun onDestroy() {
        connected = false
        if (activeService === this) activeService = null
        if (UssdSession.observing) UssdSession.finish("stopped")
        super.onDestroy()
    }
}

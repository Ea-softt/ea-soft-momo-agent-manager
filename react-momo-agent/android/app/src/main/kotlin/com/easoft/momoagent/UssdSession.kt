package com.easoft.momoagent

import android.os.Handler
import android.os.Looper
import android.content.Context
import android.content.SharedPreferences
import com.getcapacitor.JSObject

data class UssdStep(val prompt: String, val reply: String, val confirmPhone: Boolean = false, val replyKind: String = "")

/** Main-thread-only, transient session. Never stores a PIN or full carrier receipt. */
object UssdSession {
    private var receipts: SharedPreferences? = null
    var onChanged: (() -> Unit)? = null
    var recordReference = ""
        private set
    var phone = ""
        private set
    var amount = ""
        private set
    var referenceSubmitted = false
        private set
    var authorizationSeen = false
        private set
    var serviceAction = ""
        private set
    val isService get() = serviceAction.isNotEmpty()
    val isFinancialService get() = serviceAction in setOf("PAY_TO_AGENT", "AIRTIME", "BUNDLE", "WITHDRAW_COMMISSION", "PREMIUM_CASH_IN") && recordReference.isNotEmpty()
    val isPremiumPayment get() = serviceAction == "PREMIUM_CASH_IN"
    fun observeAuthorization() { authorizationSeen = true; pause("awaiting_authorization") }
    val observing get() = status in setOf("running", "awaiting_authorization", "needs_attention", "timed_out") && (recordReference.isNotEmpty() || isService)
    fun initialize(context: Context) { receipts = context.getSharedPreferences("ussd_result", Context.MODE_PRIVATE) }
    fun snapshot(): JSObject = JSObject().put("status", status)
        .put("recordReference", receipts?.getString("record", "") ?: "")
        .put("outcome", receipts?.getString("outcome", "") ?: "")
        .put("transactionId", receipts?.getString("transactionId", "") ?: "").put("serviceAction", serviceAction)
    fun acknowledge(reference: String) {
        if (receipts?.getString("record", "") == reference) check(receipts!!.edit().clear().commit()) { "Could not acknowledge saved result" }
    }
    fun complete(outcome: String, transactionId: String? = null) {
        if (!observing) return
        check(!isService || isFinancialService) { "Read-only service results are not payment receipts" }
        val editor = receipts!!.edit().putString("record", recordReference).putString("outcome", outcome)
        if (!transactionId.isNullOrEmpty()) editor.putString("transactionId", transactionId)
        check(editor.commit()) { "Could not retain carrier result" }
        finish(if (outcome == "SUCCESSFUL") "successful" else "failed")
    }
    var status = "idle"
        private set
    var steps: List<UssdStep> = emptyList()
        private set
    var index = 0
        private set
    var lastPrompt = ""
    private val handler = Handler(Looper.getMainLooper())
    private val timeout = Runnable { pause("timed_out") }

    fun start(newSteps: List<UssdStep>, reference: String, customer: String, value: String) {
        if (isPremiumPayment) {
            val rec = recordReference
            if (rec.isNotEmpty()) acknowledge(rec)
            finish("stopped")
        }
        val savedRecord = receipts?.getString("record", "") ?: ""
        val savedAction = receipts?.getString("serviceAction", "") ?: ""
        if (savedAction == "PREMIUM_CASH_IN" && savedRecord.isNotEmpty()) {
            acknowledge(savedRecord)
        }
        check(!observing) { "A USSD transaction is already running" }
        check(receipts?.getString("record", "").isNullOrEmpty()) { "Save the previous carrier result before starting another transaction" }
        recordReference = reference
        serviceAction = ""
        phone = customer
        amount = value
        referenceSubmitted = false
        authorizationSeen = false
        steps = newSteps
        index = 0
        lastPrompt = ""
        status = "running"
        handler.postDelayed(timeout, 120_000)
        onChanged?.invoke()
    }

    fun startService(action: String, plan: AgentServicePlan, customer: String, value: String, reference: String = "") {
        if (isPremiumPayment && action != "PREMIUM_CASH_IN") {
            val rec = recordReference
            if (rec.isNotEmpty()) acknowledge(rec)
            finish("stopped")
        }
        start(plan.steps, reference, customer, value)
        serviceAction = action
        if (plan.steps.isEmpty()) { referenceSubmitted = true; pause("awaiting_authorization") }
        else onChanged?.invoke()
    }

    fun advance() {
        index++
        if (index >= steps.size) { referenceSubmitted = true; pause("awaiting_authorization") }
    }

    fun pause(newStatus: String) {
        if (status == newStatus) return
        status = newStatus
        steps = emptyList()
        onChanged?.invoke()
    }

    fun finish(newStatus: String) {
        handler.removeCallbacks(timeout)
        status = newStatus
        steps = emptyList()
        index = 0
        lastPrompt = ""
        recordReference = ""
        phone = ""
        amount = ""
        serviceAction = ""
        referenceSubmitted = false
        authorizationSeen = false
        onChanged?.invoke()
    }
}

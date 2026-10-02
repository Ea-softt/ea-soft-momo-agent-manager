package com.easoft.momoagent

import android.os.Handler
import android.os.Looper

data class UssdStep(val prompt: String, val reply: String, val confirmPhone: Boolean = false, val replyKind: String = "")

/** Main-thread-only, transient session. Never stores a PIN or a carrier receipt. */
object UssdSession {
    var status = "idle"
        private set
    var steps: List<UssdStep> = emptyList()
        private set
    var index = 0
        private set
    var lastPrompt = ""
    private val handler = Handler(Looper.getMainLooper())
    private val timeout = Runnable { finish("timed_out") }

    fun start(newSteps: List<UssdStep>) {
        check(status != "running") { "A USSD transaction is already running" }
        steps = newSteps
        index = 0
        lastPrompt = ""
        status = "running"
        handler.postDelayed(timeout, 120_000)
    }

    fun advance() {
        index++
        if (index >= steps.size) finish("awaiting_authorization")
    }

    fun finish(newStatus: String) {
        handler.removeCallbacks(timeout)
        status = newStatus
        steps = emptyList()
        index = 0
        lastPrompt = ""
    }
}

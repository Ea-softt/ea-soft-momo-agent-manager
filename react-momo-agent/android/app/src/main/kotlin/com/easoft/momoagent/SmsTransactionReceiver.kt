package com.easoft.momoagent

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.provider.Telephony
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

object SmsQueueStore {
    private const val PREFS = "easoft_sms_queue"
    private const val KEY_ITEMS = "pending_items"
    private const val MAX_ITEMS = 100

    private val PERSONAL_PHONE_RE = Regex("""^(?:\+?233|0)[235][0-9]{8}$""")
    private val MOMO_SENDER_RE = Regex(
        """(?i)^(?:mobile\s*money|m-?money|momo|mtn(?:\s*momo)?|telecel(?:\s*cash)?|vodafone(?:\s*cash)?|v-?cash|t-?cash|at(?:\s*money)?|airteltigo(?:\s*cash)?|tigocash|airtelmoney)$"""
    )
    private val MOMO_BODY_RE = Regex(
        """(?i)(?:ghs|gh[₵¢c]|ghc)\s*[0-9].*(?:transaction\s*id|financial\s+transaction|txid|balance)"""
    )

    fun isCandidateMomoSms(sender: String, body: String): Boolean {
        if (body.isBlank()) return false
        val cleanSender = sender.trim()
        val digitsOnly = cleanSender.replace("[^0-9]".toRegex(), "")
        if (PERSONAL_PHONE_RE.matches(cleanSender.replace("\\s+".toRegex(), ""))) return false
        if (cleanSender.startsWith("+233") && digitsOnly.length == 12) return false
        if (cleanSender.startsWith("0") && digitsOnly.length == 10) return false

        if (MOMO_SENDER_RE.containsMatchIn(cleanSender)) return true
        if (digitsOnly.length <= 5 && MOMO_BODY_RE.containsMatchIn(body.replace("\n", " "))) return true
        return false
    }

    @Synchronized
    fun enqueue(context: Context, sender: String, body: String, receivedAtMs: Long): JSONObject {
        val item = JSONObject()
            .put("id", UUID.randomUUID().toString())
            .put("sender", sender)
            .put("body", body)
            .put("receivedAtMs", receivedAtMs)

        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val existing = runCatching { JSONArray(prefs.getString(KEY_ITEMS, "[]") ?: "[]") }.getOrDefault(JSONArray())
        val next = JSONArray()
        val start = maxOf(0, existing.length() - (MAX_ITEMS - 1))
        for (i in start until existing.length()) {
            next.put(existing.getJSONObject(i))
        }
        next.put(item)
        prefs.edit().putString(KEY_ITEMS, next.toString()).apply()
        return item
    }

    @Synchronized
    fun getAll(context: Context): JSONArray {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return runCatching { JSONArray(prefs.getString(KEY_ITEMS, "[]") ?: "[]") }.getOrDefault(JSONArray())
    }

    @Synchronized
    fun acknowledge(context: Context, ids: Set<String>) {
        if (ids.isEmpty()) return
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val existing = runCatching { JSONArray(prefs.getString(KEY_ITEMS, "[]") ?: "[]") }.getOrDefault(JSONArray())
        val remaining = JSONArray()
        for (i in 0 until existing.length()) {
            val item = existing.optJSONObject(i) ?: continue
            if (item.optString("id") !in ids) {
                remaining.put(item)
            }
        }
        prefs.edit().putString(KEY_ITEMS, remaining.toString()).apply()
    }
}

class SmsTransactionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        val messages = Telephony.Sms.Intents.getMessagesFromIntent(intent)
        if (messages.isNullOrEmpty()) return

        val grouped = linkedMapOf<String, StringBuilder>()
        var timestampMs = System.currentTimeMillis()
        for (sms in messages) {
            val sender = sms.displayOriginatingAddress ?: sms.originatingAddress ?: ""
            val body = sms.messageBody ?: ""
            if (sms.timestampMillis > 0) timestampMs = sms.timestampMillis
            grouped.getOrPut(sender) { StringBuilder() }.append(body)
        }

        for ((sender, bodyBuilder) in grouped) {
            val fullBody = bodyBuilder.toString().trim()
            if (!SmsQueueStore.isCandidateMomoSms(sender, fullBody)) continue
            val item = SmsQueueStore.enqueue(context.applicationContext, sender, fullBody, timestampMs)
            SmsPlugin.emitIncomingSms(item)
        }
    }
}

package com.easoft.momoagent

import android.app.Activity
import android.app.AlertDialog
import android.content.Context
import android.os.Build
import android.telecom.PhoneAccount
import android.telecom.PhoneAccountHandle
import android.telecom.TelecomManager
import android.telephony.SubscriptionManager
import android.telephony.TelephonyManager
import com.getcapacitor.JSObject
import java.security.MessageDigest

/** Remembers a real phone account, not a slot number that can silently change SIM. */
class AgentSimSelection(private val activity: Activity) {
    private val preferences = activity.getSharedPreferences("agent_sim_choices", Context.MODE_PRIVATE)
    private val telecom get() = activity.getSystemService(TelecomManager::class.java)
    private var selecting = false
    private fun key(handle: PhoneAccountHandle): String {
        val value = "${handle.componentName.flattenToString()}|${handle.id}|${handle.userHandle}"
        return MessageDigest.getInstance("SHA-256").digest(value.toByteArray()).joinToString("") { "%02x".format(it.toInt() and 255) }
    }
    private fun accounts(): List<PhoneAccountHandle> = telecom?.callCapablePhoneAccounts.orEmpty().filter {
        telecom?.getPhoneAccount(it)?.hasCapabilities(PhoneAccount.CAPABILITY_SIM_SUBSCRIPTION) == true
    }
    private fun label(handle: PhoneAccountHandle, index: Int): String {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val info = runCatching {
                val subscription = activity.getSystemService(TelephonyManager::class.java).getSubscriptionId(handle)
                activity.getSystemService(SubscriptionManager::class.java).getActiveSubscriptionInfo(subscription)
            }.getOrNull()
            if (info != null && info.simSlotIndex >= 0) return "SIM ${info.simSlotIndex + 1} — ${info.displayName}"
        }
        return "Line ${index + 1} — ${telecom?.getPhoneAccount(handle)?.label ?: "Agent SIM"}"
    }
    fun summary(network: String): JSObject {
        val available = accounts()
        val selected = preferences.getString(network, "")
        val index = available.indexOfFirst { key(it) == selected }
        return JSObject().put("configured", index >= 0).put("label", if (index >= 0) label(available[index], index) else "Not selected")
    }
    fun select(network: String, force: Boolean, chosen: (PhoneAccountHandle, String) -> Unit, failed: (Exception) -> Unit) {
        if (selecting) { failed(IllegalStateException("SIM selection is already open")); return }
        try {
            val available = accounts()
            require(available.isNotEmpty()) { "No active calling SIM found. Enable an agent SIM in Android settings." }
            val saved = preferences.getString(network, "")
            val previous = available.indexOfFirst { key(it) == saved }
            if (!force && previous >= 0) { chosen(available[previous], label(available[previous], previous)); return }
            selecting = true
            val dialog = AlertDialog.Builder(activity).setTitle("Choose your $network agent SIM")
                .setItems(available.mapIndexed { index, handle -> label(handle, index) }.toTypedArray()) { _, index ->
                    selecting = false
                    try {
                        val handle = available[index]
                        require(accounts().any { key(it) == key(handle) }) { "That SIM is no longer available. Select it again." }
                        check(preferences.edit().putString(network, key(handle)).commit()) { "Could not remember your agent SIM" }
                        chosen(handle, label(handle, index))
                    } catch (e: Exception) { failed(e) }
                }.setNegativeButton("Cancel") { _, _ -> selecting = false; failed(IllegalStateException("SIM selection cancelled. No USSD was sent.")) }
                .setOnCancelListener { selecting = false; failed(IllegalStateException("SIM selection cancelled. No USSD was sent.")) }
                .create()
            dialog.show()
        } catch (e: Exception) { selecting = false; failed(e) }
    }
}

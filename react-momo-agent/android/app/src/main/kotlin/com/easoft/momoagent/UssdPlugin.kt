package com.easoft.momoagent

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback

@CapacitorPlugin(name = "AgentUssd", permissions = [Permission(alias = "phone", strings = [Manifest.permission.CALL_PHONE])])
class UssdPlugin : Plugin() {
    @PluginMethod
    fun getStatus(call: PluginCall) {
        activity.runOnUiThread {
            call.resolve(JSObject().put("status", UssdSession.status).put("accessibilityEnabled", UssdAccessibilityService.connected))
        }
    }

    @PluginMethod
    fun openAccessibilitySettings(call: PluginCall) {
        activity.runOnUiThread {
            try { activity.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)); call.resolve() }
            catch (e: Exception) { call.reject("Cannot open accessibility settings", e) }
        }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        activity.runOnUiThread { UssdSession.finish("stopped"); call.resolve() }
    }

    @PluginMethod
    fun start(call: PluginCall) {
        if (getPermissionState("phone") != PermissionState.GRANTED) {
            requestPermissionForAlias("phone", call, "phonePermissionResult")
            return
        }
        launch(call)
    }

    @PermissionCallback
    private fun phonePermissionResult(call: PluginCall) {
        if (getPermissionState("phone") != PermissionState.GRANTED) call.reject("Phone permission is required to start USSD")
        else launch(call)
    }

    private fun launch(call: PluginCall) {
        activity.runOnUiThread {
            try {
                require(context.packageManager.hasSystemFeature(PackageManager.FEATURE_TELEPHONY)) { "This device has no phone/SIM support" }
                require(UssdAccessibilityService.connected) { "Enable EA-Soft USSD assistance in Android Accessibility settings first" }
                val code = call.getString("code") ?: ""
                require(Regex("^\\*[0-9]{2,8}#$").matches(code)) { "Use a verified root USSD shortcode, such as *123#" }
                val phone = call.getString("phone") ?: ""
                val amount = call.getString("amount") ?: ""
                val reference = call.getString("reference") ?: ""
                require(Regex("^(0[0-9]{9}|233[0-9]{9})$").matches(phone)) { "Enter a valid Ghana customer number" }
                require(Regex("^[0-9]{4}$").matches(reference) && reference == phone.takeLast(4)) { "Reference must be the last four customer-number digits" }
                require(Regex("^[0-9]{1,9}\\.[0-9]{2}$").matches(amount) && amount.toDouble() > 0) { "Invalid amount" }
                val configured = call.getArray("steps") ?: throw IllegalArgumentException("Menu steps are required")
                require(configured.length() in 1..12) { "Configure 1 to 12 menu steps" }
                val replies = (0 until configured.length()).map { configured.getJSONObject(it).getString("reply").trim() }
                require(replies.count { it == "{{phone}}" } == 1 && replies.count { it == "{{amount}}" } == 1) { "Configure the customer-number and amount steps once each" }
                require(replies.count { it == "{{reference}}" } <= 1) { "Use the reference once" }
                require(replies.count { it == "{{phoneConfirm}}" } <= 1) { "Repeat the customer number only once" }
                if (code == "*171#") {
                    require(replies.size == 6 && replies.first() in listOf("2", "3") && replies.drop(1) == listOf("1", "{{phone}}", "{{phoneConfirm}}", "{{amount}}", "{{reference}}")) { "MTN requires option 2 or 3, option 1, number, repeated number, amount, then reference" }
                }
                val steps = (0 until configured.length()).map { i ->
                    val item = configured.getJSONObject(i)
                    val prompt = item.getString("prompt").trim()
                    val value = item.getString("reply").trim()
                    val confirmPhone = value == "{{phoneConfirm}}"
                    require(prompt.length in 4..160 && !UssdFlowPolicy.needsUser(prompt, confirmPhone)) { "Do not automate transaction confirmation or PIN prompts" }
                    val reply = when (value) {
                        "{{phone}}" -> phone
                        "{{phoneConfirm}}" -> phone
                        "{{amount}}" -> amount
                        "{{reference}}" -> reference
                        else -> { require(Regex("^[0-9]{1,2}$").matches(value)) { "Replies must be menu options, {{phone}}, {{phoneConfirm}}, {{amount}}, or {{reference}}; never a PIN" }; value }
                    }
                    UssdStep(prompt, reply, confirmPhone, value)
                }
                UssdSession.start(steps)
                try {
                    activity.startActivity(Intent(Intent.ACTION_CALL, Uri.fromParts("tel", code, null)))
                } catch (e: Exception) { UssdSession.finish("stopped"); throw e }
                call.resolve(JSObject().put("status", "running"))
            } catch (e: Exception) { call.reject(e.message ?: "Could not start USSD", e) }
        }
    }
}

package com.easoft.momoagent

import android.Manifest
import android.content.Intent
import android.content.ComponentName
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import android.telecom.TelecomManager
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback

@CapacitorPlugin(name = "AgentUssd", permissions = [
    Permission(alias = "phone", strings = [Manifest.permission.CALL_PHONE]),
    Permission(alias = "sim", strings = [Manifest.permission.READ_PHONE_STATE]),
    Permission(alias = "simNumbers", strings = [Manifest.permission.READ_PHONE_NUMBERS])
])
class UssdPlugin : Plugin() {
    private lateinit var simSelection: AgentSimSelection
    override fun load() {
        simSelection = AgentSimSelection(activity)
        UssdSession.initialize(context)
        UssdSession.onChanged = { notifyListeners("statusChanged", UssdSession.snapshot().put("accessibilityEnabled", UssdAccessibilityService.connected)) }
    }
    override fun handleOnResume() {
        super.handleOnResume()
        if (UssdSession.isPremiumPayment && (UssdSession.authorizationSeen || UssdSession.status in setOf("awaiting_authorization", "needs_attention", "timed_out"))) {
            val rec = UssdSession.recordReference
            if (rec.isNotEmpty()) UssdSession.acknowledge(rec)
            UssdSession.finish("completed")
        }
    }
    private fun network(call: PluginCall): String {
        val network = call.getString("network") ?: ""
        require(network in listOf("MTN", "Telecel", "AT")) { "Select your agent network" }
        return network
    }
    private fun simPermissionAliases() = AgentSimPermissions.aliases(Build.VERSION.SDK_INT)
    private fun hasSimPermissions() = simPermissionAliases().all { getPermissionState(it) == PermissionState.GRANTED }
    @PluginMethod
    fun startAgentService(call: PluginCall) {
        if (!AgentAuthSession.unlocked) { call.reject("Sign in before opening agent services"); return }
        if (getPermissionState("phone") != PermissionState.GRANTED || !hasSimPermissions()) {
            requestPermissionForAliases(arrayOf("phone") + simPermissionAliases(), call, "agentServicePermissionResult")
            return
        }
        launchAgentService(call)
    }
    @PermissionCallback
    private fun agentServicePermissionResult(call: PluginCall) {
        if (getPermissionState("phone") != PermissionState.GRANTED || !hasSimPermissions()) call.reject("Allow Phone permissions to use your agent SIM.")
        else launchAgentService(call)
    }
    private fun launchAgentService(call: PluginCall) {
        activity.runOnUiThread {
            try {
                AgentAuthSession.requireUnlocked()
                require(network(call) == "MTN") { "Automatic service menus are configured for MTN only" }
                require(context.packageManager.hasSystemFeature(PackageManager.FEATURE_TELEPHONY)) { "This device has no phone/SIM support" }
                val action = call.getString("action") ?: ""
                val phone = call.getString("phone") ?: ""
                val amount = call.getString("amount") ?: ""
                val recordReference = call.getString("recordReference") ?: ""
                if (UssdSession.isPremiumPayment && action != "PREMIUM_CASH_IN") {
                    val rec = UssdSession.recordReference
                    if (rec.isNotEmpty()) UssdSession.acknowledge(rec)
                    UssdSession.finish("stopped")
                }
                val currentRec = UssdSession.snapshot().getString("recordReference") ?: ""
                val currentAction = UssdSession.snapshot().getString("serviceAction") ?: ""
                if (currentAction == "PREMIUM_CASH_IN" && action != "PREMIUM_CASH_IN" && currentRec.isNotEmpty()) {
                    UssdSession.acknowledge(currentRec)
                }
                require(!UssdSession.observing && UssdSession.snapshot().getString("recordReference").isNullOrEmpty()) { "Finish the current transaction first" }
                if (action in setOf("PAY_TO_AGENT", "AIRTIME", "BUNDLE", "WITHDRAW_COMMISSION", "PREMIUM_CASH_IN")) {
                    require(Regex("^EA-[0-9]{8}-[0-9]{6}$").matches(recordReference)) { "A local transaction reference is required" }
                } else require(recordReference.isEmpty()) { "Read-only services cannot record payments" }
                if (action == "PREMIUM_CASH_IN") require(phone == "0541021978") { "Premium cash-in must use the configured company number" }
                val plan = AgentServicePlan.build(action, phone, amount)
                require(plan.steps.isEmpty() || UssdAccessibilityService.connected) { "Enable MoMo Agent Manager USSD assistance in Android Accessibility settings first" }
                simSelection.select("MTN", false, { handle, _ ->
                    try {
                        AgentAuthSession.requireUnlocked()
                        require(plan.steps.isEmpty() || UssdAccessibilityService.connected) { "USSD assistance was disabled. Enable it before starting." }
                        UssdSession.startService(action, plan, phone, amount, recordReference)
                        try {
                            activity.startActivity(Intent(Intent.ACTION_CALL, Uri.fromParts("tel", plan.code, null))
                                .putExtra(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, handle))
                        } catch (e: Exception) { UssdSession.finish("stopped"); throw e }
                        call.resolve(UssdSession.snapshot().put("accessibilityEnabled", UssdAccessibilityService.connected))
                    } catch (e: Exception) { call.reject(e.message ?: "Could not start agent service", e) }
                }, { call.reject(it.message ?: "Could not select agent SIM", it) })
            } catch (e: Exception) { call.reject(e.message ?: "Could not start agent service", e) }
        }
    }
    @PluginMethod
    fun cancelPremiumCashIn(call: PluginCall) {
        if (!AgentAuthSession.unlocked) { call.reject("Sign in before restarting the MTN payment"); return }
        activity.runOnUiThread {
            try {
                AgentAuthSession.requireUnlocked()
                require(UssdSession.isPremiumPayment) { "There is no Premium MTN payment to restart" }
                UssdAccessibilityService.cancelCarrierPrompt()
                Handler(Looper.getMainLooper()).postDelayed({
                    try {
                        val resultReference = UssdSession.snapshot().getString("recordReference") ?: ""
                        if (resultReference.isNotEmpty()) UssdSession.acknowledge(resultReference)
                        UssdSession.finish("stopped")
                        call.resolve(UssdSession.snapshot().put("accessibilityEnabled", UssdAccessibilityService.connected))
                    } catch (e: Exception) {
                        call.reject(e.message ?: "Could not restart the MTN payment", e)
                    }
                }, 500)
            } catch (e: Exception) { call.reject(e.message ?: "Could not cancel the MTN payment", e) }
        }
    }
    @PluginMethod
    fun openAgentMenu(call: PluginCall) {
        if (!AgentAuthSession.unlocked) { call.reject("Sign in before opening agent services"); return }
        if (getPermissionState("phone") != PermissionState.GRANTED || !hasSimPermissions()) {
            requestPermissionForAliases(arrayOf("phone") + simPermissionAliases(), call, "agentMenuPermissionResult")
            return
        }
        launchAgentMenu(call)
    }
    @PermissionCallback
    private fun agentMenuPermissionResult(call: PluginCall) {
        if (getPermissionState("phone") != PermissionState.GRANTED || !hasSimPermissions()) call.reject("Allow Phone permissions to choose your agent SIM and open its USSD menu.")
        else launchAgentMenu(call)
    }
    private fun launchAgentMenu(call: PluginCall) {
        activity.runOnUiThread {
            try {
                AgentAuthSession.requireUnlocked()
                require(!UssdSession.observing && UssdSession.snapshot().getString("recordReference").isNullOrEmpty()) { "Finish saving the current transaction before opening agent services" }
                require(context.packageManager.hasSystemFeature(PackageManager.FEATURE_TELEPHONY)) { "This device has no phone/SIM support" }
                val code = call.getString("code")?.trim() ?: ""
                require(Regex("^\\*[0-9]{2,8}#$").matches(code)) { "Enter a verified root agent shortcode, including #" }
                simSelection.select(network(call), false, { handle, _ ->
                    try {
                        AgentAuthSession.requireUnlocked()
                        require(!UssdSession.observing && UssdSession.snapshot().getString("recordReference").isNullOrEmpty()) { "Finish saving the current transaction first" }
                        // New service options have not been supplied. Open the verified
                        // root menu for manual carrier navigation without a payment observer.
                        activity.startActivity(Intent(Intent.ACTION_CALL, Uri.fromParts("tel", code, null))
                            .putExtra(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, handle))
                        call.resolve()
                    } catch (e: Exception) { call.reject(e.message ?: "Could not open agent services", e) }
                }, { call.reject(it.message ?: "Could not select the agent SIM", it) })
            } catch (e: Exception) { call.reject(e.message ?: "Could not open agent services", e) }
        }
    }
    @PluginMethod
    fun getSimPreference(call: PluginCall) {
        activity.runOnUiThread {
            try {
                val network = network(call)
                call.resolve(if (hasSimPermissions()) simSelection.summary(network)
                    else JSObject().put("configured", false).put("label", "Not selected"))
            } catch (e: Exception) { call.reject(e.message ?: "Cannot read SIM preference", e) }
        }
    }
    @PluginMethod
    fun chooseSim(call: PluginCall) {
        if (!hasSimPermissions()) {
            requestPermissionForAliases(simPermissionAliases(), call, "simPermissionResult"); return
        }
        showSimChoice(call)
    }
    @PermissionCallback
    private fun simPermissionResult(call: PluginCall) {
        if (!hasSimPermissions()) call.reject("Allow Phone permissions to list your SIMs. Android requires phone-number access for SIM account metadata; no SIM number is read or saved.")
        else showSimChoice(call)
    }
    private fun showSimChoice(call: PluginCall) {
        activity.runOnUiThread {
            try {
                require(!UssdSession.observing) { "Finish the current USSD transaction before changing SIM" }
                simSelection.select(network(call), true, { _, label -> call.resolve(JSObject().put("configured", true).put("label", label)) }, { call.reject(it.message ?: "Cannot select SIM", it) })
            } catch (e: Exception) { call.reject(e.message ?: "Cannot select SIM", e) }
        }
    }
    @PluginMethod
    fun acknowledgeResult(call: PluginCall) {
        activity.runOnUiThread {
            try { UssdSession.acknowledge(call.getString("recordReference") ?: ""); call.resolve() }
            catch (e: Exception) { call.reject("Could not acknowledge saved result", e) }
        }
    }
    @PluginMethod
    fun getStatus(call: PluginCall) {
        activity.runOnUiThread {
            call.resolve(UssdSession.snapshot().put("accessibilityEnabled", UssdAccessibilityService.connected))
        }
    }

    @PluginMethod
    fun openAccessibilitySettings(call: PluginCall) {
        activity.runOnUiThread {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    try {
                        activity.startActivity(Intent("android.settings.ACCESSIBILITY_DETAILS_SETTINGS")
                            .putExtra(Intent.EXTRA_COMPONENT_NAME, ComponentName(context, UssdAccessibilityService::class.java).flattenToString()))
                        call.resolve()
                        return@runOnUiThread
                    } catch (_: Exception) { /* Older handset settings can use the service list. */ }
                }
                activity.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)); call.resolve()
            }
            catch (e: Exception) { call.reject("Cannot open accessibility settings", e) }
        }
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        activity.runOnUiThread { UssdSession.finish("stopped"); call.resolve(UssdSession.snapshot().put("accessibilityEnabled", UssdAccessibilityService.connected)) }
    }

    @PluginMethod
    fun start(call: PluginCall) {
        if (!AgentAuthSession.unlocked) { call.reject("Sign in before starting a transaction"); return }
        if (getPermissionState("phone") != PermissionState.GRANTED || !hasSimPermissions()) {
            requestPermissionForAliases(arrayOf("phone") + simPermissionAliases(), call, "phonePermissionResult")
            return
        }
        launch(call)
    }

    @PermissionCallback
    private fun phonePermissionResult(call: PluginCall) {
        if (getPermissionState("phone") != PermissionState.GRANTED || !hasSimPermissions()) call.reject("Allow Phone permissions to select your SIM and start USSD. Android requires phone-number access for SIM account metadata; no SIM number is read or saved.")
        else launch(call)
    }

    private fun launch(call: PluginCall) {
        activity.runOnUiThread {
            try {
                AgentAuthSession.requireUnlocked()
                require(context.packageManager.hasSystemFeature(PackageManager.FEATURE_TELEPHONY)) { "This device has no phone/SIM support" }
                require(UssdAccessibilityService.connected) { "Enable MoMo Agent Manager USSD assistance in Android Accessibility settings first" }
                val code = call.getString("code") ?: ""
                require(Regex("^\\*[0-9]{2,8}#$").matches(code)) { "Use a verified root USSD shortcode, such as *123#" }
                val phone = call.getString("phone") ?: ""
                val amount = call.getString("amount") ?: ""
                val reference = call.getString("reference") ?: ""
                val recordReference = call.getString("recordReference") ?: ""
                require(Regex("^EA-[0-9]{8}-[0-9]{6}$").matches(recordReference)) { "Invalid local record ID" }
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
                if (UssdSession.isPremiumPayment) {
                    val rec = UssdSession.recordReference
                    if (rec.isNotEmpty()) UssdSession.acknowledge(rec)
                    UssdSession.finish("stopped")
                }
                val currentRec = UssdSession.snapshot().getString("recordReference") ?: ""
                val currentAction = UssdSession.snapshot().getString("serviceAction") ?: ""
                if (currentAction == "PREMIUM_CASH_IN" && currentRec.isNotEmpty()) {
                    UssdSession.acknowledge(currentRec)
                }
                require(!UssdSession.observing) { "A USSD transaction is already running" }
                simSelection.select(network(call), false, { handle, _ ->
                    try {
                        AgentAuthSession.requireUnlocked()
                        require(UssdAccessibilityService.connected) { "USSD assistance was disabled; enable it again before starting" }
                        UssdSession.start(steps, recordReference, phone, amount)
                        try {
                            activity.startActivity(Intent(Intent.ACTION_CALL, Uri.fromParts("tel", code, null))
                                .putExtra(TelecomManager.EXTRA_PHONE_ACCOUNT_HANDLE, handle))
                        } catch (e: Exception) { UssdSession.finish("stopped"); throw e }
                        call.resolve(JSObject().put("status", "running"))
                    } catch (e: Exception) { call.reject(e.message ?: "Could not start USSD", e) }
                }, { call.reject(it.message ?: "Cannot select agent SIM", it) })
            } catch (e: Exception) { call.reject(e.message ?: "Could not start USSD", e) }
        }
    }
}

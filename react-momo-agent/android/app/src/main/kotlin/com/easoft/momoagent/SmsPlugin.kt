package com.easoft.momoagent

import android.Manifest
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.provider.Telephony
import android.view.Gravity
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import org.json.JSONObject

@CapacitorPlugin(
    name = "AgentSms",
    permissions = [
        Permission(alias = "sms", strings = [Manifest.permission.RECEIVE_SMS, Manifest.permission.READ_SMS]),
        Permission(alias = "phone", strings = [Manifest.permission.CALL_PHONE]),
        Permission(alias = "sim", strings = [Manifest.permission.READ_PHONE_STATE]),
        Permission(alias = "simNumbers", strings = [Manifest.permission.READ_PHONE_NUMBERS])
    ]
)
class SmsPlugin : Plugin() {
    companion object {
        @Volatile
        private var instance: SmsPlugin? = null

        fun emitIncomingSms(item: JSONObject) {
            val plugin = instance ?: return
            val payload = JSObject()
                .put("id", item.optString("id"))
                .put("sender", item.optString("sender"))
                .put("body", item.optString("body"))
                .put("receivedAtMs", item.optLong("receivedAtMs"))
            plugin.notifyListeners("smsReceived", payload)
        }
    }

    private var activeOverlayView: LinearLayout? = null
    private val mainHandler = Handler(Looper.getMainLooper())

    override fun load() {
        instance = this
    }

    override fun handleOnDestroy() {
        if (instance === this) instance = null
        dismissOverlay()
        super.handleOnDestroy()
    }

    private fun smsGranted(): Boolean = getPermissionState("sms") == PermissionState.GRANTED

    private fun phoneGranted(): Boolean =
        getPermissionState("phone") == PermissionState.GRANTED &&
            AgentSimPermissions.aliases(Build.VERSION.SDK_INT).all { getPermissionState(it) == PermissionState.GRANTED }

    private fun overlayGranted(): Boolean =
        Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(context)

    private fun permissionPayload(): JSObject = JSObject()
        .put("smsGranted", smsGranted())
        .put("phoneGranted", phoneGranted())
        .put("phoneAndSmsGranted", smsGranted() && phoneGranted())
        .put("overlayGranted", overlayGranted())
        .put("accessibilityEnabled", UssdAccessibilityService.connected)

    @PluginMethod
    fun getPermissionStatus(call: PluginCall) {
        call.resolve(permissionPayload())
    }

    @PluginMethod
    fun requestPhoneAndSmsPermissions(call: PluginCall) {
        if (smsGranted() && phoneGranted()) {
            call.resolve(permissionPayload())
            return
        }
        val aliases = arrayOf("sms", "phone") + AgentSimPermissions.aliases(Build.VERSION.SDK_INT)
        requestPermissionForAliases(aliases, call, "phoneAndSmsResult")
    }

    @PermissionCallback
    private fun phoneAndSmsResult(call: PluginCall) {
        call.resolve(permissionPayload())
    }

    @PluginMethod
    fun openOverlaySettings(call: PluginCall) {
        try {
            val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${context.packageName}"))
            } else {
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${context.packageName}"))
            }
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            activity.startActivity(intent)
            call.resolve()
        } catch (e: Exception) {
            call.reject("Could not open Draw Over Apps settings", e)
        }
    }

    @PluginMethod
    fun openAccessibilitySettings(call: PluginCall) {
        try {
            activity.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            call.resolve()
        } catch (e: Exception) {
            call.reject("Could not open Accessibility settings", e)
        }
    }

    @PluginMethod
    fun getPendingSms(call: PluginCall) {
        if (!AgentAuthSession.unlocked) {
            call.reject("Sign in before reading queued SMS transactions")
            return
        }
        val queued = SmsQueueStore.getAll(context)
        val array = JSArray()
        for (i in 0 until queued.length()) {
            val item = queued.optJSONObject(i) ?: continue
            array.put(
                JSObject()
                    .put("id", item.optString("id"))
                    .put("sender", item.optString("sender"))
                    .put("body", item.optString("body"))
                    .put("receivedAtMs", item.optLong("receivedAtMs"))
            )
        }
        call.resolve(JSObject().put("messages", array))
    }

    @PluginMethod
    fun acknowledgeSms(call: PluginCall) {
        val idsArray = call.getArray("ids") ?: JSArray()
        val ids = mutableSetOf<String>()
        for (i in 0 until idsArray.length()) {
            val id = idsArray.optString(i)
            if (!id.isNullOrBlank()) ids.add(id)
        }
        SmsQueueStore.acknowledge(context, ids)
        call.resolve()
    }

    @PluginMethod
    fun scanRecentSms(call: PluginCall) {
        if (!AgentAuthSession.unlocked) {
            call.reject("Sign in before scanning SMS messages")
            return
        }
        if (!smsGranted()) {
            requestPermissionForAliases(arrayOf("sms"), call, "scanSmsPermissionResult")
            return
        }
        performScanRecentSms(call)
    }

    @PermissionCallback
    private fun scanSmsPermissionResult(call: PluginCall) {
        if (!smsGranted()) {
            call.reject("Allow SMS permissions to scan recent Mobile Money confirmations.")
        } else {
            performScanRecentSms(call)
        }
    }

    private fun performScanRecentSms(call: PluginCall) {
        val limit = (call.getInt("limit") ?: 50).coerceIn(1, 200)
        val messages = JSArray()
        try {
            val projection = arrayOf(Telephony.Sms._ID, Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE)
            context.contentResolver.query(
                Telephony.Sms.Inbox.CONTENT_URI,
                projection,
                null,
                null,
                "${Telephony.Sms.DATE} DESC"
            )?.use { cursor ->
                var scanned = 0
                val idIdx = cursor.getColumnIndex(Telephony.Sms._ID)
                val addrIdx = cursor.getColumnIndex(Telephony.Sms.ADDRESS)
                val bodyIdx = cursor.getColumnIndex(Telephony.Sms.BODY)
                val dateIdx = cursor.getColumnIndex(Telephony.Sms.DATE)
                while (cursor.moveToNext() && scanned < limit) {
                    scanned++
                    val sender = if (addrIdx >= 0) cursor.getString(addrIdx) ?: "" else ""
                    val body = if (bodyIdx >= 0) cursor.getString(bodyIdx) ?: "" else ""
                    if (!SmsQueueStore.isCandidateMomoSms(sender, body)) continue
                    val id = if (idIdx >= 0) "inbox-${cursor.getString(idIdx)}" else "inbox-$scanned"
                    val receivedAtMs = if (dateIdx >= 0) cursor.getLong(dateIdx) else System.currentTimeMillis()
                    messages.put(
                        JSObject()
                            .put("id", id)
                            .put("sender", sender)
                            .put("body", body)
                            .put("receivedAtMs", receivedAtMs)
                    )
                }
            }
            call.resolve(JSObject().put("messages", messages))
        } catch (e: Exception) {
            call.reject("Could not read SMS inbox", e)
        }
    }

    @PluginMethod
    fun showOverlayConfirmation(call: PluginCall) {
        if (!overlayGranted()) {
            call.resolve(JSObject().put("shown", false))
            return
        }
        val title = call.getString("title") ?: "MoMo Transaction Saved"
        val subtitle = call.getString("subtitle") ?: ""
        mainHandler.post {
            try {
                dismissOverlay()
                val wm = context.getSystemService(WindowManager::class.java) ?: return@post
                val layout = LinearLayout(context).apply {
                    orientation = LinearLayout.VERTICAL
                    setBackgroundColor(Color.parseColor("#0A2540"))
                    setPadding(36, 28, 36, 28)
                    setOnClickListener { dismissOverlay() }
                }
                val titleView = TextView(context).apply {
                    text = title
                    setTextColor(Color.WHITE)
                    textSize = 15f
                }
                val subtitleView = TextView(context).apply {
                    text = subtitle
                    setTextColor(Color.parseColor("#D1E9FF"))
                    textSize = 13f
                }
                layout.addView(titleView)
                if (subtitle.isNotBlank()) layout.addView(subtitleView)

                val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                } else {
                    @Suppress("DEPRECATION")
                    WindowManager.LayoutParams.TYPE_PHONE
                }
                val params = WindowManager.LayoutParams(
                    WindowManager.LayoutParams.MATCH_PARENT,
                    WindowManager.LayoutParams.WRAP_CONTENT,
                    type,
                    WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                    PixelFormat.TRANSLUCENT
                ).apply {
                    gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
                    y = 96
                }
                wm.addView(layout, params)
                activeOverlayView = layout
                mainHandler.postDelayed({ dismissOverlay() }, 4000)
            } catch (_: Exception) {
                activeOverlayView = null
            }
        }
        call.resolve(JSObject().put("shown", true))
    }

    private fun dismissOverlay() {
        val view = activeOverlayView ?: return
        activeOverlayView = null
        try {
            val wm = context.getSystemService(WindowManager::class.java)
            wm?.removeViewImmediate(view)
        } catch (_: Exception) {
        }
    }
}

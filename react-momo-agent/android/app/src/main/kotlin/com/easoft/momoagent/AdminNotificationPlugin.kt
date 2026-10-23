package com.easoft.momoagent

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

@CapacitorPlugin(name = "AgentAdminNotifications")
class AdminNotificationPlugin : Plugin() {
    private val channelId = "admin_payment_alerts"

    @PluginMethod fun show(call: PluginCall) {
        val title = call.getString("title") ?: ""
        val body = call.getString("body") ?: ""
        try {
            require(title.isNotBlank() && title.length <= 120 && body.length <= 300) { "Invalid notification" }
            if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                activity.requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 4101)
                call.resolve()
                return
            }
            val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            if (Build.VERSION.SDK_INT >= 26) manager.createNotificationChannel(NotificationChannel(channelId, "Admin payment alerts", NotificationManager.IMPORTANCE_HIGH))
            manager.notify((System.currentTimeMillis() and Int.MAX_VALUE.toLong()).toInt(), NotificationCompat.Builder(context, channelId)
                .setSmallIcon(com.easoft.momoagent.R.mipmap.ic_launcher)
                .setContentTitle(title).setContentText(body).setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setAutoCancel(true).setPriority(NotificationCompat.PRIORITY_HIGH).build())
            call.resolve()
        } catch (e: Exception) { call.reject(e.message ?: "Could not show notification", e) }
    }
}

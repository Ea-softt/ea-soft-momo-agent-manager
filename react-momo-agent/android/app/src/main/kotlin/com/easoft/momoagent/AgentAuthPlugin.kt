package com.easoft.momoagent

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.content.SharedPreferences
import android.os.Build
import android.os.SystemClock
import android.provider.Telephony
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.Executors
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import javax.net.ssl.HttpsURLConnection
import java.net.URL
import org.json.JSONObject

/** Credentials are private device settings, separate from financial backups. */
@CapacitorPlugin(name = "AgentAuth")
class AgentAuthPlugin : Plugin() {
    private val worker = Executors.newSingleThreadExecutor()
    private lateinit var credentials: SharedPreferences
    private var prompt: BiometricPrompt? = null
    private var promptCall: PluginCall? = null
    private var epoch = 0
    private val keyAlias = "easoft_agent_biometric_v1"
    private val token = "EA-SOFT-AGENT-LOGIN-V1".toByteArray(Charsets.UTF_8)
    override fun load() { credentials = context.getSharedPreferences("agent_credentials", Context.MODE_PRIVATE) }
    override fun handleOnResume() {
        super.handleOnResume()
        notifyListeners("appResumed", JSObject())
    }
    private fun encode(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_WRAP)
    private fun decode(value: String) = Base64.decode(value, Base64.NO_WRAP)
    @Synchronized private fun installationDeviceId(): String {
        val installationId = credentials.getString("premium_installation_id", null) ?: run {
            val value = ByteArray(32).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it.toInt() and 255) }
            check(credentials.edit().putString("premium_installation_id", value).commit()) { "Could not save installation identity" }
            value
        }
        return AgentDeviceIdentity.installationFingerprint(Settings.Secure.getString(context.contentResolver, Settings.Secure.ANDROID_ID), context.packageName, installationId)
    }
    private fun configured() = credentials.contains("hash")
    private fun available() = BiometricManager.from(context).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG)
    private fun snapshot(): JSObject {
        val code = available()
        val reason = when (code) {
            BiometricManager.BIOMETRIC_SUCCESS -> ""
            BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "Add a fingerprint in your phone's security settings first."
            BiometricManager.BIOMETRIC_ERROR_NO_HARDWARE -> "This phone does not support fingerprint sign-in."
            else -> "Fingerprint sign-in is currently unavailable. Use your app password."
        }
        return JSObject().put("configured", configured()).put("authenticated", AgentAuthSession.unlocked)
            .put("phone", credentials.getString("phone", ""))
            .put("biometricEnabled", credentials.contains("biometric_token"))
            .put("biometricAvailable", code == BiometricManager.BIOMETRIC_SUCCESS).put("biometricReason", reason)
    }
    @PluginMethod fun getStatus(call: PluginCall) { call.resolve(snapshot()) }
    @PluginMethod fun getPremiumClock(call: PluginCall) {
        call.resolve(JSObject().put("milliseconds", SystemClock.elapsedRealtime()))
    }
    @PluginMethod fun getPremiumDeviceIdentity(call: PluginCall) {
        try {
            AgentAuthSession.requireUnlocked()
            call.resolve(JSObject().put("deviceId", installationDeviceId()))
        } catch (e: Exception) { call.reject(e.message ?: "Could not identify this phone for activation", e) }
    }
    @PluginMethod fun getRecoveryDeviceIdentity(call: PluginCall) {
        try {
            call.resolve(JSObject().put("deviceId", installationDeviceId()))
        } catch (e: Exception) { call.reject(e.message ?: "Could not identify this recovery phone", e) }
    }
    @PluginMethod fun openRecoveryCheckout(call: PluginCall) {
        try {
            val uri = Uri.parse(call.getString("url") ?: "")
            require(uri.scheme == "https" && uri.host == "checkout.paystack.com") { "Invalid recovery payment address" }
            activity.startActivity(Intent(Intent.ACTION_VIEW, uri))
            call.resolve()
        } catch (e: Exception) { call.reject(e.message ?: "Could not open recovery payment", e) }
    }
    private class PaymentRequestException(val status: Int, message: String) : IllegalStateException(message)
    private fun paymentFailure(e: Exception, fallback: String) =
        if (e is java.io.IOException) "Internet connection needed to perform this task." else e.message ?: fallback
    private fun paymentCapability(value: String) = value.length <= 2048 && Regex("v1\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]{43}").matches(value)
    private fun paymentRequest(server: String, path: String, body: JSONObject): JSONObject {
        require(server == "https://104.248.239.23/premium") { "Use the configured recovery billing server" }
        val connection = URL("$server$path").openConnection() as HttpsURLConnection
        return try {
            connection.requestMethod = "POST"; connection.doOutput = true; connection.instanceFollowRedirects = false
            connection.connectTimeout = 20_000; connection.readTimeout = 20_000
            connection.setRequestProperty("Content-Type", "application/json")
            connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val code = connection.responseCode
            val stream = if (code in 200..299) connection.inputStream else connection.errorStream
            val response = stream?.bufferedReader()?.use { JSONObject(it.readText()) } ?: error("Recovery server returned no result")
            if (code != 200) throw PaymentRequestException(code, response.optString("error", "Payment could not be verified"))
            response
        } finally { connection.disconnect() }
    }
    @PluginMethod fun startPaidRecovery(call: PluginCall) {
        worker.execute {
            try {
                val server = call.getString("server") ?: ""
                val phone = call.getString("phone") ?: ""
                require(configured() && credentials.getString("phone", "") == phone) { "Use this phone's saved sign-in number" }
                val deviceId = installationDeviceId()
                val result = paymentRequest(server, "/recovery/start", JSONObject().put("phone", phone).put("deviceId", deviceId).put("email", call.getString("email") ?: ""))
                call.resolve(JSObject(result.toString()))
            } catch (e: Exception) { call.reject(paymentFailure(e, "Could not start paid recovery"), e) }
        }
    }
    @PluginMethod fun completePaidRecovery(call: PluginCall) {
        worker.execute {
            try {
                check(!UssdSession.observing) { "Finish the carrier transaction before resetting sign-in" }
                val server = call.getString("server") ?: ""
                // Locked callers cannot choose a server that fabricates a paid recovery response.
                require(server == "https://104.248.239.23/premium") { "Use the configured recovery billing server" }
                val phone = call.getString("phone") ?: ""
                val password = call.getString("newPassword") ?: ""
                val recoveryToken = call.getString("recoveryToken") ?: ""
                require(Regex("0[0-9]{9}").matches(phone) && password.length in 8..128) { "Enter your account phone and a new password of 8 to 128 characters" }
                require(configured() && credentials.getString("phone", "") == phone) { "Recovery must use this phone's saved sign-in number" }
                require(paymentCapability(recoveryToken)) { "Invalid recovery request" }
                val deviceId = installationDeviceId()
                val result = paymentRequest(server, "/recovery/complete", JSONObject().put("phone", phone).put("deviceId", deviceId).put("recoveryToken", recoveryToken))
                check(result.optBoolean("recovered") && result.optBoolean("paid")) { "Recovery payment was not verified" }
                val access = result.getJSONObject("access")
                require(access.getString("phone") == phone && access.getBoolean("active")) { "Recovery access does not match this account" }
                val reference = access.getString("paymentReference")
                val sameRecovery = credentials.getString("last_recovery_reference", "") == reference
                val passwordMatches = sameRecovery && AgentPassword.matches(password, decode(credentials.getString("salt", "") ?: ""),
                    credentials.getString("algorithm", "") ?: "", decode(credentials.getString("hash", "") ?: ""))
                val alreadyApplied = PremiumDatabase(context).use { it.hasPayment(phone, reference) }
                check(PaidRecoveryPolicy.canComplete(alreadyApplied, sameRecovery, passwordMatches)) { "This recovery payment has already been used. Sign in with the recovered password or make a new recovery payment." }
                val salt = ByteArray(32).also { SecureRandom().nextBytes(it) }
                val algorithm = if (Build.VERSION.SDK_INT >= 26) "PBKDF2WithHmacSHA256" else "PBKDF2WithHmacSHA1"
                val hash = AgentPassword.hash(password, salt, algorithm)
                check(credentials.edit().putString("phone", phone).putString("salt", encode(salt)).putString("algorithm", algorithm).putString("hash", encode(hash))
                    .remove("failures").remove("blocked_until").remove("biometric_token").remove("biometric_iv")
                    .putString("last_recovery_reference", reference)
                    .remove("premium_server").remove("premium_phone").remove("premium_token").remove("premium_device_bound").remove("premium_device_binding_version")
                    .commit()) { "Could not save recovered login; retry with the same password" }
                runCatching { keyStore().deleteEntry(keyAlias) }
                PremiumDatabase(context).use { it.applyPayment(phone, access) }
                AgentAuthSession.unlock()
                call.resolve(snapshot())
            } catch (e: Exception) { call.reject(paymentFailure(e, "Recovery failed; your records were not reset"), e) }
        }
    }
    @PluginMethod fun loadPremiumAccess(call: PluginCall) {
        worker.execute {
            try {
                AgentAuthSession.requireUnlocked()
                val phone = credentials.getString("phone", "") ?: ""
                val access = PremiumDatabase(context).use { it.load(phone) }
                call.resolve(JSObject().put("access", access ?: org.json.JSONObject.NULL))
            } catch (e: Exception) { call.reject(e.message ?: "Could not read offline Premium access", e) }
        }
    }
    @PluginMethod fun confirmPremiumPurchase(call: PluginCall) {
        worker.execute {
            try {
                AgentAuthSession.requireUnlocked()
                val phone = call.getString("phone") ?: ""
                require(credentials.getString("phone", "") == phone) { "Use this phone's sign-in number" }
                val purchaseToken = call.getString("purchaseToken") ?: ""
                require(PremiumCheckoutSession.isValid(purchaseToken)) { "Invalid payment session" }
                val result = paymentRequest(call.getString("server") ?: "", "/purchase/verify",
                    JSONObject().put("phone", phone).put("deviceId", installationDeviceId()).put("purchaseToken", purchaseToken))
                if (result.optBoolean("paid")) {
                    val access = result.getJSONObject("access")
                    require(access.getString("phone") == phone && access.getBoolean("active")) { "Payment access does not match this installation" }
                    if (PremiumCheckoutSession.isLegacy(purchaseToken)) {
                        // The legacy API still verifies this specific purchase against Paystack.
                        // Its response contains an account balance; apply exactly one local month instead.
                        access.put("paymentReference", PremiumCheckoutSession.legacyReference(purchaseToken))
                            .put("expiresAt", PremiumCheckoutSession.legacyExpiry(access.getLong("serverNow")))
                            .put("reminder", false)
                    }
                    val saved = PremiumDatabase(context).use { it.applyPayment(phone, access) }
                    result.put("access", saved)
                }
                call.resolve(JSObject(result.toString()))
            } catch (e: Exception) {
                call.reject(paymentFailure(e, "Could not verify payment"), if (e is PaymentRequestException) e.status.toString() else "502", e)
            }
        }
    }
    @PluginMethod fun confirmManualPremiumPurchase(call: PluginCall) {
        worker.execute {
            try {
                AgentAuthSession.requireUnlocked()
                val phone = call.getString("phone") ?: ""
                require(credentials.getString("phone", "") == phone) { "Use this phone's sign-in number" }
                val claimToken = call.getString("claimToken") ?: ""
                require(Regex("[A-Za-z0-9_-]{43}").matches(claimToken)) { "Invalid payment claim" }
                val result = paymentRequest(call.getString("server") ?: "", "/purchase/manual/status",
                    JSONObject().put("phone", phone).put("deviceId", installationDeviceId()).put("claimToken", claimToken))
                val status = result.getString("status")
                require(status in setOf("started", "pending_review", "approved", "rejected", "expired")) { "Invalid payment review status" }
                if (status == "approved") {
                    val access = result.getJSONObject("access")
                    require(access.getString("phone") == phone && access.getBoolean("active") &&
                        access.getString("plan") == "PREMIUM" && access.getString("currency") == "GHS" &&
                        access.getInt("periodDays") == 30 && access.getInt("pricePesewas") > 0 &&
                        Regex("EA-[a-f0-9]{36}").matches(access.getString("paymentReference"))) {
                        "Approved access does not match this installation"
                    }
                    val saved = PremiumDatabase(context).use { it.applyPayment(phone, access) }
                    result.put("access", saved)
                }
                call.resolve(JSObject(result.toString()))
            } catch (e: Exception) {
                call.reject(paymentFailure(e, "Could not check payment review status"), if (e is PaymentRequestException) e.status.toString() else "502", e)
            }
        }
    }
    @PluginMethod fun confirmOfflineMtnPremiumPayment(call: PluginCall) {
        worker.execute {
            try {
                AgentAuthSession.requireUnlocked()
                val phone = call.getString("phone") ?: ""
                require(credentials.getString("phone", "") == phone) { "Use this phone's sign-in number" }
                val pricePesewas = call.getInt("pricePesewas") ?: 0
                val startedAtMs = call.getData().optLong("startedAtMs", 0L)
                val smsId = call.getString("smsId") ?: ""
                val inboxId = smsId.removePrefix("inbox-")
                val now = System.currentTimeMillis()
                require(Regex("inbox-[0-9]+").matches(smsId) && pricePesewas > 0 &&
                    startedAtMs in (now - 86_400_000L)..now) { "Invalid offline payment confirmation request" }
                check(ContextCompat.checkSelfPermission(context, Manifest.permission.READ_SMS) == PackageManager.PERMISSION_GRANTED) {
                    "Allow SMS access to confirm the MTN payment"
                }

                var access: JSONObject? = null
                val projection = arrayOf(Telephony.Sms._ID, Telephony.Sms.ADDRESS, Telephony.Sms.BODY, Telephony.Sms.DATE)
                context.contentResolver.query(
                    Telephony.Sms.Inbox.CONTENT_URI,
                    projection,
                    "${Telephony.Sms._ID} = ? AND ${Telephony.Sms.DATE} >= ?",
                    arrayOf(inboxId, startedAtMs.toString()),
                    null
                )?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val sender = cursor.getString(cursor.getColumnIndexOrThrow(Telephony.Sms.ADDRESS)) ?: ""
                        val body = cursor.getString(cursor.getColumnIndexOrThrow(Telephony.Sms.BODY)) ?: ""
                        val receivedAtMs = cursor.getLong(cursor.getColumnIndexOrThrow(Telephony.Sms.DATE))
                        if (receivedAtMs <= now + 120_000L && PremiumMtnPaymentSms.matches(sender, body, pricePesewas)) {
                            val transactionId = PremiumMtnPaymentSms.transactionId(body)
                                ?: error("The payment receipt has no transaction reference")
                            access = PremiumDatabase(context).use {
                                it.applyOfflinePayment(phone, pricePesewas,
                                    PremiumMtnPaymentSms.paymentReference(transactionId), now)
                            }
                        }
                    }
                } ?: error("Could not read the SMS inbox")
                call.resolve(JSObject().put("access", access ?: org.json.JSONObject.NULL))
            } catch (e: Exception) {
                call.reject(e.message ?: "Could not confirm the offline MTN payment", e)
            }
        }
    }
    @PluginMethod fun syncReferralRewards(call: PluginCall) {
        worker.execute {
            try {
                AgentAuthSession.requireUnlocked()
                val phone = credentials.getString("phone", "") ?: ""
                require(call.getString("phone") == phone) { "Use this phone's sign-in number" }
                val deviceId = installationDeviceId()
                // Rewards are fetched natively from the fixed HTTPS gateway, never accepted from JavaScript.
                val result = paymentRequest(call.getString("server") ?: "", "/referrals/rewards",
                    JSONObject().put("phone", phone).put("deviceId", deviceId))
                val deviceHash = MessageDigest.getInstance("SHA-256").digest(deviceId.toByteArray(Charsets.UTF_8))
                    .joinToString("") { "%02x".format(it.toInt() and 255) }
                require(result.getString("phone") == phone && result.getString("deviceHash") == deviceHash) { "Rewards belong to another installation" }
                val saved = PremiumDatabase(context).use { it.applyReferralRewards(phone, deviceHash, result) }
                call.resolve(JSObject().put("access", saved ?: JSONObject.NULL))
            } catch (e: Exception) { call.reject(paymentFailure(e, "Could not check referral rewards"), e) }
        }
    }
    @PluginMethod fun openPremiumCheckout(call: PluginCall) {
        try {
            AgentAuthSession.requireUnlocked()
            val uri = Uri.parse(call.getString("url") ?: "")
            require(uri.scheme == "https" && (uri.host == "checkout.paystack.com" ||
                (uri.host == "paystack.com" && uri.path?.startsWith("/pay/") == true))) { "Invalid payment address" }
            activity.startActivity(Intent(Intent.ACTION_VIEW, uri))
            call.resolve()
        } catch (e: Exception) { call.reject(e.message ?: "Could not open the payment browser", e) }
    }
    @PluginMethod fun createAccount(call: PluginCall) {
        worker.execute {
            try {
                check(!configured()) { "An agent login already exists. Sign in with your app password." }
                val phone = call.getString("phone") ?: ""
                val password = call.getString("password") ?: ""
                require(Regex("0[0-9]{9}").matches(phone)) { "Enter a valid Ghana phone number" }
                require(password.length in 8..128) { "Use an app password with 8 to 128 characters" }
                val salt = ByteArray(32).also { SecureRandom().nextBytes(it) }
                val algorithm = if (Build.VERSION.SDK_INT >= 26) "PBKDF2WithHmacSHA256" else "PBKDF2WithHmacSHA1"
                val hash = AgentPassword.hash(password, salt, algorithm)
                check(credentials.edit().putString("phone", phone).putString("salt", encode(salt))
                    .putString("algorithm", algorithm).putString("hash", encode(hash)).commit()) { "Could not save your login" }
                AgentAuthSession.unlock()
                call.resolve(snapshot())
            } catch (e: Exception) { call.reject(e.message ?: "Could not create login", e) }
        }
    }
    @PluginMethod fun signIn(call: PluginCall) {
        worker.execute {
            try {
                check(configured()) { "Create your agent login first" }
                val now = System.currentTimeMillis()
                val blocked = credentials.getLong("blocked_until", 0)
                check(now >= blocked) { "Too many attempts. Try again in ${((blocked - now) / 1000) + 1} seconds." }
                val password = call.getString("password") ?: ""
                require(password.length <= 128) { "Phone number or password is incorrect" }
                val matches = AgentPassword.matches(password, decode(credentials.getString("salt", "")!!),
                    credentials.getString("algorithm", "PBKDF2WithHmacSHA256")!!, decode(credentials.getString("hash", "")!!))
                if (!matches || call.getString("phone") != credentials.getString("phone", "")) {
                    val failures = credentials.getInt("failures", 0) + 1
                    check(credentials.edit().putInt("failures", failures)
                        .putLong("blocked_until", now + AgentPassword.delayAfterFailures(failures)).commit()) { "Could not check login attempts" }
                    error("Phone number or password is incorrect")
                }
                check(credentials.edit().remove("failures").remove("blocked_until").commit()) { "Could not complete sign-in" }
                AgentAuthSession.unlock()
                call.resolve(snapshot())
            } catch (e: Exception) { call.reject(e.message ?: "Could not sign in", e) }
        }
    }
    @PluginMethod fun signOut(call: PluginCall) {
        worker.execute {
        activity.runOnUiThread {
            if (UssdSession.observing && !UssdSession.isPremiumPayment) { call.reject("Finish the current transaction before signing out"); return@runOnUiThread }
            if (UssdSession.observing) UssdSession.finish("stopped")
            epoch++
            prompt?.cancelAuthentication()
            AgentAuthSession.lock()
            call.resolve(snapshot())
        }
        }
    }
    private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    @PluginMethod fun setBiometric(call: PluginCall) {
        activity.runOnUiThread {
            try {
                AgentAuthSession.requireUnlocked()
                if (call.getBoolean("enabled") != true) {
                    check(credentials.edit().remove("biometric_token").remove("biometric_iv").commit()) { "Could not disable fingerprint sign-in" }
                    keyStore().deleteEntry(keyAlias)
                    call.resolve(snapshot())
                } else if (credentials.contains("biometric_token")) call.resolve(snapshot())
                else authenticate(call, true)
            } catch (e: Exception) { call.reject(e.message ?: "Could not update fingerprint sign-in", e) }
        }
    }
    @PluginMethod fun signInBiometric(call: PluginCall) {
        activity.runOnUiThread {
            try {
                check(configured() && credentials.contains("biometric_token")) { "Sign in with your app password and enable fingerprint in Settings first." }
                authenticate(call, false)
            } catch (e: Exception) { call.reject(e.message ?: "Use your app password, then enable fingerprint again in Settings.", e) }
        }
    }
    private fun authenticate(call: PluginCall, enrolling: Boolean) {
        check(promptCall == null) { "A fingerprint prompt is already open" }
        check(available() == BiometricManager.BIOMETRIC_SUCCESS) { snapshot().getString("biometricReason") ?: "Fingerprint is unavailable" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        try {
            if (enrolling) {
                val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
                val builder = KeyGenParameterSpec.Builder(keyAlias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setUserAuthenticationRequired(true).setInvalidatedByBiometricEnrollment(true)
                if (Build.VERSION.SDK_INT >= 30) builder.setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
                generator.init(builder.build())
                cipher.init(Cipher.ENCRYPT_MODE, generator.generateKey())
            } else {
                val key = keyStore().getKey(keyAlias, null) as SecretKey
                cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, decode(credentials.getString("biometric_iv", "")!!)))
            }
        } catch (e: Exception) { throw IllegalStateException("Use your app password, disable fingerprint, then enable it again in Settings.", e) }
        val currentEpoch = epoch
        promptCall = call
        prompt = BiometricPrompt(activity, ContextCompat.getMainExecutor(context), object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                promptCall = null; prompt = null
                call.reject(if (errorCode == BiometricPrompt.ERROR_NEGATIVE_BUTTON || errorCode == BiometricPrompt.ERROR_USER_CANCELED || errorCode == BiometricPrompt.ERROR_CANCELED) "Fingerprint cancelled. Use your app password." else errString.toString())
            }
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                promptCall = null; prompt = null
                try {
                    check(epoch == currentEpoch) { "Sign-in was cancelled" }
                    val verified = result.cryptoObject?.cipher ?: error("Fingerprint verification did not unlock the key")
                    if (enrolling) {
                        AgentAuthSession.requireUnlocked()
                        val encrypted = verified.doFinal(token)
                        check(credentials.edit().putString("biometric_token", encode(encrypted)).putString("biometric_iv", encode(verified.iv)).commit()) { "Could not enable fingerprint sign-in" }
                    } else {
                        val decrypted = verified.doFinal(decode(credentials.getString("biometric_token", "")!!))
                        check(MessageDigest.isEqual(decrypted, token)) { "Fingerprint sign-in could not be verified" }
                        AgentAuthSession.unlock()
                    }
                    call.resolve(snapshot())
                } catch (e: Exception) { call.reject(e.message ?: "Fingerprint verification failed. Use your app password.", e) }
            }
        })
        val info = BiometricPrompt.PromptInfo.Builder().setTitle(if (enrolling) "Enable fingerprint sign-in" else "Sign in to MoMo Agent Manager")
            .setSubtitle("Verify with your phone's enrolled biometric")
            .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG)
            .setNegativeButtonText("Use app password").build()
        try { prompt!!.authenticate(info, BiometricPrompt.CryptoObject(cipher)) }
        catch (e: Exception) { promptCall = null; prompt = null; throw e }
    }
}

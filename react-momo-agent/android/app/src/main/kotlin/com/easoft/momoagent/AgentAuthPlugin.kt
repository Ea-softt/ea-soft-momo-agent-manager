package com.easoft.momoagent

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.content.SharedPreferences
import android.os.Build
import android.os.SystemClock
import android.provider.Telephony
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
    private fun encode(bytes: ByteArray) = Base64.encodeToString(bytes, Base64.NO_WRAP)
    private fun decode(value: String) = Base64.decode(value, Base64.NO_WRAP)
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
    @PluginMethod fun exitApp(call: PluginCall) {
        activity.runOnUiThread {
            activity.finishAndRemoveTask()
        }
    }
    @PluginMethod fun getPremiumClock(call: PluginCall) {
        call.resolve(JSObject().put("milliseconds", SystemClock.elapsedRealtime()))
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
    @PluginMethod fun createAccount(call: PluginCall) {
        worker.execute {
            try {
                check(!configured()) { "An agent login already exists. Sign in with your app password." }
                val phone = call.getString("phone")?.trim()?.takeIf { it.isNotEmpty() } ?: "0241234567"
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
                val inputPhone = call.getString("phone")?.trim()?.takeIf { it.isNotEmpty() }
                val savedPhone = credentials.getString("phone", "") ?: ""
                if (!matches || (inputPhone != null && savedPhone.isNotEmpty() && inputPhone != savedPhone)) {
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

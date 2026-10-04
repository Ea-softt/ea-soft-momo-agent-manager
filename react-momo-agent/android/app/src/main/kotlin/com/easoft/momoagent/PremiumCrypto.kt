package com.easoft.momoagent

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

object PremiumCrypto {
    private const val alias = "momo_premium_storage_v1"
    fun hasKey(): Boolean = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.containsAlias(alias)
    private fun key(create: Boolean): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = store.getKey(alias, null) as? SecretKey
        if (existing != null) return existing
        check(create) { "Premium encryption key is unavailable. Activate the app to recover." }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setRandomizedEncryptionRequired(true).build())
        return generator.generateKey()
    }
    fun seal(phone: String, record: JSONObject): String {
        val encrypted = PremiumCipher.seal(key(true), phone, record.toString().toByteArray(Charsets.UTF_8))
        return JSONObject().put("format", 1)
            .put("iv", Base64.encodeToString(encrypted.iv, Base64.NO_WRAP))
            .put("data", Base64.encodeToString(encrypted.data, Base64.NO_WRAP)).toString()
    }
    fun open(phone: String, sealed: String): JSONObject {
        try {
            val envelope = JSONObject(sealed)
            require(envelope.getInt("format") == 1)
            val plain = PremiumCipher.open(key(false), phone, PremiumEnvelope(
                Base64.decode(envelope.getString("iv"), Base64.NO_WRAP),
                Base64.decode(envelope.getString("data"), Base64.NO_WRAP)))
            return JSONObject(String(plain, Charsets.UTF_8))
        } catch (e: Exception) {
            throw SecurityException("Premium data could not be verified. Activate the app to recover.", e)
        }
    }
}

package com.easoft.momoagent

import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

data class PremiumEnvelope(val iv: ByteArray, val data: ByteArray)

/** Authenticated encryption binds the whole record, including its clock, to the agent. */
object PremiumCipher {
    private fun aad(phone: String) = "MoMoPremium:v1:$phone".toByteArray(Charsets.UTF_8)
    fun seal(key: SecretKey, phone: String, plain: ByteArray): PremiumEnvelope {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key)
        cipher.updateAAD(aad(phone))
        return PremiumEnvelope(cipher.iv, cipher.doFinal(plain))
    }
    fun open(key: SecretKey, phone: String, envelope: PremiumEnvelope): ByteArray {
        require(envelope.iv.size == 12 && envelope.data.size >= 16) { "Invalid encrypted Premium record" }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, envelope.iv))
        cipher.updateAAD(aad(phone))
        return cipher.doFinal(envelope.data)
    }
}

package com.easoft.momoagent

import org.junit.Assert.*
import org.junit.Test
import javax.crypto.spec.SecretKeySpec

class PremiumCipherTest {
    private val key = SecretKeySpec(ByteArray(32) { it.toByte() }, "AES")
    private val phone = "0241234567"
    private val plain = "expiry=1900000000000;trusted=1800000000000".toByteArray()
    private fun rejected(action: () -> Unit) {
        try { action(); fail("Modified record was accepted") } catch (e: Exception) { /* Authentication must fail. */ }
    }
    @Test fun encryptedRecordRoundTripsAndUsesFreshIVs() {
        val first = PremiumCipher.seal(key, phone, plain)
        val second = PremiumCipher.seal(key, phone, plain)
        assertArrayEquals(plain, PremiumCipher.open(key, phone, first))
        assertFalse(first.iv.contentEquals(second.iv))
        assertFalse(first.data.contentEquals(plain))
    }
    @Test fun changedExpiryOrClockCiphertextIsRejected() {
        val sealed = PremiumCipher.seal(key, phone, plain)
        sealed.data[0] = (sealed.data[0].toInt() xor 1).toByte()
        rejected { PremiumCipher.open(key, phone, sealed) }
    }
    @Test fun changedIVIsRejected() {
        val sealed = PremiumCipher.seal(key, phone, plain)
        sealed.iv[0] = (sealed.iv[0].toInt() xor 1).toByte()
        rejected { PremiumCipher.open(key, phone, sealed) }
    }
    @Test fun anotherPhoneCannotReuseTheRecord() {
        val sealed = PremiumCipher.seal(key, phone, plain)
        rejected { PremiumCipher.open(key, "0247654321", sealed) }
    }
    @Test fun anotherKeyCannotDecryptTheRecord() {
        val sealed = PremiumCipher.seal(key, phone, plain)
        rejected { PremiumCipher.open(SecretKeySpec(ByteArray(32) { 99 }, "AES"), phone, sealed) }
    }
}

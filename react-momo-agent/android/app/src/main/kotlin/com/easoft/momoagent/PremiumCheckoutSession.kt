package com.easoft.momoagent

import java.security.MessageDigest

object PremiumCheckoutSession {
    fun isLegacy(value: String) = Regex("[A-Za-z0-9_-]{43}").matches(value)
    fun isValid(value: String) = isLegacy(value) ||
        (value.length <= 2048 && Regex("v1\\.[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]{43}").matches(value))

    /** Identify the verified legacy checkout locally, without restoring its account-wide balance. */
    fun legacyReference(token: String): String {
        require(isLegacy(token)) { "Invalid payment session" }
        val digest = MessageDigest.getInstance("SHA-256").digest("MoMoLegacyCheckout:v1:$token".toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it.toInt() and 255) }
        return "MAM-${digest.take(36)}"
    }
    fun legacyExpiry(serverNow: Long): Long {
        require(serverNow > 0) { "Invalid payment time" }
        return Math.addExact(serverNow, PremiumPaymentPolicy.MONTH)
    }
}

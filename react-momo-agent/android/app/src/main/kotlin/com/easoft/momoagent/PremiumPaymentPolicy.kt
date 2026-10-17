package com.easoft.momoagent

/** Add one paid month to the local balance, preserving unused days on this installation. */
object PremiumPaymentPolicy {
    const val MONTH = 30L * 86_400_000
    fun renewedExpiry(currentExpiry: Long, receiptExpiry: Long): Long {
        require(receiptExpiry > MONTH) { "Invalid payment date" }
        return Math.addExact(maxOf(currentExpiry, receiptExpiry - MONTH), MONTH)
    }
    fun referralExpiry(currentExpiry: Long, serverNow: Long): Long {
        require(serverNow > 0) { "Invalid referral date" }
        return Math.addExact(maxOf(currentExpiry, serverNow), 3L * 86_400_000)
    }
}

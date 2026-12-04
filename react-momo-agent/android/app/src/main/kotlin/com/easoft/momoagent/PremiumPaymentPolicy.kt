package com.easoft.momoagent

/** Add one paid month to the local balance, preserving unused days on this installation. */
object PremiumPaymentPolicy {
    const val MONTH = 30L * 86_400_000
    fun renewedExpiry(currentExpiry: Long, receiptExpiry: Long): Long {
        require(receiptExpiry > MONTH) { "Invalid payment date" }
        return Math.addExact(maxOf(currentExpiry, receiptExpiry - MONTH), MONTH)
    }
}

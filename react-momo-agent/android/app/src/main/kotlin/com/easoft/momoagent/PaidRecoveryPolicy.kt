package com.easoft.momoagent

object PaidRecoveryPolicy {
    fun canComplete(alreadyApplied: Boolean, sameRecovery: Boolean, passwordMatches: Boolean): Boolean =
        if (sameRecovery) passwordMatches else !alreadyApplied
}

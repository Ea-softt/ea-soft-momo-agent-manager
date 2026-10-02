package com.easoft.momoagent

import org.junit.Assert.*
import org.junit.Test

class AgentPasswordTest {
    @Test fun passwordVerificationRejectsWrongPasswordsAndDifferentSalts() {
        val salt = ByteArray(32) { it.toByte() }
        val hash = AgentPassword.hash("Agent password", salt, "PBKDF2WithHmacSHA256")
        assertEquals(32, hash.size)
        assertTrue(AgentPassword.matches("Agent password", salt, "PBKDF2WithHmacSHA256", hash))
        assertFalse(AgentPassword.matches("Wrong password", salt, "PBKDF2WithHmacSHA256", hash))
        assertFalse(AgentPassword.matches("Agent password", ByteArray(32) { 42 }, "PBKDF2WithHmacSHA256", hash))
    }
    @Test fun olderAndroidPasswordAlgorithmSupportsTheSameVerificationRules() {
        val salt = ByteArray(32) { 7 }
        val hash = AgentPassword.hash("Agent password", salt, "PBKDF2WithHmacSHA1")
        assertTrue(AgentPassword.matches("Agent password", salt, "PBKDF2WithHmacSHA1", hash))
        assertFalse(AgentPassword.matches("Wrong password", salt, "PBKDF2WithHmacSHA1", hash))
    }
    @Test fun nativeRecordAccessRequiresAnUnlockedSessionAndLocksAgainAfterSignOut() {
        AgentAuthSession.lock()
        assertThrows(IllegalStateException::class.java) { AgentAuthSession.requireUnlocked() }
        AgentAuthSession.unlock()
        try { AgentAuthSession.requireUnlocked() } finally { AgentAuthSession.lock() }
        assertThrows(IllegalStateException::class.java) { AgentAuthSession.requireUnlocked() }
    }
    @Test fun repeatedBadAttemptsAreDelayed() {
        assertEquals(0L, AgentPassword.delayAfterFailures(4))
        assertEquals(30_000L, AgentPassword.delayAfterFailures(5))
        assertEquals(60_000L, AgentPassword.delayAfterFailures(6))
        assertEquals(480_000L, AgentPassword.delayAfterFailures(100))
    }
}

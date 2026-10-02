package com.easoft.momoagent

import java.security.MessageDigest
import javax.crypto.SecretKeyFactory
import javax.crypto.spec.PBEKeySpec

object AgentPassword {
    const val ITERATIONS = 600_000
    fun hash(password: String, salt: ByteArray, algorithm: String): ByteArray {
        val spec = PBEKeySpec(password.toCharArray(), salt, ITERATIONS, 256)
        return try { SecretKeyFactory.getInstance(algorithm).generateSecret(spec).encoded }
        finally { spec.clearPassword() }
    }
    fun matches(password: String, salt: ByteArray, algorithm: String, expected: ByteArray) =
        MessageDigest.isEqual(hash(password, salt, algorithm), expected)
    fun delayAfterFailures(count: Int): Long = if (count < 5) 0 else 30_000L * (1L shl (count - 5).coerceAtMost(4))
}

object AgentAuthSession {
    @Volatile var unlocked = false
        private set
    fun unlock() { unlocked = true }
    fun lock() { unlocked = false }
    fun requireUnlocked() { check(unlocked) { "Sign in to access your records" } }
}

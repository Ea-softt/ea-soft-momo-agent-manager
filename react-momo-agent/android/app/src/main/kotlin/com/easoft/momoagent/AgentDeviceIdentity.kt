package com.easoft.momoagent

import java.security.MessageDigest

/** OS identity, not app preferences: clearing app storage cannot regenerate it. */
object AgentDeviceIdentity {
    fun installationFingerprint(androidId: String?, packageName: String, installationId: String): String {
        require(Regex("[a-f0-9]{64}").matches(installationId)) { "Invalid installation identity" }
        val device = fingerprint(androidId, packageName)
        return MessageDigest.getInstance("SHA-256").digest("MoMoAgentInstallation:v1:$device:$installationId".toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it.toInt() and 255) }
    }
    fun fingerprint(androidId: String?, packageName: String): String {
        val value = androidId?.trim()?.lowercase() ?: ""
        require(Regex("[0-9a-f]{1,16}").matches(value) && value.any { it != '0' } && value != "9774d56d682e549c") {
            "This phone's identity is unavailable. Activation cannot start a new trial."
        }
        return MessageDigest.getInstance("SHA-256").digest("MoMoAgentDevice:v1:$packageName:$value".toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it.toInt() and 255) }
    }
}

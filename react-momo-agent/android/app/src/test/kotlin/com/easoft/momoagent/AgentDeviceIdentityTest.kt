package com.easoft.momoagent

import org.junit.Assert.*
import org.junit.Test

class AgentDeviceIdentityTest {
    @Test fun reinstallChangesPaymentIdentityButRestartKeepsIt() {
        val first = AgentDeviceIdentity.installationFingerprint("ab0123456789cdef", "com.easoft.momoagent", "a".repeat(64))
        assertEquals(first, AgentDeviceIdentity.installationFingerprint("ab0123456789cdef", "com.easoft.momoagent", "a".repeat(64)))
        assertNotEquals(first, AgentDeviceIdentity.installationFingerprint("ab0123456789cdef", "com.easoft.momoagent", "b".repeat(64)))
        assertTrue(Regex("[0-9a-f]{64}").matches(first))
    }
    @Test fun sameOsIdentityIsStableWithoutAppStorageOrAccountDetails() {
        val first = AgentDeviceIdentity.fingerprint("ab0123456789cdef", "com.easoft.momoagent")
        assertEquals(first, AgentDeviceIdentity.fingerprint("AB0123456789CDEF", "com.easoft.momoagent"))
        assertTrue(Regex("[0-9a-f]{64}").matches(first))
        assertFalse(first.contains("ab0123456789cdef"))
        assertNotEquals(first, AgentDeviceIdentity.fingerprint("bb0123456789cdef", "com.easoft.momoagent"))
        assertNotEquals(first, AgentDeviceIdentity.fingerprint("ab0123456789cdef", "another.app"))
    }
    @Test fun unavailableOrSharedBrokenIdentifiersCannotCreateRandomReplacementTrials() {
        for (id in listOf(null, "", "0000000000000000", "9774d56d682e549c", "not-an-id")) {
            assertThrows(IllegalArgumentException::class.java) { AgentDeviceIdentity.fingerprint(id, "com.easoft.momoagent") }
        }
    }
}

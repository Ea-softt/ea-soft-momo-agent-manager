package com.easoft.momoagent

import org.junit.Assert.assertArrayEquals
import org.junit.Test

class AgentSimPermissionsTest {
    @Test fun olderAndroidDoesNotRequestAnUnavailablePermission() {
        assertArrayEquals(arrayOf("sim"), AgentSimPermissions.aliases(24))
        assertArrayEquals(arrayOf("sim"), AgentSimPermissions.aliases(25))
    }
    @Test fun supportedAndroidRequiresBothSimPermissions() {
        for (api in listOf(26, 30, 31, 35, 36)) {
            assertArrayEquals(arrayOf("sim", "simNumbers"), AgentSimPermissions.aliases(api))
        }
    }
}

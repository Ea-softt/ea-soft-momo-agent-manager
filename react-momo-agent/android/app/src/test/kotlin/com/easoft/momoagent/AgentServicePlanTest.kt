package com.easoft.momoagent

import org.junit.Assert.*
import org.junit.Test

class AgentServicePlanTest {
    @Test fun paymentToAgentStopsAfterAmountForManualReferenceEntry() {
        val plan = AgentServicePlan.build("PAY_TO_AGENT", "0241230007", "25.50")
        assertEquals("*171#", plan.code)
        assertEquals(listOf("1", "1", "0241230007", "0241230007", "25.50"), plan.steps.map { it.reply })
        assertTrue(plan.steps[3].confirmPhone)
        assertEquals("{{phoneConfirm}}", plan.steps[3].replyKind)
        assertEquals("{{amount}}", plan.steps.last().replyKind)
        assertFalse(plan.steps.any { it.replyKind == "{{reference}}" })
        assertTrue(plan.steps.take(2).all { it.replyKind == "menu_option" })
        assertFalse(plan.steps.any { it.prompt.contains("pin", ignoreCase = true) })
    }
    @Test fun premiumCashInUsesFixedMtnOptionsAndLeavesAuthorizationToTheUser() {
        val plan = AgentServicePlan.build("PREMIUM_CASH_IN", "0541021978", "5.50")
        assertEquals("*171#", plan.code)
        assertEquals(listOf("3", "1", "0541021978", "0541021978", "5.50"), plan.steps.map { it.reply })
        assertTrue(plan.steps[3].confirmPhone)
        assertEquals("{{phoneConfirm}}", plan.steps[3].replyKind)
        assertEquals("{{amount}}", plan.steps.last().replyKind)
        assertTrue(plan.steps.take(2).all { it.replyKind == "menu_option" })
        assertFalse(plan.steps.any { it.prompt.contains("pin", ignoreCase = true) })
        assertThrows(IllegalArgumentException::class.java) { AgentServicePlan.build("PREMIUM_CASH_IN", "0541021977", "5.50") }
    }
    @Test fun commissionWithdrawalEntersAmountAndLeavesPinToAgent() {
        val plan = AgentServicePlan.build("WITHDRAW_COMMISSION", amount = "25.50")
        assertEquals("*171#", plan.code)
        assertEquals(listOf("7", "2", "2", "25.50"), plan.steps.map { it.reply })
        assertTrue(plan.steps.take(3).all { it.replyKind == "menu_option" })
        assertEquals("{{amount}}", plan.steps.last().replyKind)
        assertFalse(plan.steps.any { it.prompt.contains("pin", ignoreCase = true) })
        for (amount in listOf("", "0", "-5", "5*1234", "1.001", "NaN", "1e3", "1000000000")) {
            assertThrows(IllegalArgumentException::class.java) { AgentServicePlan.build("WITHDRAW_COMMISSION", amount = amount) }
        }
    }
    @Test fun airtimeShortcutContainsOnlyValidatedAmountAndRecipient() {
        val plan = AgentServicePlan.build("AIRTIME", "0241230007", "5.00")
        assertEquals("*171*22*5*0241230007#", plan.code)
        assertTrue(plan.steps.isEmpty())
        assertEquals("*171*22*2.5*0241230007#", AgentServicePlan.build("AIRTIME", "0241230007", "2.50").code)
    }
    @Test fun allAccountMenusFollowTheSuppliedMtnOptionSequences() {
        val paths = mapOf("BALANCE" to listOf("7", "1"), "CASH_IN_COMMISSION" to listOf("7", "2", "3"),
            "CASH_OUT_COMMISSION" to listOf("7", "2", "1"), "SMALL_STATEMENT" to listOf("7", "4", "1"))
        for ((action, replies) in paths) {
            val plan = AgentServicePlan.build(action)
            assertEquals("*171#", plan.code)
            assertEquals(replies, plan.steps.map { it.reply })
            assertTrue(plan.steps.all { it.replyKind == "menu_option" })
        }
    }
    @Test fun invalidDetailsAndShortcodeInjectionAreRejectedBeforeDialing() {
        for (phone in listOf("024123456", "02412345678", "0241234567#", "*171#")) {
            assertThrows(IllegalArgumentException::class.java) { AgentServicePlan.build("AIRTIME", phone, "5") }
        }
        for (amount in listOf("0", "-5", "5*1234", "1.001", "NaN", "1e3", "1000000000")) {
            assertThrows(IllegalArgumentException::class.java) { AgentServicePlan.build("PAY_TO_AGENT", "0241234567", amount) }
        }
        assertThrows(IllegalStateException::class.java) { AgentServicePlan.build("UNKNOWN") }
    }
}

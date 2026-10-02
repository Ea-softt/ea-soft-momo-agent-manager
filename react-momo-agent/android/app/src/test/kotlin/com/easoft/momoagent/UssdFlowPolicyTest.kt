package com.easoft.momoagent

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class UssdFlowPolicyTest {
    @Test fun serviceMenuSelectionRequiresTheExactVisibleNumberAndNeverFillsProtectedFields() {
        assertTrue(UssdFlowPolicy.mayReply("1. Pay To Agent\n2. Cash Out\n7. Account", "7", false, replyKind = "menu_option"))
        assertTrue(UssdFlowPolicy.mayReply("1) Cash Out Commission\n2) Other\n3) Cash In Commission", "3", false, replyKind = "menu_option"))
        assertTrue(UssdFlowPolicy.mayReply("1 Main balance\n0 Back", "1", false, replyKind = "menu_option"))
        for (prompt in listOf("17. Account", "Enter amount 7", "Enter agent number", "Enter PIN\n7. Account", "Confirm payment\n1. Yes")) {
            assertFalse(UssdFlowPolicy.mayReply(prompt, "7", false, replyKind = "menu_option"))
        }
        assertFalse(UssdFlowPolicy.mayReply("7. Account", "7", true, replyKind = "menu_option"))
    }
    @Test fun paymentToAgentRecognizesAgentNumbersAndTheirDedicatedRepeatPrompt() {
        assertTrue(UssdFlowPolicy.mayReply("Enter agent number", "Mobile number", false, replyKind = "{{phone}}"))
        assertTrue(UssdFlowPolicy.mayReply("Re-enter agent number", "Re-enter number", false, true, "{{phoneConfirm}}"))
        assertFalse(UssdFlowPolicy.mayReply("Re-enter agent number", "Mobile number", false, replyKind = "{{phone}}"))
        assertFalse(UssdFlowPolicy.mayReply("Enter agent PIN", "Mobile number", false, replyKind = "{{phone}}"))
    }
    @Test fun customerNumberUsesAppValueDespiteCarrierWording() {
        for (prompt in listOf("Enter customer number", "Please enter mobile number", "Enter customer's mobile number", "Enter Customer\nNumber", "Enter MSISDN")) {
            assertTrue(UssdFlowPolicy.mayReply(prompt, "Mobile Number", false, false, "{{phone}}"))
        }
        assertTrue(UssdFlowPolicy.mayReply("Confirm customer number", "Re-enter", false, true, "{{phoneConfirm}}"))
        assertTrue(UssdFlowPolicy.mayReply("Re-enter customer's mobile number", "Re-enter", false, true, "{{phoneConfirm}}"))
        assertFalse(UssdFlowPolicy.mayReply("Confirm customer number", "Mobile Number", false, false, "{{phone}}"))
    }

    @Test fun amountAndReferenceUseAppValuesOnlyAtTheirOwnFields() {
        assertTrue(UssdFlowPolicy.mayReply("Enter withdrawal amount (GHS)", "Enter Amount", false, false, "{{amount}}"))
        assertTrue(UssdFlowPolicy.mayReply("Amount to deposit:", "Enter Amount", false, false, "{{amount}}"))
        assertTrue(UssdFlowPolicy.mayReply("Enter reference number", "Reference", false, false, "{{reference}}"))
        assertFalse(UssdFlowPolicy.mayReply("Enter customer number", "Amount", false, false, "{{amount}}"))
        assertFalse(UssdFlowPolicy.mayReply("Enter amount", "Mobile Number", false, false, "{{phone}}"))
        assertFalse(UssdFlowPolicy.mayReply("Enter account number", "Mobile Number", false, false, "{{phone}}"))
        assertFalse(UssdFlowPolicy.mayReply("Enter customer number and amount", "Amount", false, false, "{{amount}}"))
    }

    @Test fun fieldAliasesNeverBypassPinOrAuthorization() {
        for (kind in listOf("{{phone}}", "{{phoneConfirm}}", "{{amount}}", "{{reference}}")) {
            for (prompt in listOf("Enter merchant MoMo PIN", "Enter PIN for customer number", "Confirm amount", "Approve transfer", "Reference and password")) {
                assertFalse(UssdFlowPolicy.mayReply(prompt, "Mobile Number", false, kind == "{{phoneConfirm}}", kind))
            }
        }
        assertFalse(UssdFlowPolicy.mayReply("Enter customer number", "Mobile Number", true, false, "{{phone}}"))
    }

    @Test fun repeatedNumberIsAllowedOnlyAtItsDedicatedStep() {
        assertTrue(UssdFlowPolicy.mayReply("Re-enter mobile number to confirm", "Re-enter", false, true))
        assertTrue(UssdFlowPolicy.mayReply("Confirm customer number", "Confirm customer number", false, true))
        assertFalse(UssdFlowPolicy.mayReply("Confirm customer number", "Confirm customer number", false))
        for (prompt in listOf("Confirm transaction for mobile number", "Enter PIN to confirm mobile number", "Confirm amount", "Confirm mobile number")) {
            assertFalse(UssdFlowPolicy.mayReply(prompt, prompt, true, true))
        }
        for (prompt in listOf("Confirm transaction for mobile number", "Enter PIN to confirm mobile number", "Confirm amount")) {
            assertFalse(UssdFlowPolicy.mayReply(prompt, prompt, false, true))
        }
    }
    @Test fun onlyMatchingNonProtectedMenusMayReceiveReplies() {
        assertTrue(UssdFlowPolicy.mayReply("Please enter customer number", "Enter customer number", false))
        assertFalse(UssdFlowPolicy.mayReply("Enter amount", "Enter customer number", false))
        assertFalse(UssdFlowPolicy.mayReply("Enter customer number", "Enter customer number", true))
    }

    @Test fun authorizationOverridesAnyConfiguredMatch() {
        for (prompt in listOf("Enter PIN for customer number", "Confirm amount", "Enter password", "Approve transfer", "Enter secret code")) {
            assertTrue(UssdFlowPolicy.needsUser(prompt))
            assertFalse(UssdFlowPolicy.mayReply(prompt, prompt, false))
        }
    }
}

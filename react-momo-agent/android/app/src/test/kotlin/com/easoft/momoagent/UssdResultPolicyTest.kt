package com.easoft.momoagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class UssdResultPolicyTest {
    private fun result(text: String, submitted: Boolean = true) = UssdResultPolicy.outcome(text, "0241234567", "100.01", submitted)
    @Test fun successRequiresCompletedTransactionAndMatchingCustomerAndAmount() {
        assertEquals("SUCCESSFUL", result("Transaction completed successfully. Customer: 0241234567. Amount: GHS 100.01"))
        assertEquals("SUCCESSFUL", result("Withdrawal successful. 233241234567. GHS 100.01"))
        assertNull(result("Transaction successful"))
        assertNull(result("Transaction successful. 0249999999. GHS 100.01"))
        assertNull(result("Transaction successful. 0241234567. GHS 100.02"))
        assertNull(result("Transaction successful. 0241234567. GHS 100.011"))
        assertNull(result("Transaction successful. 0241234567. Amount GHS 50.00. Balance: GHS 100.01"))
        assertNull(result("Transaction successful. 0241234567. GHS 100.01", false))
    }
    @Test fun explicitFailuresDoNotRequireReferenceSubmission() {
        for (message in listOf("Transaction failed", "Transaction declined", "Insufficient funds", "Incorrect Merchant PIN")) assertEquals("FAILED", result(message, false))
    }
    @Test fun menusRequestsAmbiguousResultsAndTimeoutsAreNeverSuccessOrFailure() {
        for (message in listOf("Enter PIN", "Confirm amount GHS 100.01", "Request submitted successfully", "Login successful", "Connection timed out", "Processing transaction", "Transaction successful? 0241234567 GHS 100.01", "Transaction successful but transaction failed. 0241234567 GHS 100.01")) assertNull(result(message))
    }
}

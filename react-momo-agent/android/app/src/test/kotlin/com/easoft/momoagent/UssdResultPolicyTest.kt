package com.easoft.momoagent

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class UssdResultPolicyTest {
    @Test fun financialServicesOnlyAcceptTheirOwnCompletedResults() {
        fun service(text: String) = UssdResultPolicy.outcome(text, "0241234567", "100.01", true, true, true)
        assertEquals("SUCCESSFUL", service("You have successfully paid GHS 100.01 to 0241234567"))
        assertEquals("SUCCESSFUL", service("Transaction successful"))
        assertEquals("FAILED", service("Transaction failed"))
        assertNull(service("Transaction successful. 0249999999. GHS 100.01"))
        assertNull(service("Transaction successful. 0241234567. GHS 100.02"))
        assertNull(service("Cash In made for GHS 100.01 to CUSTOMER. Financial Transaction Id: 90671672776."))
        assertNull(service("Current Balance: GHS 100.01"))
        assertNull(service("Request submitted successfully"))
    }
    @Test fun commissionWithdrawalReceiptsRequireAuthorizationAndMatchingAmount() {
        fun commission(text: String, authorized: Boolean = true) = UssdResultPolicy.outcome(text, "", "25.50", true, authorized, true)
        assertEquals("SUCCESSFUL", commission("Commission withdrawal successful. GHS 25.50"))
        assertNull(commission("Commission withdrawal successful. GHS 25.50", false))
        assertNull(commission("Commission withdrawal successful. GHS 26.00"))
        assertNull(commission("Enter PIN"))
        assertNull(commission("Current Balance: GHS 25.50"))
        assertEquals("FAILED", commission("Withdrawal failed"))
    }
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
    @Test fun receiptsWithDetailsBeforeTheirSuccessStatementAreRecognized() {
        assertEquals("SUCCESSFUL", result("Cash out of GHS 100.01 from 0241234567 was successful"))
        assertEquals("SUCCESSFUL", result("You have successfully deposited GHS 100.01 to 0241234567"))
        assertEquals("FAILED", result("Withdrawal was unsuccessful"))
        assertEquals("FAILED", result("Transaction was not successful"))
    }
    @Test fun shortReceiptsRequireObservedAuthorizationAndCannotOverrideConflictingDetails() {
        fun authorized(text: String, submitted: Boolean = true) = UssdResultPolicy.outcome(text, "0241234567", "100.01", submitted, true)
        assertEquals("SUCCESSFUL", authorized("Transaction successful"))
        assertNull(authorized("Transaction successful", false))
        assertNull(authorized("Transaction successful. 0249999999. GHS 100.01"))
        assertNull(authorized("Transaction successful. 0241234567. GHS 100.02"))
        assertNull(authorized("Transaction successful. GHS 100.011"))
        assertNull(authorized("You could not successfully withdraw GHS 100.01"))
        assertNull(authorized("You have not successfully paid GHS 100.01"))
        for (text in listOf("Login successful", "Request submitted successfully", "Transaction pending", "Connection timed out", "Transaction will be successful", "Transaction successful?")) assertNull(authorized(text))
    }
    @Test fun mtnMadeForReceiptsIgnoreBalancesFeesAndPromotionalText() {
        val cashIn = "Cash In made for GHS 50.00 to CUSTOMER NAME. Current Balance: GHS 15880.09 Available Balance: GHS 15880.09. Financial Transaction Id: 90671672776. TRANSACTION FEE IS 0. Buy airtime from your MoMo wallet and enjoy 100% bonus."
        val cashOut = "Cash Out made for GHS 45.00 for CUSTOMER NAME.Current Balance GHS 15988.11 Available Balance GHS 15988.11.Financial Transaction ID: 90546351617.Transaction fee is GHS 0.00. Buy airtime from your MoMo wallet and enjoy 100% bonus."
        assertEquals("SUCCESSFUL", UssdResultPolicy.outcome(cashIn, "0241234567", "50.00", true, true))
        assertEquals("SUCCESSFUL", UssdResultPolicy.outcome(cashOut, "0241234567", "45.00", true, true))
        assertNull(UssdResultPolicy.outcome(cashIn, "0241234567", "50.00", true, false))
        assertNull(UssdResultPolicy.outcome(cashIn, "0241234567", "50.00", false, true))
        assertNull(UssdResultPolicy.outcome(cashIn, "0241234567", "15880.09", true, true))
        assertNull(UssdResultPolicy.outcome(cashOut, "0241234567", "0.00", true, true))
        assertNull(UssdResultPolicy.outcome(cashIn.replace("Financial Transaction Id: 90671672776.", ""), "0241234567", "50.00", true, true))
    }
    @Test fun premiumCashInRequiresTheCompletedMatchingMtnReceiptAndReturnsOnlyItsTransactionId() {
        val prompt = "Cash In made for GHS 5.50 to 233541021978. Financial Transaction Id: 90671672776."
        assertNull(UssdResultPolicy.outcome("Cash In made from COMPANY will be GHS 5.50 to 233541021978. Continue?", "0541021978", "5.50", true, true, true, true))
        assertNull(UssdResultPolicy.outcome(prompt, "0541021978", "5.50", true, false, true, true))
        assertNull(UssdResultPolicy.outcome(prompt, "0541021978", "5.00", true, true, true, true))
        assertEquals("SUCCESSFUL", UssdResultPolicy.outcome(prompt, "0541021978", "5.50", true, true, true, true))
        assertEquals("90671672776", UssdResultPolicy.transactionId(prompt))
        assertNull(UssdResultPolicy.transactionId("Transaction successful"))
    }
    @Test fun menusRequestsAmbiguousResultsAndTimeoutsAreNeverSuccessOrFailure() {
        for (message in listOf("Enter PIN", "Confirm amount GHS 100.01", "Request submitted successfully", "Login successful", "Connection timed out", "Processing transaction", "Transaction successful? 0241234567 GHS 100.01", "Transaction successful but transaction failed. 0241234567 GHS 100.01")) assertNull(result(message))
    }
}

package com.easoft.momoagent

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PremiumMtnPaymentSmsTest {
    private val receipt = "You have successfully sent GHS 5.50 to EMMANUEL ACKAH (0541021978). " +
        "Transaction ID: 12345678901. New balance: GHS 44.50."

    @Test fun acceptsExactMtnRecipientAndConfiguredAmount() {
        assertTrue(PremiumMtnPaymentSms.matches("MobileMoney", receipt, 550))
        assertTrue(PremiumMtnPaymentSms.matches("Mobile Money", receipt, 550))
        assertTrue(PremiumMtnPaymentSms.matches("MTN MoMo", receipt, 550))
    }

    @Test fun rejectsWrongSenderNameAmountAndFailedReceipts() {
        assertFalse(PremiumMtnPaymentSms.matches("OtherSender", receipt, 550))
        assertFalse(PremiumMtnPaymentSms.matches("MobileMoney", receipt.replace("EMMANUEL ACKAH", "OTHER PERSON"), 550))
        assertFalse(PremiumMtnPaymentSms.matches("MobileMoney", receipt.replace("GHS 5.50", "GHS 5.00"), 550))
        assertFalse(PremiumMtnPaymentSms.matches("MobileMoney", receipt.replace("successfully sent", "failed"), 550))
    }

    @Test fun doesNotUseTheWalletBalanceAsThePaymentAmount() {
        val receiptWithMatchingBalance = receipt.replace("GHS 5.50", "GHS 4.50")
            .replace("GHS 44.50", "GHS 5.50")
        assertFalse(PremiumMtnPaymentSms.matches("MobileMoney", receiptWithMatchingBalance, 550))
    }
}

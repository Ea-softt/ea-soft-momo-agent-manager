package com.easoft.momoagent

import java.math.BigDecimal

data class AgentServicePlan(val code: String, val steps: List<UssdStep>) {
    companion object {
        fun build(action: String, phone: String = "", amount: String = ""): AgentServicePlan {
            fun option(number: String) = UssdStep(number, number, replyKind = "menu_option")
            if (action == "PREMIUM_CASH_IN") require(phone == "0541021978") { "Premium cash-in must use the configured company number" }
            if (action in listOf("PAY_TO_AGENT", "AIRTIME", "BUNDLE", "PREMIUM_CASH_IN")) {
                require(Regex("0[0-9]{9}").matches(phone)) { "Enter exactly 10 phone digits, starting with 0" }
            }
            if (action in listOf("PAY_TO_AGENT", "AIRTIME", "BUNDLE", "WITHDRAW_COMMISSION", "PREMIUM_CASH_IN")) {
                require(Regex("[0-9]{1,9}(?:\\.[0-9]{1,2})?").matches(amount) && BigDecimal(amount) > BigDecimal.ZERO) { "Enter a valid amount with at most two decimal places" }
            }
            return when (action) {
                // Leave the carrier reference prompt and all remaining steps to the agent.
                "PAY_TO_AGENT" -> AgentServicePlan("*171#", listOf(option("1"), option("1"),
                    UssdStep("Mobile number", phone, replyKind = "{{phone}}"),
                    UssdStep("Re-enter number", phone, true, "{{phoneConfirm}}"),
                    UssdStep("Amount", amount, replyKind = "{{amount}}")))
                "PREMIUM_CASH_IN" -> AgentServicePlan("*171#", listOf(option("3"), option("1"),
                    UssdStep("Mobile number", phone, replyKind = "{{phone}}"),
                    UssdStep("Re-enter number", phone, true, "{{phoneConfirm}}"),
                    UssdStep("Amount", amount, replyKind = "{{amount}}")))
                "AIRTIME" -> AgentServicePlan("*171*22*${BigDecimal(amount).stripTrailingZeros().toPlainString()}*$phone#", emptyList())
                "BUNDLE" -> AgentServicePlan("*171#", listOf(
                    option("5"), option("2"), option("1"), option("1"), option("2"),
                    UssdStep("Mobile number", phone, replyKind = "{{phone}}"),
                    UssdStep("Re-enter number", phone, true, "{{phoneConfirm}}"),
                    option("1"),
                    UssdStep("Amount", amount, replyKind = "{{amount}}"),
                    option("1"), option("2")
                ))
                "BALANCE" -> AgentServicePlan("*171#", listOf(option("7"), option("1")))
                "CASH_IN_COMMISSION" -> AgentServicePlan("*171#", listOf(option("7"), option("2"), option("3")))
                "CASH_OUT_COMMISSION" -> AgentServicePlan("*171#", listOf(option("7"), option("2"), option("1")))
                "WITHDRAW_COMMISSION" -> AgentServicePlan("*171#", listOf(option("7"), option("2"), option("2"),
                    UssdStep("Amount", amount, replyKind = "{{amount}}")))
                "SMALL_STATEMENT" -> AgentServicePlan("*171#", listOf(option("7"), option("4"), option("1")))
                else -> error("Unknown agent service")
            }
        }
    }
}

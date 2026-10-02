package com.easoft.momoagent

import java.math.BigDecimal

/** Only explicit terminal carrier results; requests, menus and timeouts are not payments. */
object UssdResultPolicy {
    fun outcome(text: String, phone: String, amount: String, referenceSubmitted: Boolean): String? {
        val message = text.replace(Regex("\\s+"), " ")
        if (message.contains('?') || Regex("\\b(enter|input|confirm|confirmation|authorize|approve|pending|processing|request submitted|request received|not yet|will be|would be)\\b", RegexOption.IGNORE_CASE).containsMatchIn(message)) return null
        val failed = Regex("\\b(transaction (?:has |was |is )?(?:failed|unsuccessful|declined|rejected)|insufficient (?:funds|balance)|(?:invalid|incorrect|wrong) (?:merchant |momo |agent )?pin)\\b", RegexOption.IGNORE_CASE).containsMatchIn(message)
        val succeeded = Regex("\\b(?:transaction|withdrawal|deposit|cash[ -]?(?:in|out)) (?:was |has been |is )?(?:completed )?successful(?:ly)?\\b", RegexOption.IGNORE_CASE).containsMatchIn(message)
        if (failed && succeeded) return null
        if (failed) return "FAILED"
        if (!referenceSubmitted || !succeeded) return null
        val samePhone = Regex("(?<![0-9])(?:0[0-9]{9}|233[0-9]{9})(?![0-9])").findAll(message).any { it.value.takeLast(9) == phone.takeLast(9) }
        val sameAmount = Regex("(?:GHS|GH[₵¢]|amount\\s*[:=]?)\\s*([0-9]+(?:,[0-9]{3})*(?:\\.[0-9]{1,2})?)(?![0-9,]|\\.[0-9])", RegexOption.IGNORE_CASE)
            .findAll(message).any {
                val label = message.substring(0, it.range.first).takeLast(60)
                val isBalanceOrFee = Regex("\\b(balance|fee|fees|commission)\\b[^.;]*$", RegexOption.IGNORE_CASE).containsMatchIn(label)
                !isBalanceOrFee && runCatching { BigDecimal(it.groupValues[1].replace(",", "")).compareTo(BigDecimal(amount)) == 0 }.getOrDefault(false)
            }
        return if (samePhone && sameAmount) "SUCCESSFUL" else null
    }
}

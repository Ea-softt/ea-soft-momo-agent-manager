package com.easoft.momoagent

import java.math.BigDecimal

/** Only explicit terminal carrier results; requests, menus and timeouts are not payments. */
object UssdResultPolicy {
    fun outcome(text: String, phone: String, amount: String, referenceSubmitted: Boolean, authorizationSeen: Boolean = false,
        financialService: Boolean = false, premiumPayment: Boolean = false): String? {
        val message = text.replace(Regex("\\s+"), " ")
        if (financialService && !premiumPayment && Regex("\\bcash[ -]?(?:in|out) made for\\b", RegexOption.IGNORE_CASE).containsMatchIn(message)) return null
        if (message.contains('?') || Regex("\\b(enter|input|confirm|confirmation|authorize|approve|pending|processing|request submitted|request received|not yet|will be|would be)\\b", RegexOption.IGNORE_CASE).containsMatchIn(message)) return null
        val failed = Regex("\\b((?:transaction|withdrawal|deposit|cash[ -]?(?:in|out)) (?:has |has been |was |is )?(?:failed|unsuccessful|declined|rejected|cancelled|canceled|not successful)|insufficient (?:funds|balance)|(?:invalid|incorrect|wrong) (?:merchant |momo |agent )?pin)\\b", RegexOption.IGNORE_CASE).containsMatchIn(message)
        val mtnReceipt = Regex("\\bcash[ -]?(?:in|out) made for\\s+GHS\\s+[0-9]", RegexOption.IGNORE_CASE).containsMatchIn(message) &&
            Regex("\\bfinancial transaction id\\s*:\\s*[0-9]+\\b", RegexOption.IGNORE_CASE).containsMatchIn(message)
        if (premiumPayment && (!mtnReceipt || !authorizationSeen)) return null
        val succeeded = mtnReceipt || Regex("\\b(?:(?:transaction|withdrawal|deposit|cash[ -]?(?:in|out)) (?:was |has been |is )?(?:completed )?successful(?:ly)?|(?:transaction|withdrawal|deposit|cash[ -]?(?:in|out)) [^!?;]{1,160}? (?:was|has been|is) successful|successfully (?:withdrawn|withdrew|deposited|transferred|paid)|(?:withdrawn|deposited|transferred|paid) successfully)\\b", RegexOption.IGNORE_CASE).containsMatchIn(message)
        if (failed && succeeded) return null
        if (failed) return "FAILED"
        if (Regex("\\b(not|never|cannot|can't|could not|unable to)\\b", RegexOption.IGNORE_CASE).containsMatchIn(message)) return null
        if (!referenceSubmitted || !succeeded) return null
        val phones = Regex("(?<![0-9])(?:0[0-9]{9}|233[0-9]{9})(?![0-9])").findAll(message).map { it.value.takeLast(9) }.toList()
        val amounts = Regex("(?:GHS|GH[₵¢]|amount\\s*[:=]?)\\s*([0-9][0-9,]*(?:\\.[0-9]+)?)", RegexOption.IGNORE_CASE)
            .findAll(message).filter {
                val label = message.substring(0, it.range.first).takeLast(60)
                val isBalanceOrFee = Regex("\\b(balance|fee|fees|commission)\\b[^.;]*$", RegexOption.IGNORE_CASE).containsMatchIn(label)
                !isBalanceOrFee
            }.map { it.groupValues[1] }.toList()
        // An explicit mismatch must never fall back to the short-message rule.
        if (phones.any { it != phone.takeLast(9) } || amounts.any {
                !Regex("[0-9]+(?:,[0-9]{3})*(?:\\.[0-9]{1,2})?").matches(it) ||
                    !runCatching { BigDecimal(it.replace(",", "")).compareTo(BigDecimal(amount)) == 0 }.getOrDefault(false)
            }) return null
        // Some terminal receipts omit customer/amount. Bind those to this session only
        // after every detail was sent and the carrier's PIN screen was observed.
        return if ((phones.isNotEmpty() && amounts.isNotEmpty()) || authorizationSeen) "SUCCESSFUL" else null
    }
    fun transactionId(text: String): String? =
        Regex("\\bfinancial transaction id\\s*:\\s*([0-9]{8,20})\\b", RegexOption.IGNORE_CASE)
            .find(text.replace(Regex("\\s+"), " "))?.groupValues?.get(1)
}

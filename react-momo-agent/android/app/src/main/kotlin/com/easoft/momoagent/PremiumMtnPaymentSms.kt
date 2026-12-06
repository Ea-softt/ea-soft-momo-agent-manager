package com.easoft.momoagent

import java.math.BigDecimal
import java.security.MessageDigest

object PremiumMtnPaymentSms {
    private val transactionIdPattern = Regex(
        """(?i)\b(?:financial\s+transaction\s+id|transaction\s*id|txid)\s*[:#-]?\s*([A-Z0-9-]{6,30})\b"""
    )
    private val amountPattern = Regex(
        """(?i)(?:GHS|GH[₵¢c]|GHC)\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.([0-9]{1,2}))?"""
    )
    private val recipientPattern = Regex("""(?i)\bEMMANUEL[\s.]+ACKAH\b""")
    private val paymentPattern = Regex(
        """(?i)\b(?:you\s+have\s+(?:successfully\s+)?(?:sent|transferred)|sent\s+to|transfer(?:red)?\s+to|cash[- ]?in\s+made\s+for|payment\s+made\s+for)\b"""
    )
    private val failurePattern = Regex(
        """(?i)\b(?:failed|unsuccessful|declined|rejected|cancelled|canceled|reversed|pending)\b"""
    )
    private val excludedAmountPrefix = Regex("""(?i)\b(?:balance|fee|commission|levy|tax|charge)\b[^.;]*$""")

    fun matches(sender: String, body: String, expectedPesewas: Int): Boolean {
        val cleanSender = sender.trim()
        val isMtnSender = cleanSender.replace("\\s+".toRegex(), "").equals("MobileMoney", ignoreCase = true) ||
            Regex("""(?i)\b(?:mtn(?:\s*momo)?|mobile\s*money|momo|m-money)\b""").containsMatchIn(cleanSender)
        if (!isMtnSender || expectedPesewas <= 0 ||
            failurePattern.containsMatchIn(body) || !recipientPattern.containsMatchIn(body) ||
            !paymentPattern.containsMatchIn(body) || transactionId(body) == null) return false
        return transactionAmount(body) == expectedPesewas
    }

    fun transactionId(body: String): String? =
        transactionIdPattern.find(body)?.groupValues?.getOrNull(1)?.trim()

    fun paymentReference(transactionId: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest("mtn-premium:$transactionId".toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it.toInt() and 255) }
        return "EA-${digest.take(36)}"
    }

    private fun transactionAmount(body: String): Int? {
        for (match in amountPattern.findAll(body)) {
            val prefix = body.substring(maxOf(0, match.range.first - 45), match.range.first)
            if (excludedAmountPrefix.containsMatchIn(prefix)) continue
            val whole = match.groupValues[1].replace(",", "")
            val fraction = match.groupValues[2].padEnd(2, '0')
            val pesewas = runCatching { BigDecimal(whole).movePointRight(2).add(BigDecimal(fraction)).intValueExact() }
                .getOrNull()
            if (pesewas != null && pesewas > 0) return pesewas
        }
        return null
    }
}

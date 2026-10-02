package com.easoft.momoagent

object UssdFlowPolicy {
    private fun normalized(prompt: String) = prompt.replace(Regex("\\s+"), " ").replace('’', '\'')
    private val phoneLabel = Regex("\\b(?:(?:customer(?:'s)?|agent(?:'s)?|recipient(?:'s)?|mobile|phone|telephone)\\s+(?:(?:mobile|phone|telephone)\\s+)?(?:number|no\\b)|msisdn)\\b", RegexOption.IGNORE_CASE)
    private val amountLabel = Regex("\\bamount\\b", RegexOption.IGNORE_CASE)
    private val referenceLabel = Regex("\\b(reference|ref)\\b", RegexOption.IGNORE_CASE)
    private val protectedPrompt = Regex("\\b(pin|password|passcode|secret|confirm|confirmation|authorize|authorise|approve|approval)\\b", RegexOption.IGNORE_CASE)
    fun isPhoneConfirmation(prompt: String) =
        Regex("\\b(re[ -]?enter|repeat|confirm|confirmation)\\b", RegexOption.IGNORE_CASE).containsMatchIn(prompt) &&
        phoneLabel.containsMatchIn(normalized(prompt)) &&
        !Regex("\\b(pin|password|passcode|secret|authorize|authorise|approve|approval|amount|payment|transaction|transfer|withdrawal)\\b", RegexOption.IGNORE_CASE).containsMatchIn(prompt)
    fun needsUser(prompt: String, confirmPhone: Boolean = false) =
        protectedPrompt.containsMatchIn(prompt) && !(confirmPhone && isPhoneConfirmation(prompt))
    /** Match the field being requested, rather than one handset's exact wording. */
    private fun matchesField(prompt: String, kind: String): Boolean {
        val text = normalized(prompt)
        val phone = phoneLabel.containsMatchIn(text)
        val amount = amountLabel.containsMatchIn(text)
        val reference = referenceLabel.containsMatchIn(text)
        return when (kind) {
            "{{phone}}" -> phone && !amount && !reference && !isPhoneConfirmation(text)
            "{{phoneConfirm}}" -> isPhoneConfirmation(text) && !amount && !reference
            "{{amount}}" -> amount && !phone && !reference
            "{{reference}}" -> reference && !phone && !amount
            else -> false
        }
    }
    private fun matchesMenuOption(prompt: String, expected: String): Boolean {
        if (!Regex("[0-9]{1,2}").matches(expected)) return false
        if (phoneLabel.containsMatchIn(prompt) || amountLabel.containsMatchIn(prompt) || referenceLabel.containsMatchIn(prompt)) return false
        val entries = Regex("(?:^|\\s)([0-9]{1,2})(?:[.)\\]:-]\\s*|\\s+)\\p{L}").findAll(prompt)
        return entries.any { it.groupValues[1] == expected }
    }
    fun mayReply(prompt: String, expected: String, passwordField: Boolean, confirmPhone: Boolean = false, replyKind: String = "") =
        !passwordField && !needsUser(prompt, confirmPhone) && (!confirmPhone || isPhoneConfirmation(prompt)) &&
        (if (replyKind == "menu_option") matchesMenuOption(prompt, expected)
         else expected.length >= 4 && if (replyKind.startsWith("{{")) matchesField(prompt, replyKind)
         else normalized(prompt).contains(normalized(expected), ignoreCase = true))
}

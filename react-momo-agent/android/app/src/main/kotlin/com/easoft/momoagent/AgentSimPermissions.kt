package com.easoft.momoagent

/** READ_PHONE_NUMBERS exists from API 26; never request it on older devices. */
object AgentSimPermissions {
    fun aliases(apiLevel: Int): Array<String> =
        if (apiLevel >= 26) arrayOf("sim", "simNumbers") else arrayOf("sim")
}

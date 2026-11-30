package com.easoft.momoagent

import com.getcapacitor.BridgeActivity
import android.os.Bundle

class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(AgentAuthPlugin::class.java)
        registerPlugin(UssdPlugin::class.java)
        registerPlugin(AgentDatabasePlugin::class.java)
        registerPlugin(SmsPlugin::class.java)
        super.onCreate(savedInstanceState)
    }
}

package com.easoft.momoagent

import com.getcapacitor.BridgeActivity
import android.os.Bundle

class MainActivity : BridgeActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(UssdPlugin::class.java)
        registerPlugin(AgentDatabasePlugin::class.java)
        super.onCreate(savedInstanceState)
    }
}

package com.easoft.momoagent

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONArray
import org.json.JSONObject

class AgentDatabaseHelper(context: Context) : SQLiteOpenHelper(context, "easoft_momo_agent.db", null, 1) {
    private val assets = context.assets
    override fun onCreate(db: SQLiteDatabase) {
        assets.open("database-schema.sql").bufferedReader().use { reader ->
            reader.readText().split(';').map { it.trim() }.filter { it.isNotEmpty() }.forEach { db.execSQL(it) }
        }
    }
    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        throw IllegalStateException("Unsupported database upgrade; existing data was not reset")
    }

    @Synchronized fun loadState(): JSONObject? {
        val db = readableDatabase
        val settings = JSONObject()
        db.rawQuery("SELECT key, value FROM settings", null).use { cursor ->
            while (cursor.moveToNext()) settings.put(cursor.getString(0), cursor.getString(1))
        }
        if (settings.length() == 0) return null
        val state = JSONObject().put("settings", settings)
        for (table in listOf("transactions", "adjustments", "closings", "ledger")) {
            val rows = JSONArray()
            db.rawQuery("SELECT payload FROM $table ORDER BY position", null).use { cursor ->
                while (cursor.moveToNext()) rows.put(JSONObject(cursor.getString(0)))
            }
            state.put(table, rows)
        }
        return state
    }

    @Synchronized fun saveState(state: JSONObject) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            for (table in listOf("settings", "transactions", "adjustments", "closings", "ledger")) db.delete(table, null, null)
            val settings = state.getJSONObject("settings")
            require(settings.length() > 0) { "Settings are required" }
            for (key in settings.keys()) {
                val value = settings.get(key)
                require(value is String) { "Invalid setting value" }
                db.insertOrThrow("settings", null, ContentValues().apply { put("key", key); put("value", value) })
            }
            for (table in listOf("transactions", "adjustments", "closings", "ledger")) {
                val rows = state.getJSONArray(table)
                for (position in 0 until rows.length()) {
                    val row = rows.getJSONObject(position)
                    val values = ContentValues().apply { put("position", position); put("payload", row.toString()) }
                    if (table == "transactions") {
                        val amount = row.getDouble("amountPesewas")
                        require(amount.isFinite() && amount > 0 && amount <= 9007199254740991.0 && amount == amount.toLong().toDouble()) { "Invalid transaction amount" }
                        values.put("reference", row.getString("reference"))
                        values.put("amount_pesewas", amount.toLong())
                        values.put("status", row.getString("status"))
                    }
                    if (table == "closings") values.put("closing_date", row.getString("closingDate"))
                    db.insertOrThrow(table, null, values)
                }
            }
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }
}

@CapacitorPlugin(name = "AgentDatabase")
class AgentDatabasePlugin : Plugin() {
    private val database by lazy { AgentDatabaseHelper(context) }
    @PluginMethod fun load(call: PluginCall) {
        try { AgentAuthSession.requireUnlocked(); call.resolve(JSObject().put("state", database.loadState() ?: JSONObject.NULL)) }
        catch (e: Exception) { call.reject("Could not open SQLite data; existing records were not reset", e) }
    }
    @PluginMethod fun save(call: PluginCall) {
        try {
            AgentAuthSession.requireUnlocked()
            val state = call.getObject("state") ?: throw IllegalArgumentException("State is required")
            database.saveState(state)
            call.resolve()
        } catch (e: Exception) { call.reject("SQLite save failed; check device storage and retry saving, not USSD", e) }
    }
}

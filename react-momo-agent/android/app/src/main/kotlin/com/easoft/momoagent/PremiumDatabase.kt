package com.easoft.momoagent

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.os.SystemClock
import android.provider.Settings
import org.json.JSONObject
import org.json.JSONArray

/** Separate from financial backups/reset: a restored cashbook cannot renew Premium. */
class PremiumDatabase(private val appContext: Context) : SQLiteOpenHelper(appContext, "agent_premium.sqlite", null, 2) {
    override fun onConfigure(db: SQLiteDatabase) {
        // This PRAGMA returns its new value, so Android requires a query cursor.
        db.rawQuery("PRAGMA secure_delete=ON", null).use { cursor ->
            check(cursor.moveToFirst() && cursor.getInt(0) == 1) { "Could not configure Premium storage" }
        }
    }
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE premium_access (phone TEXT PRIMARY KEY, payload TEXT NOT NULL, trusted_now INTEGER NOT NULL, wall_checked INTEGER NOT NULL, elapsed_checked INTEGER NOT NULL, boot INTEGER NOT NULL)")
    }
    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) {
            val records = mutableListOf<Pair<String, JSONObject>>()
            val invalid = mutableListOf<String>()
            val protectedBefore = PremiumCrypto.hasKey()
            db.rawQuery("SELECT phone,payload,trusted_now,wall_checked,elapsed_checked,boot FROM premium_access", null).use { row ->
                while (row.moveToNext()) {
                    val phone = row.getString(0)
                    if (protectedBefore) {
                        // Changing SQLite's version cannot re-enable trusted plaintext input.
                        try { records.add(phone to PremiumCrypto.open(phone, row.getString(1))) }
                        catch (e: Exception) { invalid.add(phone) }
                    } else {
                        try {
                            val access = JSONObject(row.getString(1))
                            require(access.getString("phone") == phone && access.getLong("expiresAt") > 0)
                            records.add(phone to JSONObject().put("access", access).put("trusted", row.getLong(2))
                                .put("wall", row.getLong(3)).put("elapsed", row.getLong(4)).put("boot", row.getInt(5)))
                        } catch (e: Exception) { invalid.add(phone) }
                    }
                }
            }
            // Discard only unverifiable cached entitlements, never issue a replacement trial.
            for (phone in invalid) db.delete("premium_access", "phone=?", arrayOf(phone))
            for ((phone, record) in records) write(db, phone, record)
        }
    }
    private fun write(db: SQLiteDatabase, phone: String, record: JSONObject) {
        val values = ContentValues().apply {
            put("phone", phone); put("payload", PremiumCrypto.seal(phone, record))
            // Legacy columns remain for migration compatibility, but no longer control expiry.
            put("trusted_now", 0); put("wall_checked", 0); put("elapsed_checked", 0); put("boot", 0)
        }
        check(db.insertWithOnConflict("premium_access", null, values, SQLiteDatabase.CONFLICT_REPLACE) != -1L) { "Could not save Premium access" }
    }
    private fun boot() = Settings.Global.getInt(appContext.contentResolver, Settings.Global.BOOT_COUNT, -1)
    @Synchronized fun hasPayment(phone: String, reference: String): Boolean =
        readableDatabase.rawQuery("SELECT payload FROM premium_access WHERE phone=?", arrayOf(phone)).use { row ->
            if (!row.moveToFirst()) false else {
                val payments = PremiumCrypto.open(phone, row.getString(0)).optJSONArray("payments") ?: JSONArray()
                (0 until payments.length()).any { payments.getString(it) == reference }
            }
        }
    @Synchronized fun applyPayment(phone: String, access: JSONObject): JSONObject {
        require(access.getString("phone") == phone) { "Premium account does not match this agent" }
        require(access.getString("currency") == "GHS" && access.getInt("periodDays") == 30) { "Invalid Premium access" }
        val trusted = access.getLong("serverNow")
        require(trusted > 0 && access.getLong("expiresAt") > 0 && access.getInt("pricePesewas") > 0) { "Invalid Premium dates" }
        val reference = access.optString("paymentReference")
        require(access.getString("plan") == "PREMIUM" && Regex("EA-[a-f0-9]{36}").matches(reference)) { "A new verified payment is required" }
        val current = load(phone)
        val db = writableDatabase
        db.beginTransaction()
        try {
            val previousRecord = db.rawQuery("SELECT payload FROM premium_access WHERE phone=?", arrayOf(phone)).use { row ->
                if (row.moveToFirst()) PremiumCrypto.open(phone, row.getString(0)) else JSONObject()
            }
            val payments = previousRecord.optJSONArray("payments") ?: JSONArray()
            if ((0 until payments.length()).any { payments.getString(it) == reference }) {
                db.setTransactionSuccessful()
                return current ?: error("Could not read the paid balance")
            }
            val now = maxOf(trusted, current?.getLong("serverNow") ?: 0)
            val end = PremiumPaymentPolicy.renewedExpiry(current?.getLong("expiresAt") ?: 0, access.getLong("expiresAt"))
            val renewed = JSONObject(access.toString()).put("serverNow", now).put("expiresAt", end)
                .put("active", end > now).put("reminder", end - now in 1..(5L * 86_400_000))
            payments.put(reference)
            write(db, phone, JSONObject().put("access", renewed).put("payments", payments).put("trusted", now)
                .put("bonuses", previousRecord.optJSONArray("bonuses") ?: JSONArray())
                .put("wall", System.currentTimeMillis()).put("elapsed", SystemClock.elapsedRealtime()).put("boot", boot()))
            db.setTransactionSuccessful()
            return renewed
        } finally { db.endTransaction() }
    }
    @Synchronized fun applyOfflinePayment(phone: String, pricePesewas: Int, reference: String, now: Long): JSONObject {
        require(phone.matches(Regex("0[0-9]{9}")) && pricePesewas > 0 && now > 0) { "Invalid offline Premium payment" }
        require(Regex("EA-[a-f0-9]{36}").matches(reference)) { "Invalid Premium payment reference" }
        val current = load(phone)
        val trustedNow = maxOf(now, current?.getLong("serverNow") ?: 0L)
        val expiry = PremiumPaymentPolicy.renewedExpiry(current?.getLong("expiresAt") ?: 0L,
            Math.addExact(trustedNow, PremiumPaymentPolicy.MONTH))
        val access = JSONObject()
            .put("phone", phone)
            .put("serverNow", trustedNow)
            .put("expiresAt", expiry)
            .put("trialEndsAt", trustedNow)
            .put("active", expiry > trustedNow)
            .put("plan", "PREMIUM")
            .put("reminder", false)
            .put("pricePesewas", pricePesewas)
            .put("currency", "GHS")
            .put("periodDays", 30)
            .put("paymentReference", reference)
        return applyPayment(phone, access)
    }
    @Synchronized fun applyReferralRewards(phone: String, deviceHash: String, result: JSONObject): JSONObject? {
        val serverNow = result.getLong("serverNow")
        require(serverNow > 0 && result.getInt("pricePesewas") > 0) { "Invalid referral response" }
        val current = load(phone)
        val grants = result.getJSONArray("bonuses")
        if (grants.length() == 0) return current
        val db = writableDatabase
        db.beginTransaction()
        try {
            val record = db.rawQuery("SELECT payload FROM premium_access WHERE phone=?", arrayOf(phone)).use { row ->
                if (row.moveToFirst()) PremiumCrypto.open(phone, row.getString(0)) else JSONObject()
            }
            val bonuses = record.optJSONArray("bonuses") ?: JSONArray()
            val applied = (0 until bonuses.length()).map { bonuses.getString(it) }.toMutableSet()
            val now = maxOf(serverNow, current?.optLong("serverNow") ?: 0L)
            var expiry = current?.getLong("expiresAt") ?: 0L
            var changed = false
            for (index in 0 until grants.length()) {
                val grant = grants.getJSONObject(index)
                val id = grant.getString("id")
                require(Regex("REF-[a-f0-9]{32}").matches(id) && grant.getString("phone") == phone && grant.getString("deviceHash") == deviceHash && grant.getInt("days") == 3) { "Invalid referral reward" }
                if (applied.add(id)) {
                    expiry = PremiumPaymentPolicy.referralExpiry(expiry, now)
                    bonuses.put(id); changed = true
                }
            }
            if (!changed) { db.setTransactionSuccessful(); return current }
            val access = current?.let { JSONObject(it.toString()) } ?: JSONObject().put("phone", phone)
                .put("trialEndsAt", now).put("plan", "PREMIUM").put("currency", "GHS").put("periodDays", 30)
                .put("pricePesewas", result.getInt("pricePesewas"))
            access.put("serverNow", now).put("expiresAt", expiry).put("plan", "PREMIUM")
                .put("active", expiry > now).put("reminder", expiry - now in 1..(5L * 86_400_000))
            record.put("access", access).put("bonuses", bonuses).put("trusted", now)
                .put("wall", System.currentTimeMillis()).put("elapsed", SystemClock.elapsedRealtime()).put("boot", boot())
            write(db, phone, record)
            db.setTransactionSuccessful(); return access
        } finally { db.endTransaction() }
    }
    @Synchronized fun load(phone: String): JSONObject? {
        val db = writableDatabase
        db.beginTransaction()
        try {
            val result = db.rawQuery("SELECT payload FROM premium_access WHERE phone=?", arrayOf(phone)).use { row ->
                if (!row.moveToFirst()) null else {
                    val wall = System.currentTimeMillis(); val elapsed = SystemClock.elapsedRealtime(); val currentBoot = boot()
                    val record = PremiumCrypto.open(phone, row.getString(0))
                    val trusted = PremiumClock.advance(record.getLong("trusted"), record.getLong("wall"), record.getLong("elapsed"), record.getInt("boot"), wall, elapsed, currentBoot)
                    record.put("trusted", trusted).put("wall", wall).put("elapsed", elapsed).put("boot", currentBoot)
                    write(db, phone, record)
                    record.getJSONObject("access").apply {
                        put("serverNow", trusted)
                        val remaining = getLong("expiresAt") - trusted
                        put("active", remaining > 0); put("reminder", remaining in 1..(5L * 86_400_000))
                    }
                }
            }
            db.setTransactionSuccessful(); return result
        } finally { db.endTransaction() }
    }
}

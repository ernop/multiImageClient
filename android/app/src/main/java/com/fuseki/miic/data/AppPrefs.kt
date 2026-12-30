package com.fuseki.miic.data

import android.content.Context
import com.fuseki.miic.model.SavedEnvironment
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

class AppPrefs(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("miic_app_prefs", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }

    var darkMode: Boolean
        get() = prefs.getBoolean(KEY_DARK_MODE, false)
        set(value) = prefs.edit().putBoolean(KEY_DARK_MODE, value).apply()

    var activeEnvId: String
        get() = prefs.getString(KEY_ACTIVE_ENV_ID, "") ?: ""
        set(value) = prefs.edit().putString(KEY_ACTIVE_ENV_ID, value).apply()

    var lastLoginUrl: String
        get() = prefs.getString(KEY_LAST_LOGIN_URL, DEFAULT_ENTRY_URL) ?: DEFAULT_ENTRY_URL
        set(value) = prefs.edit().putString(KEY_LAST_LOGIN_URL, value).apply()

    fun loadEnvironments(): List<SavedEnvironment> {
        val raw = prefs.getString(KEY_ENVIRONMENTS, null) ?: return emptyList()
        return runCatching { json.decodeFromString<List<SavedEnvironment>>(raw) }.getOrDefault(emptyList())
    }

    fun saveEnvironments(envs: List<SavedEnvironment>) {
        prefs.edit().putString(KEY_ENVIRONMENTS, json.encodeToString(envs)).apply()
    }

    fun loadDraftPrompt(envId: String): String =
        prefs.getString("draft_prompt_$envId", "") ?: ""

    fun saveDraftPrompt(envId: String, text: String) {
        prefs.edit().putString("draft_prompt_$envId", text).apply()
    }

    fun loadSelectedGenerators(envId: String): Set<String>? {
        val raw = prefs.getString("selected_gens_$envId", null) ?: return null
        return runCatching { json.decodeFromString<List<String>>(raw).toSet() }.getOrNull()
    }

    fun saveSelectedGenerators(envId: String, keys: Set<String>) {
        prefs.edit().putString("selected_gens_$envId", json.encodeToString(keys.toList())).apply()
    }

    fun loadShape(envId: String): String =
        prefs.getString("shape_$envId", "auto") ?: "auto"

    fun saveShape(envId: String, shape: String) {
        prefs.edit().putString("shape_$envId", shape).apply()
    }

    fun loadDetail(envId: String): String =
        prefs.getString("detail_$envId", "high") ?: "high"

    fun saveDetail(envId: String, detail: String) {
        prefs.edit().putString("detail_$envId", detail).apply()
    }

    fun loadCreatorName(envId: String): String =
        prefs.getString("creator_$envId", "") ?: ""

    fun saveCreatorName(envId: String, name: String) {
        prefs.edit().putString("creator_$envId", name).apply()
    }

    companion object {
        // Public Vibecoders path only; AVE's private path is discovered dynamically from /environment.js after sign-in.
        const val DEFAULT_ENTRY_URL = "https://multiimageclient.alpha.fuseki.net/vibecoders-ai-generation/"
        const val LOCAL_PC_URL = "http://multi-image-client.localhost/"
        private const val KEY_DARK_MODE = "dark_mode"
        private const val KEY_ACTIVE_ENV_ID = "active_env_id"
        private const val KEY_LAST_LOGIN_URL = "last_login_url"
        private const val KEY_ENVIRONMENTS = "environments_v1"
    }
}

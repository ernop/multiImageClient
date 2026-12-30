package com.fuseki.miic.data

import android.content.Context
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import java.security.MessageDigest

@Serializable
private data class StoredCookie(
    val name: String,
    val value: String,
    val expiresAt: Long,
    val domain: String,
    val path: String,
    val secure: Boolean,
    val httpOnly: Boolean,
    val hostOnly: Boolean,
)

/**
 * Thread-safe persistent CookieJar stored in private app SharedPreferences.
 * Persists mic_auth across launches so AVE and Vibecoders share one session.
 */
class PersistentCookieJar(context: Context) : CookieJar {
    private val prefs = context.applicationContext.getSharedPreferences("miic_cookies", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true }
    private val lock = Any()
    private val cache = LinkedHashMap<String, StoredCookie>()

    init {
        loadFromDisk()
    }

    override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
        if (cookies.isEmpty()) return
        synchronized(lock) {
            val now = System.currentTimeMillis()
            for (c in cookies) {
                val key = cookieKey(c.domain, c.path, c.name)
                if (c.expiresAt <= now) {
                    cache.remove(key)
                } else {
                    cache[key] = StoredCookie(
                        name = c.name,
                        value = c.value,
                        expiresAt = c.expiresAt,
                        domain = c.domain,
                        path = c.path,
                        secure = c.secure,
                        httpOnly = c.httpOnly,
                        hostOnly = c.hostOnly,
                    )
                }
            }
            persistLocked()
        }
    }

    override fun loadForRequest(url: HttpUrl): List<Cookie> {
        synchronized(lock) {
            val now = System.currentTimeMillis()
            var removed = false
            val valid = mutableListOf<Cookie>()
            val it = cache.entries.iterator()
            while (it.hasNext()) {
                val entry = it.next()
                val sc = entry.value
                if (sc.expiresAt <= now) {
                    it.remove()
                    removed = true
                    continue
                }
                val cookie = toOkHttpCookie(sc) ?: continue
                if (cookie.matches(url)) {
                    valid.add(cookie)
                }
            }
            if (removed) persistLocked()
            return valid
        }
    }

    fun clearAll() {
        synchronized(lock) {
            cache.clear()
            prefs.edit().remove(KEY_COOKIES).apply()
        }
    }

    fun hasSessionCookieFor(url: HttpUrl): Boolean {
        return loadForRequest(url).any { it.name == "mic_auth" && it.value.isNotEmpty() }
    }

    fun computeMicIdentityFor(url: HttpUrl): String {
        val raw = loadForRequest(url).firstOrNull { it.name == "mic_auth" }?.value ?: return ""
        val digest = MessageDigest.getInstance("SHA-256").digest(raw.toByteArray(Charsets.UTF_8))
        val hex = StringBuilder(digest.size * 2)
        for (b in digest) {
            hex.append(String.format("%02x", b))
        }
        return hex.substring(0, 32)
    }

    private fun loadFromDisk() {
        synchronized(lock) {
            val raw = prefs.getString(KEY_COOKIES, null) ?: return
            val list = runCatching { json.decodeFromString<List<StoredCookie>>(raw) }.getOrDefault(emptyList())
            val now = System.currentTimeMillis()
            for (sc in list) {
                if (sc.expiresAt > now) {
                    cache[cookieKey(sc.domain, sc.path, sc.name)] = sc
                }
            }
        }
    }

    private fun persistLocked() {
        val encoded = json.encodeToString(cache.values.toList())
        prefs.edit().putString(KEY_COOKIES, encoded).apply()
    }

    private fun toOkHttpCookie(sc: StoredCookie): Cookie? = runCatching {
        val builder = Cookie.Builder()
            .name(sc.name)
            .value(sc.value)
            .expiresAt(sc.expiresAt)
            .path(sc.path)
        if (sc.hostOnly) builder.hostOnlyDomain(sc.domain) else builder.domain(sc.domain)
        if (sc.secure) builder.secure()
        if (sc.httpOnly) builder.httpOnly()
        builder.build()
    }.getOrNull()

    private fun cookieKey(domain: String, path: String, name: String): String =
        "$domain|$path|$name"

    companion object {
        private const val KEY_COOKIES = "cookies_v1"
    }
}

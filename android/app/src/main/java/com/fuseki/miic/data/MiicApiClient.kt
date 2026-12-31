package com.fuseki.miic.data

import com.fuseki.miic.model.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import okhttp3.FormBody
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException

class ApiException(
    val statusCode: Int,
    val code: String,
    override val message: String,
    val incompatibleGenerators: List<String> = emptyList(),
) : IOException(message)

class AuthRequiredException(message: String = "Sign in required.") : IOException(message)

class ClientInstanceStaleException : IOException("Server instance restarted; refreshing config.")

data class UploadImagePart(
    val filename: String,
    val mimeType: String,
    val bytes: ByteArray,
)

data class ParsedLoginLink(
    val baseUrl: String,
    val token: String,
)

class MiicApiClient(
    val httpClient: OkHttpClient,
    private val onClearCookies: () -> Unit = {},
) {
    val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
        explicitNulls = false
        coerceInputValues = true
    }

    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()

    /**
     * Resolves an API or asset path against an environment base URL, preserving
     * reverse-proxy subpath prefixes (never stripping to origin root).
     * Absolute http(s) URLs (such as B2 originals) pass through unchanged.
     */
    fun resolveUrl(baseUrl: String, path: String): String {
        val clean = path.trim()
        if (clean.isEmpty()) return ""
        if (clean.startsWith("http://", ignoreCase = true) || clean.startsWith("https://", ignoreCase = true)) {
            return clean
        }
        val normalizedBase = normalizeBaseUrl(baseUrl)
        return normalizedBase + clean.trimStart('/')
    }

    /**
     * Resolves a card thumbnail URL matching app.js imageCardThumbUrl:
     * - Recorded thumb wins.
     * - Same-origin original appends ?thumb=1 (or &thumb=1).
     * - Foreign B2 original without recorded thumb falls back to originalUrl (Coil downsamples on decode).
     */
    fun resolveCardThumbUrl(baseUrl: String, originalUrl: String, recordedThumb: String? = null): String {
        if (!recordedThumb.isNullOrBlank()) {
            return resolveUrl(baseUrl, recordedThumb)
        }
        val resolved = resolveUrl(baseUrl, originalUrl)
        if (resolved.isEmpty()) return ""
        val baseHttp = normalizeBaseUrl(baseUrl).toHttpUrlOrNull()
        val imgHttp = resolved.toHttpUrlOrNull()
        if (baseHttp != null && imgHttp != null &&
            baseHttp.scheme == imgHttp.scheme &&
            baseHttp.host.equals(imgHttp.host, ignoreCase = true) &&
            baseHttp.port == imgHttp.port
        ) {
            return if (resolved.contains('?')) "$resolved&thumb=1" else "$resolved?thumb=1"
        }
        return resolved
    }

    fun normalizeBaseUrl(raw: String): String {
        var trimmed = raw.trim()
        if (trimmed.isEmpty()) return ""
        if (!trimmed.startsWith("http://", ignoreCase = true) && !trimmed.startsWith("https://", ignoreCase = true)) {
            trimmed = "https://$trimmed"
        }
        val parsed = trimmed.toHttpUrlOrNull() ?: return if (trimmed.endsWith("/")) trimmed else "$trimmed/"
        val path = parsed.encodedPath
        val dirPath = when {
            path.isEmpty() || path == "/" -> "/"
            path.endsWith("/") -> path
            path.substringAfterLast('/').contains('.') -> path.substringBeforeLast('/') + "/"
            else -> "$path/"
        }
        val portSuffix = if ((parsed.scheme == "https" && parsed.port == 443) || (parsed.scheme == "http" && parsed.port == 80)) {
            ""
        } else {
            ":${parsed.port}"
        }
        return "${parsed.scheme}://${parsed.host}$portSuffix$dirPath"
    }

    fun originOf(baseUrl: String): String {
        val parsed = normalizeBaseUrl(baseUrl).toHttpUrlOrNull() ?: return ""
        val portSuffix = if ((parsed.scheme == "https" && parsed.port == 443) || (parsed.scheme == "http" && parsed.port == 80)) {
            ""
        } else {
            ":${parsed.port}"
        }
        return "${parsed.scheme}://${parsed.host}$portSuffix"
    }

    fun parseLoginLink(input: String): ParsedLoginLink? {
        val trimmed = input.trim()
        val hashIdx = trimmed.indexOf('#')
        if (hashIdx < 0) return null
        val urlPart = trimmed.substring(0, hashIdx).trim()
        val token = trimmed.substring(hashIdx + 1).trim()
        if (!LoginTokenRegex.matches(token)) return null
        val baseUrl = normalizeBaseUrl(urlPart)
        if (baseUrl.isEmpty()) return null
        return ParsedLoginLink(baseUrl = baseUrl, token = token)
    }

    suspend fun loginWithPassword(baseUrl: String, username: String, password: String) = withContext(Dispatchers.IO) {
        val url = resolveUrl(baseUrl, "api/auth/login")
        val body = FormBody.Builder()
            .add("username", username.trim())
            .add("password", password)
            .build()
        val req = Request.Builder().url(url).post(body).build()
        executeChecked(req)
    }

    suspend fun loginWithLink(baseUrl: String, token: String) = withContext(Dispatchers.IO) {
        val url = resolveUrl(baseUrl, "api/auth/link")
        val body = FormBody.Builder()
            .add("token", token.trim())
            .build()
        val req = Request.Builder().url(url).post(body).build()
        executeChecked(req)
    }

    suspend fun logout(baseUrl: String) = withContext(Dispatchers.IO) {
        runCatching {
            val req = Request.Builder()
                .url(resolveUrl(baseUrl, "api/auth/logout"))
                .post(FormBody.Builder().build())
                .build()
            httpClient.newCall(req).execute().use { }
        }
        onClearCookies()
    }

    suspend fun fetchEnvironment(baseUrl: String): MicEnvironmentConfig? = withContext(Dispatchers.IO) {
        val req = Request.Builder()
            .url(resolveUrl(baseUrl, "environment.js"))
            .get()
            .build()
        val raw = executeChecked(req)
        parseEnvironmentJs(raw)
    }

    fun parseEnvironmentJs(script: String): MicEnvironmentConfig? {
        val marker = "window.MicEnvironment="
        val startIdx = script.indexOf(marker)
        if (startIdx < 0) return null
        val jsonStart = script.indexOf('{', startIdx + marker.length)
        if (jsonStart < 0) return null
        var depth = 0
        var inString = false
        var escape = false
        var jsonEnd = -1
        for (i in jsonStart until script.length) {
            val c = script[i]
            if (escape) {
                escape = false
                continue
            }
            if (c == '\\' && inString) {
                escape = true
                continue
            }
            if (c == '"') {
                inString = !inString
                continue
            }
            if (!inString) {
                if (c == '{') depth += 1
                else if (c == '}') {
                    depth -= 1
                    if (depth == 0) {
                        jsonEnd = i
                        break
                    }
                }
            }
        }
        if (jsonEnd < 0) return null
        val jsonText = script.substring(jsonStart, jsonEnd + 1)
        return json.decodeFromString<MicEnvironmentConfig>(jsonText)
    }

    suspend fun fetchConfig(baseUrl: String, identity: String): ConfigResponse = withContext(Dispatchers.IO) {
        val req = apiRequest(baseUrl, "api/config", identity).get().build()
        decodeJson(executeChecked(req))
    }

    suspend fun pollEvents(
        baseUrl: String,
        identity: String,
        cursor: Int,
        visibilityVersion: String,
        clientInstanceId: String,
    ): EventsPollResponse = withContext(Dispatchers.IO) {
        val baseHttp = resolveUrl(baseUrl, "api/events/poll").toHttpUrlOrNull()
            ?: throw IOException("Invalid environment URL.")
        val url = baseHttp.newBuilder()
            .addQueryParameter("cursor", cursor.toString())
            .addQueryParameter("visibilityVersion", visibilityVersion)
            .addQueryParameter("clientInstance", clientInstanceId)
            .build()
        val req = Request.Builder()
            .url(url)
            .apply { if (identity.isNotEmpty()) header("X-Mic-Identity", identity) }
            .get()
            .build()
        httpClient.newCall(req).execute().use { resp ->
            if (resp.code == 401 && resp.header("X-Mic-Client-Instance-Stale") == "1") {
                throw ClientInstanceStaleException()
            }
            val text = resp.body?.string().orEmpty()
            handleResponse(resp.code, text)
            decodeJson(text)
        }
    }

    suspend fun fetchArchiveDays(baseUrl: String, identity: String): ArchiveDaysResponse = withContext(Dispatchers.IO) {
        val req = apiRequest(baseUrl, "api/archive/days", identity).get().build()
        decodeJson(executeChecked(req))
    }

    suspend fun fetchArchiveDayJobs(baseUrl: String, identity: String, day: String): ArchiveDayJobsResponse =
        withContext(Dispatchers.IO) {
            val req = apiRequest(baseUrl, "api/archive/days/$day", identity).get().build()
            decodeJson(executeChecked(req))
        }

    suspend fun fetchFavorites(baseUrl: String, identity: String, version: String = ""): FavoritesResponse =
        withContext(Dispatchers.IO) {
            val suffix = if (version.isNotEmpty()) "api/favorites?version=$version" else "api/favorites"
            val req = apiRequest(baseUrl, suffix, identity).get().build()
            decodeJson(executeChecked(req))
        }

    suspend fun setFavorite(
        baseUrl: String,
        identity: String,
        user: String,
        kind: String,
        jobId: String,
        favorite: Boolean,
        generator: String = "",
        imageIndex: Int = -1,
    ) = withContext(Dispatchers.IO) {
        val form = FormBody.Builder()
            .add("user", user)
            .add("kind", kind)
            .add("jobId", jobId)
            .add("favorite", favorite.toString())
        if (kind == "image") {
            form.add("generator", generator)
            form.add("imageIndex", imageIndex.toString())
        }
        val req = apiRequest(baseUrl, "api/favorites", identity).post(form.build()).build()
        executeChecked(req)
    }

    suspend fun hideItem(
        baseUrl: String,
        identity: String,
        kind: String,
        jobId: String,
        generator: String = "",
        imageIndex: Int = -1,
    ) = withContext(Dispatchers.IO) {
        val form = FormBody.Builder()
            .add("kind", kind)
            .add("jobId", jobId)
        if (kind == "image") {
            form.add("generator", generator)
            form.add("imageIndex", imageIndex.toString())
        }
        val req = apiRequest(baseUrl, "api/visibility", identity).post(form.build()).build()
        executeChecked(req)
    }

    suspend fun fetchInputImages(baseUrl: String, identity: String): InputImagesResponse = withContext(Dispatchers.IO) {
        val req = apiRequest(baseUrl, "api/input-images", identity).get().build()
        decodeJson(executeChecked(req))
    }

    suspend fun fetchSubjects(baseUrl: String, identity: String): SubjectsResponse = withContext(Dispatchers.IO) {
        val req = apiRequest(baseUrl, "api/prompt/subjects", identity).get().build()
        decodeJson(executeChecked(req))
    }

    suspend fun downloadBytes(url: String, identity: String = ""): Pair<ByteArray, String> = withContext(Dispatchers.IO) {
        val req = Request.Builder()
            .url(url)
            .apply { if (identity.isNotEmpty()) header("X-Mic-Identity", identity) }
            .get()
            .build()
        httpClient.newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) {
                throw ApiException(resp.code, "download_failed", "Download failed (HTTP ${resp.code}).")
            }
            val bytes = resp.body?.bytes() ?: ByteArray(0)
            val ct = resp.header("Content-Type") ?: "image/png"
            bytes to ct
        }
    }

    suspend fun submitJob(
        baseUrl: String,
        identity: String,
        prompt: String,
        user: String,
        generators: List<String>,
        shape: String,
        detail: String,
        n: Int = 1,
        images: List<UploadImagePart> = emptyList(),
        rewriteExchangeId: String = "",
        splitExchangeId: String = "",
        splitEditedPrompts: List<String>? = null,
    ): SubmitJobResponse = withContext(Dispatchers.IO) {
        val body = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("prompt", prompt)
            .addFormDataPart("user", user)
            .addFormDataPart("generators", generators.joinToString(","))
            .addFormDataPart("shape", shape)
            .addFormDataPart("detail", detail)
            .addFormDataPart("n", n.toString())
        if (rewriteExchangeId.isNotEmpty()) {
            body.addFormDataPart("rewriteExchangeId", rewriteExchangeId)
        }
        if (splitExchangeId.isNotEmpty()) {
            body.addFormDataPart("splitExchangeId", splitExchangeId)
            if (splitEditedPrompts != null) {
                body.addFormDataPart("splitEditedPrompts", json.encodeToString(splitEditedPrompts))
            }
        }
        for (img in images) {
            body.addFormDataPart(
                "images",
                img.filename,
                img.bytes.toRequestBody(img.mimeType.toMediaType()),
            )
        }
        val req = apiRequest(baseUrl, "api/jobs", identity).post(body.build()).build()
        decodeJson(executeChecked(req))
    }

    // ---------- Stage-1 Prompt Tools ----------

    suspend fun startPromptAdvice(
        baseUrl: String,
        identity: String,
        prompt: String,
        instruction: String,
        model: String,
        user: String,
    ): PromptExchangeStartResponse = withContext(Dispatchers.IO) {
        val form = FormBody.Builder()
            .add("prompt", prompt)
            .add("instruction", instruction)
            .add("model", model)
            .add("user", user)
            .build()
        val req = apiRequest(baseUrl, "api/prompt/advice", identity).post(form).build()
        decodeJson(executeChecked(req))
    }

    suspend fun pollPromptExchange(
        baseUrl: String,
        identity: String,
        exchangeId: String,
    ): PromptExchangeStatusResponse = withContext(Dispatchers.IO) {
        val req = apiRequest(baseUrl, "api/prompt/exchange/$exchangeId", identity).get().build()
        decodeJson(executeChecked(req))
    }

    suspend fun startPromptSplit(
        baseUrl: String,
        identity: String,
        prompt: String,
        instruction: String,
        styleNote: String,
        model: String,
        shape: String,
        generators: List<String>,
        imageAttached: Boolean,
        user: String,
    ): PromptExchangeStartResponse = withContext(Dispatchers.IO) {
        val form = FormBody.Builder()
            .add("prompt", prompt)
            .add("instruction", instruction)
            .add("styleNote", styleNote)
            .add("model", model)
            .add("shape", shape)
            .add("generators", generators.joinToString(","))
            .add("generatorExtraTexts", "{}")
            .add("imageAttached", imageAttached.toString())
            .add("user", user)
            .build()
        val req = apiRequest(baseUrl, "api/prompt/split", identity).post(form).build()
        decodeJson(executeChecked(req))
    }

    suspend fun pollPromptSplit(
        baseUrl: String,
        identity: String,
        exchangeId: String,
    ): PromptSplitStatusResponse = withContext(Dispatchers.IO) {
        val req = apiRequest(baseUrl, "api/prompt/split/$exchangeId", identity).get().build()
        decodeJson(executeChecked(req))
    }

    suspend fun startVisualRewrite(
        baseUrl: String,
        identity: String,
        prompt: String,
        instruction: String,
        model: String,
        user: String,
        maxRounds: Int,
        draftGenerator: String,
        shape: String,
        images: List<UploadImagePart> = emptyList(),
    ): PromptExchangeStartResponse = withContext(Dispatchers.IO) {
        val body = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("prompt", prompt)
            .addFormDataPart("instruction", instruction)
            .addFormDataPart("model", model)
            .addFormDataPart("user", user)
            .addFormDataPart("maxRounds", maxRounds.toString())
            .addFormDataPart("draftGenerator", draftGenerator)
            .addFormDataPart("shape", shape)
        for (img in images) {
            body.addFormDataPart("images", img.filename, img.bytes.toRequestBody(img.mimeType.toMediaType()))
        }
        val req = apiRequest(baseUrl, "api/prompt/rewrite-visual", identity).post(body.build()).build()
        decodeJson(executeChecked(req))
    }

    suspend fun pollVisualRewrite(
        baseUrl: String,
        identity: String,
        exchangeId: String,
    ): VisualRewriteStatusResponse = withContext(Dispatchers.IO) {
        val req = apiRequest(baseUrl, "api/prompt/rewrite-visual/$exchangeId", identity).get().build()
        decodeJson(executeChecked(req))
    }

    suspend fun cancelPromptExchange(baseUrl: String, identity: String, exchangeId: String) =
        withContext(Dispatchers.IO) {
            val req = apiRequest(baseUrl, "api/prompt/exchange/$exchangeId/cancel", identity)
                .post(FormBody.Builder().build())
                .build()
            executeChecked(req)
        }

    // ---------- Vibecoders Discord Share ----------

    suspend fun fetchVibecodersStatus(baseUrl: String, identity: String): VibecodersStatusResponse =
        withContext(Dispatchers.IO) {
            val req = apiRequest(baseUrl, "api/discord/vibecoders", identity).get().build()
            decodeJson(executeChecked(req))
        }

    suspend fun prepareVibecodersShare(
        baseUrl: String,
        identity: String,
        jobId: String,
        generator: String,
        imageIndex: Int,
    ): VibecodersPrepareResponse = withContext(Dispatchers.IO) {
        val form = FormBody.Builder()
            .add("jobId", jobId)
            .add("generator", generator)
            .add("imageIndex", imageIndex.toString())
            .build()
        val req = apiRequest(baseUrl, "api/discord/vibecoders/prepare", identity)
            .header("X-MIC-Share", "1")
            .post(form)
            .build()
        decodeJson(executeChecked(req))
    }

    suspend fun confirmVibecodersShare(
        baseUrl: String,
        identity: String,
        token: String,
    ) = withContext(Dispatchers.IO) {
        val form = FormBody.Builder()
            .add("token", token)
            .add("confirmed", "true")
            .build()
        val req = apiRequest(baseUrl, "api/discord/vibecoders", identity)
            .header("X-MIC-Share", "1")
            .post(form)
            .build()
        executeChecked(req)
    }

    // ---------- AI Art Studio ----------

    suspend fun fetchStudioCreations(
        baseUrl: String,
        identity: String,
        filter: String = "unread",
        limit: Int = 25,
        before: String? = null,
    ): StudioCreationsResponse = withContext(Dispatchers.IO) {
        val baseHttp = resolveUrl(baseUrl, "api/admin/studio/creations").toHttpUrlOrNull()
            ?: throw IOException("Invalid environment URL.")
        val url = baseHttp.newBuilder()
            .addQueryParameter("filter", filter)
            .addQueryParameter("limit", limit.toString())
            .apply { if (!before.isNullOrBlank()) addQueryParameter("before", before) }
            .build()
        val req = Request.Builder()
            .url(url)
            .apply { if (identity.isNotEmpty()) header("X-Mic-Identity", identity) }
            .get()
            .build()
        decodeJson(executeChecked(req))
    }

    suspend fun fetchStudioCreation(baseUrl: String, identity: String, id: String): StudioCreationDetailResponse =
        withContext(Dispatchers.IO) {
            val req = apiRequest(baseUrl, "api/admin/studio/creations/$id", identity).get().build()
            decodeJson(executeChecked(req))
        }

    suspend fun markStudioSeen(baseUrl: String, identity: String, id: String): StudioSeenResponse =
        withContext(Dispatchers.IO) {
            val req = studioWriteRequest(baseUrl, "api/admin/studio/creations/$id/seen", identity)
                .post("{}".toRequestBody(jsonMediaType))
                .build()
            decodeJson(executeChecked(req))
        }

    suspend fun setStudioRating(baseUrl: String, identity: String, id: String, rating: String): StudioRatingResponse =
        withContext(Dispatchers.IO) {
            val body = json.encodeToString(mapOf("rating" to rating)).toRequestBody(jsonMediaType)
            val req = studioWriteRequest(baseUrl, "api/admin/studio/creations/$id/rating", identity)
                .post(body)
                .build()
            decodeJson(executeChecked(req))
        }

    suspend fun postStudioReply(baseUrl: String, identity: String, id: String, text: String): StudioReplyResponse =
        withContext(Dispatchers.IO) {
            val body = json.encodeToString(mapOf("body" to text)).toRequestBody(jsonMediaType)
            val req = studioWriteRequest(baseUrl, "api/admin/studio/creations/$id/reply", identity)
                .post(body)
                .build()
            decodeJson(executeChecked(req))
        }

    suspend fun postStudioIdea(baseUrl: String, identity: String, text: String): StudioIdeaCreateResponse =
        withContext(Dispatchers.IO) {
            val body = json.encodeToString(mapOf("body" to text)).toRequestBody(jsonMediaType)
            val req = studioWriteRequest(baseUrl, "api/admin/studio/ideas", identity)
                .post(body)
                .build()
            decodeJson(executeChecked(req))
        }

    suspend fun startStudioRegenerate(
        baseUrl: String,
        identity: String,
        id: String,
        payload: StudioRegenerateRequestDto,
    ): StudioRegenStatusResponse = withContext(Dispatchers.IO) {
        val body = json.encodeToString(payload).toRequestBody(jsonMediaType)
        val req = studioWriteRequest(baseUrl, "api/admin/studio/creations/$id/regenerate", identity)
            .post(body)
            .build()
        decodeJson(executeChecked(req))
    }

    suspend fun pollStudioRegenerate(
        baseUrl: String,
        identity: String,
        id: String,
        jobId: String,
    ): StudioRegenStatusResponse = withContext(Dispatchers.IO) {
        val req = apiRequest(baseUrl, "api/admin/studio/creations/$id/regenerate/$jobId", identity).get().build()
        decodeJson(executeChecked(req))
    }

    suspend fun startStudioFeedback(
        baseUrl: String,
        identity: String,
        id: String,
        payload: StudioFeedbackRequestDto,
    ): StudioFeedbackStatusResponse = withContext(Dispatchers.IO) {
        val body = json.encodeToString(payload).toRequestBody(jsonMediaType)
        val req = studioWriteRequest(baseUrl, "api/admin/studio/creations/$id/feedback", identity)
            .post(body)
            .build()
        decodeJson(executeChecked(req))
    }

    suspend fun pollStudioFeedback(
        baseUrl: String,
        identity: String,
        id: String,
        feedbackJobId: String,
    ): StudioFeedbackStatusResponse = withContext(Dispatchers.IO) {
        val req = apiRequest(baseUrl, "api/admin/studio/creations/$id/feedback/$feedbackJobId", identity).get().build()
        decodeJson(executeChecked(req))
    }

    // ---------- Internal helpers ----------

    private fun apiRequest(baseUrl: String, path: String, identity: String): Request.Builder {
        return Request.Builder()
            .url(resolveUrl(baseUrl, path))
            .apply { if (identity.isNotEmpty()) header("X-Mic-Identity", identity) }
    }

    private fun studioWriteRequest(baseUrl: String, path: String, identity: String): Request.Builder {
        return apiRequest(baseUrl, path, identity)
            .header("X-Mic-Manage", "1")
    }

    private fun executeChecked(request: Request): String {
        httpClient.newCall(request).execute().use { resp ->
            val text = resp.body?.string().orEmpty()
            handleResponse(resp.code, text)
            return text
        }
    }

    private fun handleResponse(code: Int, bodyText: String) {
        if (code in 200..299) return
        val parsed = runCatching {
            if (bodyText.trimStart().startsWith("{")) json.decodeFromString<ApiErrorPayload>(bodyText) else null
        }.getOrNull()
        val errMsg = parsed?.error?.takeIf { it.isNotBlank() }
            ?: "Server returned HTTP $code."
        if (code == 401) {
            throw AuthRequiredException(errMsg)
        }
        throw ApiException(
            statusCode = code,
            code = parsed?.code.orEmpty(),
            message = errMsg,
            incompatibleGenerators = parsed?.incompatibleGenerators.orEmpty(),
        )
    }

    private inline fun <reified T> decodeJson(text: String): T {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) {
            throw ApiException(502, "empty_response", "Server returned an empty response.")
        }
        return try {
            json.decodeFromString<T>(trimmed)
        } catch (ex: Exception) {
            if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
                val detail = ex.message?.take(260) ?: "unknown decode failure"
                throw ApiException(502, "json_decode_error", "JSON decode error: $detail")
            }
            val preview = trimmed.take(120).replace('\n', ' ')
            throw ApiException(502, "non_json_response", "Unexpected non-JSON server response: $preview")
        }
    }

    companion object {
        private val LoginTokenRegex = Regex("^(?:[a-f0-9]{32}|owner)\\.[A-Za-z0-9_-]{43}$")
    }
}

package com.fuseki.miic.state

import android.app.Application
import android.content.Intent
import android.net.Uri
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.fuseki.miic.MiicApplication
import com.fuseki.miic.data.*
import com.fuseki.miic.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

enum class MainTab {
    COMPOSE,
    FEED,
    STUDIO,
    MORE,
}

enum class Stage1Mode {
    DIRECT,
    REWRITE,
    SPLIT,
    DESCRIBE,
}

enum class FeedFilter {
    ALL,
    FAVORITES,
}

data class AttachedImage(
    val id: String,
    val part: UploadImagePart,
    val sourceLabel: String = "",
)

data class PromptUndoSnapshot(
    val label: String,
    val previousText: String,
)

data class ActiveStage1Rewrite(
    val exchangeId: String,
    val isVisual: Boolean,
    val status: String = "pending",
    val stage: String = "",
    val stageDetail: String = "",
    val modelLabel: String = "",
    val resultPrompt: String = "",
    val rounds: List<VisualRewriteRoundDto> = emptyList(),
    val error: String = "",
)

data class ActiveStage1Split(
    val exchangeId: String,
    val status: String = "pending",
    val modelLabel: String = "",
    val reason: String = "",
    val suggestedShape: String? = null,
    val parts: List<SplitPartDto> = emptyList(),
    val editedPrompts: List<String> = emptyList(),
    val error: String = "",
)

data class ViewerLaunchState(
    val items: List<ViewerItem>,
    val startIndex: Int,
    val fromStudio: Boolean = false,
)

data class StudioRegenRunState(
    val creationId: String,
    val jobId: String,
    val status: String = "running",
    val stageDetail: String = "Starting regeneration...",
    val error: String = "",
)

data class StudioFeedbackRunState(
    val creationId: String,
    val feedbackJobId: String,
    val status: String = "running",
    val stageDetail: String = "Running reviewers...",
    val error: String = "",
)

data class UiState(
    val booting: Boolean = true,
    val authenticated: Boolean = false,
    val darkMode: Boolean = false,
    val activeTab: MainTab = MainTab.COMPOSE,
    val environments: List<SavedEnvironment> = emptyList(),
    val activeEnv: SavedEnvironment? = null,
    val envConfig: MicEnvironmentConfig? = null,
    val config: ConfigResponse? = null,
    val micIdentity: String = "",
    val loginUrlInput: String = AppPrefs.DEFAULT_ENTRY_URL,
    val loginBusy: Boolean = false,
    val loginError: String = "",
    val bannerError: String = "",
    val snackMessage: String = "",
    // Composer
    val stage1Mode: Stage1Mode = Stage1Mode.DIRECT,
    val prompt: String = "",
    val undoStack: List<PromptUndoSnapshot> = emptyList(),
    val attachments: List<AttachedImage> = emptyList(),
    val selectedGenerators: Set<String> = emptySet(),
    val generatorFilterGroup: String = "only-sota",
    val shape: String = "auto",
    val customRatio: String = "",
    val detail: String = "high",
    val imageCount: Int = 1,
    val submittingJob: Boolean = false,
    val submitError: String = "",
    val incompatibleGenerators: List<String> = emptyList(),
    // Stage-1 inputs & active runs
    val rewriteModelKey: String = "",
    val rewriteInstruction: String = "",
    val rewriteVisualMode: Boolean = false,
    val rewriteVisualRounds: Int = 2,
    val activeRewrite: ActiveStage1Rewrite? = null,
    val splitModelKey: String = "",
    val splitInstruction: String = "",
    val splitStyleNote: String = "",
    val activeSplit: ActiveStage1Split? = null,
    val describeSelectedKeys: Set<String> = emptySet(),
    // Feed & Archive & Favorites
    val jobsMap: Map<String, JobItemState> = emptyMap(),
    val pollCursor: Int = 0,
    val visibilityVersion: String = "",
    val feedFilter: FeedFilter = FeedFilter.ALL,
    val creatorFilter: String = "",
    val archiveDays: List<ArchiveDaySummary> = emptyList(),
    val expandedArchiveDays: Set<String> = emptySet(),
    val loadingArchiveDays: Set<String> = emptySet(),
    val archiveJobsByDay: Map<String, List<JobItemState>> = emptyMap(),
    val favoriteImages: List<FavoriteImageItemDto> = emptyList(),
    val favoriteImageKeys: Set<String> = emptySet(),
    val favoritePromptIds: Set<String> = emptySet(),
    val favoritesVersion: String = "",
    val vibecodersSentKeys: Set<String> = emptySet(),
    val vibecodersPrepare: VibecodersPrepareResponse? = null,
    val vibecodersBusy: Boolean = false,
    // Characters & Inputs
    val subjects: List<SubjectTagDto> = emptyList(),
    val inputLibrary: List<InputLibraryImageDto> = emptyList(),
    val loadingInputLibrary: Boolean = false,
    // AI Art Studio
    val studioFilter: String = "unread",
    val studioCreations: List<StudioCreationDto> = emptyList(),
    val studioIdeas: List<StudioIdeaDto> = emptyList(),
    val studioUnreadCount: Int = 0,
    val studioTotalCount: Int = 0,
    val studioLovedCount: Int = 0,
    val studioLoading: Boolean = false,
    val studioLoadingMore: Boolean = false,
    val studioHasMore: Boolean = false,
    val studioRegenRun: StudioRegenRunState? = null,
    val studioFeedbackRun: StudioFeedbackRunState? = null,
    // Viewer
    val viewer: ViewerLaunchState? = null,
) {
    val activeBaseUrl: String get() = activeEnv?.baseUrl.orEmpty()
    val hasStudio: Boolean get() = config?.studio?.available == true
    val isAdmin: Boolean get() = envConfig?.role == "admin" || config?.auth?.role == "admin" || config?.auth?.enabled == false
    val runningJobCount: Int get() = jobsMap.values.count { it.isRunning && !it.hidden }
    val orderedTodayJobs: List<JobItemState>
        get() = jobsMap.values
            .filter { !it.hidden }
            .sortedByDescending { it.createdAtUnixMs }
    val generatorLabelMap: Map<String, String>
        get() = config?.generators?.associate { it.key to it.label }.orEmpty()
}

class MiicViewModel(application: Application) : AndroidViewModel(application) {
    private val app = application as MiicApplication
    val api: MiicApiClient get() = app.apiClient
    private val prefs: AppPrefs get() = app.prefs

    private val _state = MutableStateFlow(
        UiState(
            darkMode = prefs.darkMode,
            loginUrlInput = prefs.lastLoginUrl,
            environments = prefs.loadEnvironments(),
        ),
    )
    val state: StateFlow<UiState> = _state.asStateFlow()

    private var foregroundActive = false
    private var pollLoopJob: Job? = null
    private var stage1PollJob: Job? = null
    private var studioRegenPollJob: Job? = null
    private var studioFeedbackPollJob: Job? = null
    private var switchingJob: Job? = null

    init {
        bootstrap()
    }

    fun bootstrap() {
        viewModelScope.launch {
            _state.update { it.copy(booting = true, loginError = "", bannerError = "") }
            val saved = prefs.loadEnvironments()
            val savedActive = prefs.activeEnvId
            val targetEnv = saved.firstOrNull { it.id == savedActive }
                ?: saved.firstOrNull()
                ?: SavedEnvironment(
                    id = "vibecoders",
                    name = "Vibecoders",
                    baseUrl = AppPrefs.DEFAULT_ENTRY_URL,
                )
            val httpUrl = targetEnv.baseUrl.toHttpUrlOrNull()
            val hasCookie = httpUrl != null && app.cookieJar.hasSessionCookieFor(httpUrl)
            val isLocalhost = httpUrl?.host?.endsWith("localhost") == true || httpUrl?.host == "127.0.0.1"
            if (!hasCookie && !isLocalhost && saved.isEmpty()) {
                _state.update { it.copy(booting = false, authenticated = false) }
                return@launch
            }
            connectToEnvironment(targetEnv, allowLoginFallback = true)
        }
    }

    fun setForegroundActive(active: Boolean) {
        foregroundActive = active
        if (active) {
            if (_state.value.authenticated) {
                startLivePolling()
            }
        } else {
            pollLoopJob?.cancel()
            pollLoopJob = null
        }
    }

    fun toggleDarkMode() {
        val next = !_state.value.darkMode
        prefs.darkMode = next
        _state.update { it.copy(darkMode = next) }
    }

    fun selectTab(tab: MainTab) {
        _state.update { it.copy(activeTab = tab) }
        if (tab == MainTab.STUDIO && _state.value.studioCreations.isEmpty() && !_state.value.studioLoading) {
            loadStudio(reset = true)
        }
        if (tab == MainTab.MORE && _state.value.inputLibrary.isEmpty() && !_state.value.loadingInputLibrary) {
            loadInputLibrary()
        }
    }

    fun clearSnack() = _state.update { it.copy(snackMessage = "") }
    fun clearBannerError() = _state.update { it.copy(bannerError = "") }
    fun clearLoginError() = _state.update { it.copy(loginError = "") }
    fun clearSubmitError() = _state.update { it.copy(submitError = "", incompatibleGenerators = emptyList()) }

    private fun showSnack(msg: String) = _state.update { it.copy(snackMessage = msg) }

    // ---------- Auth & Environment Discovery ----------

    fun signInWithLink(rawLink: String) {
        val parsed = api.parseLoginLink(rawLink)
        if (parsed == null) {
            _state.update { it.copy(loginError = "Invalid login link. Paste the complete link including #token.") }
            return
        }
        viewModelScope.launch {
            _state.update { it.copy(loginBusy = true, loginError = "") }
            try {
                api.loginWithLink(parsed.baseUrl, parsed.token)
                prefs.lastLoginUrl = parsed.baseUrl
                val seedEnv = SavedEnvironment(id = "seed", name = "Site", baseUrl = parsed.baseUrl)
                connectToEnvironment(seedEnv, allowLoginFallback = false)
            } catch (ex: Exception) {
                _state.update { it.copy(loginBusy = false, loginError = ex.message ?: "Login link failed.") }
            }
        }
    }

    fun signInWithPassword(rawUrl: String, username: String, password: String) {
        val baseUrl = api.normalizeBaseUrl(rawUrl)
        if (baseUrl.isEmpty()) {
            _state.update { it.copy(loginError = "Enter a valid site URL.") }
            return
        }
        viewModelScope.launch {
            _state.update { it.copy(loginBusy = true, loginError = "") }
            try {
                if (username.isNotBlank() || password.isNotBlank()) {
                    api.loginWithPassword(baseUrl, username, password)
                }
                prefs.lastLoginUrl = baseUrl
                val seedEnv = SavedEnvironment(id = "seed", name = "Site", baseUrl = baseUrl)
                connectToEnvironment(seedEnv, allowLoginFallback = false)
            } catch (ex: Exception) {
                _state.update { it.copy(loginBusy = false, loginError = ex.message ?: "Sign in failed.") }
            }
        }
    }

    fun addCustomEnvironment(name: String, rawUrl: String) {
        val normalized = api.normalizeBaseUrl(rawUrl)
        if (normalized.isEmpty()) {
            showSnack("Enter a valid URL.")
            return
        }
        val cleanName = name.trim().ifBlank { normalized.toHttpUrlOrNull()?.host ?: "Custom" }
        val customId = "custom_${cleanName.lowercase().replace(Regex("[^a-z0-9]+"), "_")}"
        val added = SavedEnvironment(id = customId, name = cleanName, baseUrl = normalized, isCustom = true)
        val updated = (_state.value.environments.filterNot { it.id == customId || it.baseUrl == normalized }) + added
        prefs.saveEnvironments(updated)
        _state.update { it.copy(environments = updated) }
        switchEnvironment(added)
    }

    fun removeCustomEnvironment(envId: String) {
        val updated = _state.value.environments.filterNot { it.id == envId && it.isCustom }
        prefs.saveEnvironments(updated)
        _state.update { it.copy(environments = updated) }
        if (_state.value.activeEnv?.id == envId && updated.isNotEmpty()) {
            switchEnvironment(updated.first())
        }
    }

    fun switchEnvironment(env: SavedEnvironment) {
        if (_state.value.activeEnv?.id == env.id && _state.value.authenticated) return
        persistCurrentDrafts()
        switchingJob?.cancel()
        pollLoopJob?.cancel()
        stage1PollJob?.cancel()
        switchingJob = viewModelScope.launch {
            connectToEnvironment(env, allowLoginFallback = true)
        }
    }

    fun signOut() {
        pollLoopJob?.cancel()
        stage1PollJob?.cancel()
        studioRegenPollJob?.cancel()
        studioFeedbackPollJob?.cancel()
        val base = _state.value.activeBaseUrl
        viewModelScope.launch {
            if (base.isNotEmpty()) {
                api.logout(base)
            } else {
                app.cookieJar.clearAll()
            }
            val customOnly = _state.value.environments.filter { it.isCustom }
            prefs.saveEnvironments(customOnly)
            prefs.activeEnvId = ""
            _state.update {
                UiState(
                    booting = false,
                    authenticated = false,
                    darkMode = it.darkMode,
                    environments = customOnly,
                    loginUrlInput = prefs.lastLoginUrl,
                )
            }
        }
    }

    private suspend fun connectToEnvironment(target: SavedEnvironment, allowLoginFallback: Boolean) {
        _state.update { it.copy(bannerError = "", submitError = "") }
        try {
            val envCfg = api.fetchEnvironment(target.baseUrl)
            val origin = api.originOf(target.baseUrl)
            val existingCustom = prefs.loadEnvironments().filter { it.isCustom }
            val discovered: List<SavedEnvironment> = if (envCfg != null && envCfg.environments.isNotEmpty()) {
                envCfg.environments.map { choice ->
                    val fullUrl = if (choice.url.startsWith("http")) {
                        api.normalizeBaseUrl(choice.url)
                    } else {
                        api.normalizeBaseUrl(origin + choice.url)
                    }
                    SavedEnvironment(id = choice.id, name = choice.name, baseUrl = fullUrl, isCustom = false)
                }
            } else {
                listOf(
                    target.copy(
                        id = envCfg?.id?.ifBlank { target.id } ?: target.id,
                        name = envCfg?.name?.ifBlank { target.name } ?: target.name,
                    ),
                )
            }
            val mergedEnvs = LinkedHashMap<String, SavedEnvironment>()
            for (e in discovered) mergedEnvs[e.id] = e
            for (c in existingCustom) if (!mergedEnvs.containsKey(c.id)) mergedEnvs[c.id] = c
            val envList = mergedEnvs.values.toList()
            val resolvedActive = envList.firstOrNull { envCfg != null && it.id == envCfg.id }
                ?: envList.firstOrNull { it.baseUrl == target.baseUrl }
                ?: envList.first()

            val identity = envCfg?.identity?.ifBlank {
                resolvedActive.baseUrl.toHttpUrlOrNull()?.let { app.cookieJar.computeMicIdentityFor(it) }.orEmpty()
            } ?: ""

            val config = api.fetchConfig(resolvedActive.baseUrl, identity)

            prefs.saveEnvironments(envList)
            prefs.activeEnvId = resolvedActive.id

            val envId = resolvedActive.id
            val restoredPrompt = prefs.loadDraftPrompt(envId)
            val restoredShape = prefs.loadShape(envId)
            val restoredDetail = prefs.loadDetail(envId)
            val availableImageKeys = config.generators.filter { it.available && it.kind == "image" }.map { it.key }.toSet()
            val availableDescribeKeys = config.generators.filter { it.available && it.kind == "describe" }.map { it.key }.toSet()
            val savedGens = prefs.loadSelectedGenerators(envId)?.filter { it in availableImageKeys }?.toSet()
            val serverDefaults = config.generatorPreferences?.defaultSelectedKeys
                ?.filter { it in availableImageKeys }?.toSet()
                ?.takeIf { it.isNotEmpty() }
                ?: config.generators.filter { it.available && it.kind == "image" && it.defaultOn }.map { it.key }.toSet()
            val initialGens = savedGens?.takeIf { it.isNotEmpty() } ?: serverDefaults
            val initialRewriteModel = config.promptAssistantDefaults?.fleshOutPrimary
                ?.ifBlank { config.promptRewrites.firstOrNull { it.available }?.key.orEmpty() }
                ?: config.promptRewrites.firstOrNull { it.available }?.key.orEmpty()
            val initialSplitModel = config.promptSplit?.key
                ?.ifBlank { config.promptAssistantDefaults?.split.orEmpty() }
                ?: ""
            val initialSplitInstr = config.promptSplit?.defaultInstruction.orEmpty()

            _state.update { prev ->
                val targetTab = if (prev.activeTab == MainTab.STUDIO && config.studio?.available != true) {
                    MainTab.COMPOSE
                } else {
                    prev.activeTab
                }
                prev.copy(
                    booting = false,
                    authenticated = true,
                    loginBusy = false,
                    loginError = "",
                    activeTab = targetTab,
                    environments = envList,
                    activeEnv = resolvedActive,
                    envConfig = envCfg,
                    config = config,
                    micIdentity = identity,
                    prompt = restoredPrompt,
                    undoStack = emptyList(),
                    selectedGenerators = initialGens,
                    describeSelectedKeys = availableDescribeKeys,
                    shape = restoredShape,
                    detail = restoredDetail,
                    rewriteModelKey = initialRewriteModel,
                    rewriteVisualRounds = config.rewriteVisual?.defaultRounds ?: 2,
                    splitModelKey = initialSplitModel,
                    splitInstruction = prev.splitInstruction.ifBlank { initialSplitInstr },
                    activeRewrite = null,
                    activeSplit = null,
                    jobsMap = emptyMap(),
                    pollCursor = 0,
                    visibilityVersion = "",
                    archiveDays = emptyList(),
                    expandedArchiveDays = emptySet(),
                    archiveJobsByDay = emptyMap(),
                    favoriteImages = emptyList(),
                    favoriteImageKeys = emptySet(),
                    favoritePromptIds = emptySet(),
                    favoritesVersion = "",
                    vibecodersSentKeys = emptySet(),
                    subjects = emptyList(),
                    inputLibrary = emptyList(),
                    studioUnreadCount = config.studio?.unreadCount ?: 0,
                    studioCreations = emptyList(),
                    viewer = null,
                )
            }

            // Hydrate initial feed, archive days, favorites, characters, and vibecoders state in parallel.
            hydrateEnvironmentData()
            if (foregroundActive) {
                startLivePolling()
            }
            if (_state.value.activeTab == MainTab.STUDIO && config.studio?.available == true) {
                loadStudio(reset = true)
            }
        } catch (ex: AuthRequiredException) {
            _state.update {
                it.copy(
                    booting = false,
                    authenticated = false,
                    loginBusy = false,
                    loginError = if (allowLoginFallback) "" else (ex.message ?: "Sign in required."),
                )
            }
        } catch (ex: Exception) {
            if (ex is CancellationException) throw ex
            _state.update {
                it.copy(
                    booting = false,
                    loginBusy = false,
                    loginError = if (!it.authenticated) (ex.message ?: "Could not connect.") else it.loginError,
                    bannerError = if (it.authenticated) (ex.message ?: "Could not reach server.") else "",
                )
            }
        }
    }

    private fun hydrateEnvironmentData() {
        val snap = _state.value
        val base = snap.activeBaseUrl
        val identity = snap.micIdentity
        if (base.isEmpty()) return

        viewModelScope.launch { pollEventsOnce() }
        viewModelScope.launch {
            runCatching { api.fetchArchiveDays(base, identity) }
                .onSuccess { resp -> _state.update { it.copy(archiveDays = resp.days) } }
        }
        viewModelScope.launch { refreshFavorites() }
        viewModelScope.launch {
            runCatching { api.fetchSubjects(base, identity) }
                .onSuccess { resp -> _state.update { it.copy(subjects = resp.subjects) } }
        }
        if (snap.config?.vibecoders?.available == true) {
            viewModelScope.launch { refreshVibecodersStatus() }
        }
    }

    // ---------- Live Polling (Short Poll + AVE Idle-Sleep Wakeup Adoption) ----------

    private fun startLivePolling() {
        pollLoopJob?.cancel()
        pollLoopJob = viewModelScope.launch {
            while (isActive && foregroundActive && _state.value.authenticated) {
                val intervalMs = if (_state.value.runningJobCount > 0) 1500L else 6000L
                delay(intervalMs)
                if (!foregroundActive || !_state.value.authenticated) break
                pollEventsOnce()
            }
        }
    }

    fun refreshNow() {
        viewModelScope.launch {
            pollEventsOnce()
            refreshFavorites()
            if (_state.value.activeTab == MainTab.STUDIO && _state.value.hasStudio) {
                loadStudio(reset = true)
            }
        }
    }

    private suspend fun pollEventsOnce() {
        val snap = _state.value
        val base = snap.activeBaseUrl
        val clientId = snap.config?.clientInstanceId.orEmpty()
        if (base.isEmpty() || clientId.isEmpty()) return
        try {
            val resp = api.pollEvents(
                baseUrl = base,
                identity = snap.micIdentity,
                cursor = snap.pollCursor,
                visibilityVersion = snap.visibilityVersion,
                clientInstanceId = clientId,
            )
            applyPollResponse(resp)
        } catch (_: ClientInstanceStaleException) {
            // AVE woke from idle sleep or server restarted: adopt new clientInstanceId and replay cursor 0.
            adoptRestartedServer()
        } catch (ex: AuthRequiredException) {
            pollLoopJob?.cancel()
            _state.update { it.copy(authenticated = false, loginError = ex.message ?: "Session expired.") }
        } catch (ex: Exception) {
            if (ex is CancellationException) throw ex
            // Transient poll failure surfaces only if we have zero jobs hydrated yet.
            if (_state.value.jobsMap.isEmpty()) {
                _state.update { it.copy(bannerError = ex.message ?: "Poll failed.") }
            }
        }
    }

    private suspend fun adoptRestartedServer() {
        val snap = _state.value
        val base = snap.activeBaseUrl
        if (base.isEmpty()) return
        try {
            val freshConfig = api.fetchConfig(base, snap.micIdentity)
            _state.update {
                it.copy(
                    config = freshConfig,
                    pollCursor = 0,
                    visibilityVersion = "",
                    studioUnreadCount = freshConfig.studio?.unreadCount ?: it.studioUnreadCount,
                    bannerError = "",
                )
            }
            val resp = api.pollEvents(
                baseUrl = base,
                identity = snap.micIdentity,
                cursor = 0,
                visibilityVersion = "",
                clientInstanceId = freshConfig.clientInstanceId,
            )
            applyPollResponse(resp)
        } catch (ex: Exception) {
            if (ex is CancellationException) throw ex
            _state.update { it.copy(bannerError = ex.message ?: "Reconnect failed.") }
        }
    }

    private fun applyPollResponse(resp: EventsPollResponse) {
        _state.update { current ->
            val labels = current.generatorLabelMap
            val updated = LinkedHashMap(current.jobsMap)
            for (env in resp.envelopes) {
                when (env.kind) {
                    "job-known" -> {
                        val meta = env.job ?: continue
                        if (!updated.containsKey(meta.id)) {
                            updated[meta.id] = JobReducer.fromMetadata(meta, labels)
                        } else {
                            val existing = updated[meta.id]!!
                            updated[meta.id] = existing.copy(
                                user = meta.user.ifBlank { existing.user },
                                canHide = meta.canHide,
                                done = existing.done || meta.done,
                            )
                        }
                    }
                    "event" -> {
                        val job = updated[env.jobId] ?: continue
                        val evObj = env.event ?: continue
                        updated[env.jobId] = JobReducer.applyEvent(job, evObj, labels)
                    }
                }
            }
            val finalMap = if (resp.visibility != null && !resp.visibility.unchanged) {
                JobReducer.applyVisibility(updated, resp.visibility.prompts, resp.visibility.images)
            } else {
                updated
            }
            current.copy(
                jobsMap = finalMap,
                pollCursor = resp.cursor,
                visibilityVersion = resp.visibility?.version?.ifBlank { current.visibilityVersion } ?: current.visibilityVersion,
                bannerError = "",
            )
        }
    }

    // ---------- Share-Sheet Intake ----------

    fun handleIncomingIntent(intent: Intent?) {
        if (intent == null) return
        val action = intent.action ?: return
        when (action) {
            Intent.ACTION_SEND -> {
                val type = intent.type.orEmpty()
                if (type.startsWith("text/")) {
                    val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty().trim()
                    if (sharedText.isNotEmpty()) {
                        if (!_state.value.authenticated && api.parseLoginLink(sharedText) != null) {
                            signInWithLink(sharedText)
                        } else {
                            replacePromptWithUndo("Undo share", sharedText)
                            _state.update { it.copy(activeTab = MainTab.COMPOSE) }
                            showSnack("Loaded shared text into composer.")
                        }
                    }
                } else if (type.startsWith("image/")) {
                    @Suppress("DEPRECATION")
                    val uri = intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
                    if (uri != null) {
                        attachImageUris(listOf(uri), sourceLabel = "Shared image")
                        _state.update { it.copy(activeTab = MainTab.COMPOSE) }
                    }
                }
            }
            Intent.ACTION_SEND_MULTIPLE -> {
                val type = intent.type.orEmpty()
                if (type.startsWith("image/")) {
                    @Suppress("DEPRECATION")
                    val uris = intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty()
                    if (uris.isNotEmpty()) {
                        attachImageUris(uris, sourceLabel = "Shared image")
                        _state.update { it.copy(activeTab = MainTab.COMPOSE) }
                    }
                }
            }
        }
    }

    // ---------- Composer Actions ----------

    fun setPrompt(text: String) {
        _state.update { it.copy(prompt = text, submitError = "") }
        _state.value.activeEnv?.id?.let { prefs.saveDraftPrompt(it, text) }
    }

    fun replacePromptWithUndo(undoLabel: String, newText: String) {
        val current = _state.value.prompt
        if (current == newText) return
        val updatedStack = (_state.value.undoStack + PromptUndoSnapshot(undoLabel, current)).takeLast(20)
        _state.update { it.copy(prompt = newText, undoStack = updatedStack, submitError = "") }
        _state.value.activeEnv?.id?.let { prefs.saveDraftPrompt(it, newText) }
    }

    fun undoPromptAction() {
        val stack = _state.value.undoStack
        if (stack.isEmpty()) return
        val last = stack.last()
        _state.update { it.copy(prompt = last.previousText, undoStack = stack.dropLast(1)) }
        _state.value.activeEnv?.id?.let { prefs.saveDraftPrompt(it, last.previousText) }
    }

    fun insertFanoutTemplate() {
        val cur = _state.value.prompt
        val next = if (cur.isBlank()) "{option A|option B}" else "${cur.trimEnd()} {option A|option B}"
        replacePromptWithUndo("Undo {a|b}", next)
    }

    fun insertCharacterTag(character: SubjectTagDto) {
        val cur = _state.value.prompt
        val tag = "@${character.name}"
        val next = if (cur.isBlank()) tag else "${cur.trimEnd()} $tag"
        setPrompt(next)
        showSnack("Inserted $tag")
    }

    fun setStage1Mode(mode: Stage1Mode) {
        _state.update { it.copy(stage1Mode = mode, submitError = "") }
    }

    fun toggleGenerator(key: String) {
        val envId = _state.value.activeEnv?.id.orEmpty()
        _state.update { s ->
            val next = if (key in s.selectedGenerators) s.selectedGenerators - key else s.selectedGenerators + key
            if (envId.isNotEmpty()) prefs.saveSelectedGenerators(envId, next)
            s.copy(selectedGenerators = next, submitError = "", incompatibleGenerators = emptyList())
        }
    }

    fun applyGeneratorGroup(groupId: String) {
        val config = _state.value.config ?: return
        val envId = _state.value.activeEnv?.id.orEmpty()
        val keys = when (groupId) {
            "all" -> config.generators.filter { it.available && it.kind == "image" }.map { it.key }.toSet()
            "none" -> emptySet()
            else -> config.generators.filter { it.available && it.kind == "image" && groupId in it.standardGroupIds }.map { it.key }.toSet()
        }
        if (envId.isNotEmpty()) prefs.saveSelectedGenerators(envId, keys)
        _state.update { it.copy(selectedGenerators = keys, submitError = "", incompatibleGenerators = emptyList()) }
    }

    fun setGeneratorFilterGroup(groupId: String) {
        _state.update { it.copy(generatorFilterGroup = groupId) }
    }

    fun toggleDescribeGenerator(key: String) {
        _state.update { s ->
            val next = if (key in s.describeSelectedKeys) s.describeSelectedKeys - key else s.describeSelectedKeys + key
            s.copy(describeSelectedKeys = next)
        }
    }

    fun setShape(shape: String) {
        val envId = _state.value.activeEnv?.id.orEmpty()
        if (envId.isNotEmpty()) prefs.saveShape(envId, shape)
        _state.update { it.copy(shape = shape, submitError = "", incompatibleGenerators = emptyList()) }
    }

    fun setCustomRatio(ratio: String) {
        _state.update { it.copy(customRatio = ratio) }
    }

    fun setDetail(detail: String) {
        val envId = _state.value.activeEnv?.id.orEmpty()
        if (envId.isNotEmpty()) prefs.saveDetail(envId, detail)
        _state.update { it.copy(detail = detail) }
    }

    fun setImageCount(count: Int) {
        _state.update { it.copy(imageCount = count.coerceIn(1, 10)) }
    }

    fun attachImageUris(uris: List<Uri>, sourceLabel: String = "Attached") {
        viewModelScope.launch {
            val loaded = mutableListOf<AttachedImage>()
            for (uri in uris) {
                runCatching { MediaSaver.readUriAsUploadPart(app, uri) }
                    .onSuccess { part ->
                        loaded.add(
                            AttachedImage(
                                id = "${System.nanoTime()}_${part.filename}",
                                part = part,
                                sourceLabel = sourceLabel,
                            ),
                        )
                    }
                    .onFailure { ex -> showSnack("Could not read image: ${ex.message}") }
            }
            if (loaded.isNotEmpty()) {
                _state.update { it.copy(attachments = it.attachments + loaded) }
            }
        }
    }

    fun attachFromUrl(url: String, label: String) {
        val snap = _state.value
        val fullUrl = api.resolveUrl(snap.activeBaseUrl, url)
        if (fullUrl.isEmpty()) return
        viewModelScope.launch {
            try {
                val (bytes, mime) = api.downloadBytes(fullUrl, snap.micIdentity)
                val ext = if (mime.contains("jpeg")) "jpg" else if (mime.contains("webp")) "webp" else "png"
                val part = UploadImagePart(filename = "input.$ext", mimeType = mime.substringBefore(';'), bytes = bytes)
                _state.update {
                    it.copy(
                        attachments = it.attachments + AttachedImage(
                            id = "${System.nanoTime()}_url",
                            part = part,
                            sourceLabel = label,
                        ),
                        activeTab = MainTab.COMPOSE,
                        viewer = null,
                    )
                }
                showSnack("Attached image to composer.")
            } catch (ex: Exception) {
                showSnack("Attach failed: ${ex.message}")
            }
        }
    }

    fun removeAttachment(id: String) {
        _state.update { it.copy(attachments = it.attachments.filterNot { a -> a.id == id }) }
    }

    fun clearAttachments() {
        _state.update { it.copy(attachments = emptyList()) }
    }

    fun effectiveShape(): String {
        val s = _state.value
        return if (s.shape == "custom") s.customRatio.trim().ifBlank { "auto" } else s.shape
    }

    fun effectiveUser(): String {
        val s = _state.value
        return s.config?.auth?.profile?.displayName?.ifBlank {
            s.config.auth.user
        }?.ifBlank {
            s.envConfig?.user.orEmpty()
        } ?: prefs.loadCreatorName(s.activeEnv?.id.orEmpty()).ifBlank { "ernie" }
    }

    fun submitDirectOrDescribe(
        overridePrompt: String? = null,
        rewriteExchangeId: String = "",
        splitExchangeId: String = "",
        splitEditedPrompts: List<String>? = null,
        forceDescribe: Boolean = false,
    ) {
        val snap = _state.value
        if (snap.submittingJob) return
        val base = snap.activeBaseUrl
        if (base.isEmpty()) return

        val isDescribe = forceDescribe || snap.stage1Mode == Stage1Mode.DESCRIBE
        val rawPrompt = (overridePrompt ?: snap.prompt).trim()
        val chosenGens = if (isDescribe) {
            snap.describeSelectedKeys.toList()
        } else {
            snap.selectedGenerators.toList()
        }
        if (chosenGens.isEmpty()) {
            _state.update { it.copy(submitError = "Select at least one generator.") }
            return
        }
        if (!isDescribe && rawPrompt.isEmpty()) {
            _state.update { it.copy(submitError = "Enter a prompt first.") }
            return
        }
        if (isDescribe && snap.attachments.isEmpty()) {
            _state.update { it.copy(submitError = "Attach an image before running Describe.") }
            return
        }

        // Expand {a|b|c} pipe fanout for direct image generation (not splits).
        val variants = if (!isDescribe && splitExchangeId.isEmpty() && rewriteExchangeId.isEmpty()) {
            val exp = PromptFanout.expand(rawPrompt)
            if (!exp.ok) {
                _state.update { it.copy(submitError = exp.error) }
                return
            }
            exp.variants
        } else {
            listOf(rawPrompt)
        }

        viewModelScope.launch {
            _state.update { it.copy(submittingJob = true, submitError = "", incompatibleGenerators = emptyList()) }
            try {
                val shape = effectiveShape()
                val user = effectiveUser()
                val baseAttachments = snap.attachments.map { it.part }
                val characters = snap.subjects
                var submittedCount = 0

                for (variantPrompt in variants) {
                    val expanded = if (!isDescribe && splitExchangeId.isEmpty()) {
                        PromptCharacters.expandAtTags(variantPrompt, characters)
                    } else {
                        PromptCharacters.ExpandedPrompt(variantPrompt, emptyList())
                    }
                    // Auto-attach saved character reference photos when referenced via @Name.
                    val charImages = mutableListOf<UploadImagePart>()
                    for (ch in expanded.referencedCharacters) {
                        if (ch.hasImage && ch.imageUrl.isNotBlank()) {
                            val imgUrl = api.resolveUrl(base, ch.imageUrl)
                            runCatching { api.downloadBytes(imgUrl, snap.micIdentity) }
                                .onSuccess { (bytes, mime) ->
                                    charImages.add(
                                        UploadImagePart(
                                            filename = "${ch.name.replace(Regex("[^A-Za-z0-9_-]"), "_")}.png",
                                            mimeType = mime.substringBefore(';'),
                                            bytes = bytes,
                                        ),
                                    )
                                }
                        }
                    }

                    api.submitJob(
                        baseUrl = base,
                        identity = snap.micIdentity,
                        prompt = expanded.text,
                        user = user,
                        generators = chosenGens,
                        shape = shape,
                        detail = snap.detail,
                        n = if (splitExchangeId.isNotEmpty()) 1 else snap.imageCount,
                        images = baseAttachments + charImages,
                        rewriteExchangeId = rewriteExchangeId,
                        splitExchangeId = splitExchangeId,
                        splitEditedPrompts = splitEditedPrompts,
                    )
                    submittedCount += 1
                }

                _state.update {
                    it.copy(
                        submittingJob = false,
                        activeTab = MainTab.FEED,
                    )
                }
                showSnack(
                    when {
                        splitExchangeId.isNotEmpty() -> "Started multi-page split render."
                        submittedCount > 1 -> "Started $submittedCount prompt variants."
                        isDescribe -> "Started Describe job."
                        else -> "Generation started."
                    },
                )
                pollEventsOnce()
            } catch (ex: ApiException) {
                _state.update {
                    it.copy(
                        submittingJob = false,
                        submitError = ex.message,
                        incompatibleGenerators = ex.incompatibleGenerators,
                    )
                }
            } catch (ex: Exception) {
                if (ex is CancellationException) throw ex
                _state.update { it.copy(submittingJob = false, submitError = ex.message ?: "Submit failed.") }
            }
        }
    }

    // ---------- Stage-1 Rewrite & Split ----------

    fun setRewriteModel(key: String) = _state.update { it.copy(rewriteModelKey = key) }
    fun setRewriteInstruction(text: String) = _state.update { it.copy(rewriteInstruction = text) }
    fun setRewriteVisualMode(enabled: Boolean) = _state.update { it.copy(rewriteVisualMode = enabled) }
    fun setRewriteVisualRounds(rounds: Int) = _state.update { it.copy(rewriteVisualRounds = rounds.coerceIn(1, 5)) }

    fun setSplitModel(key: String) = _state.update { it.copy(splitModelKey = key) }
    fun setSplitInstruction(text: String) = _state.update { it.copy(splitInstruction = text) }
    fun setSplitStyleNote(text: String) = _state.update { it.copy(splitStyleNote = text) }

    fun updateSplitPartPrompt(index: Int, text: String) {
        _state.update { s ->
            val sp = s.activeSplit ?: return@update s
            val mutable = sp.editedPrompts.toMutableList()
            if (index in mutable.indices) {
                mutable[index] = text
            }
            s.copy(activeSplit = sp.copy(editedPrompts = mutable))
        }
    }

    fun startRewriteRun() {
        val snap = _state.value
        val promptText = snap.prompt.trim()
        if (promptText.isEmpty()) {
            _state.update { it.copy(submitError = "Enter a prompt to rewrite.") }
            return
        }
        val base = snap.activeBaseUrl
        val model = snap.rewriteModelKey.ifBlank {
            snap.config?.promptRewrites?.firstOrNull { it.available }?.key.orEmpty()
        }
        if (model.isEmpty()) {
            _state.update { it.copy(submitError = "No rewrite model available.") }
            return
        }
        stage1PollJob?.cancel()
        stage1PollJob = viewModelScope.launch {
            _state.update { it.copy(submitError = "") }
            try {
                if (snap.rewriteVisualMode) {
                    val draftGen = snap.config?.rewriteVisual?.defaultDraftGenerator.orEmpty()
                    val started = api.startVisualRewrite(
                        baseUrl = base,
                        identity = snap.micIdentity,
                        prompt = promptText,
                        instruction = snap.rewriteInstruction,
                        model = model,
                        user = effectiveUser(),
                        maxRounds = snap.rewriteVisualRounds,
                        draftGenerator = draftGen,
                        shape = effectiveShape(),
                        images = snap.attachments.map { it.part },
                    )
                    _state.update {
                        it.copy(
                            activeRewrite = ActiveStage1Rewrite(
                                exchangeId = started.exchangeId,
                                isVisual = true,
                                status = "pending",
                                stageDetail = "Starting visual rewrite...",
                                modelLabel = started.modelLabel,
                            ),
                        )
                    }
                    pollVisualRewriteLoop(started.exchangeId)
                } else {
                    val started = api.startPromptAdvice(
                        baseUrl = base,
                        identity = snap.micIdentity,
                        prompt = promptText,
                        instruction = snap.rewriteInstruction,
                        model = model,
                        user = effectiveUser(),
                    )
                    _state.update {
                        it.copy(
                            activeRewrite = ActiveStage1Rewrite(
                                exchangeId = started.exchangeId,
                                isVisual = false,
                                status = started.status,
                                modelLabel = started.modelLabel,
                                resultPrompt = started.replacement,
                            ),
                        )
                    }
                    if (started.status == "pending" && started.exchangeId.isNotEmpty()) {
                        pollAdviceLoop(started.exchangeId)
                    }
                }
            } catch (ex: Exception) {
                if (ex is CancellationException) throw ex
                _state.update { it.copy(submitError = ex.message ?: "Rewrite failed.") }
            }
        }
    }

    private suspend fun pollAdviceLoop(exchangeId: String) {
        val snap = _state.value
        while (true) {
            delay(1200L)
            val resp = api.pollPromptExchange(snap.activeBaseUrl, snap.micIdentity, exchangeId)
            val resultText = resp.resultPrompt.ifBlank { resp.replacement }
            _state.update {
                it.copy(
                    activeRewrite = ActiveStage1Rewrite(
                        exchangeId = resp.exchangeId,
                        isVisual = false,
                        status = resp.status,
                        modelLabel = resp.modelLabel,
                        resultPrompt = resultText,
                        error = resp.error,
                    ),
                )
            }
            if (resp.status != "pending") break
        }
    }

    private suspend fun pollVisualRewriteLoop(exchangeId: String) {
        val snap = _state.value
        while (true) {
            delay(1800L)
            val resp = api.pollVisualRewrite(snap.activeBaseUrl, snap.micIdentity, exchangeId)
            val resultText = resp.resultPrompt.ifBlank { resp.replacement }
            _state.update {
                it.copy(
                    activeRewrite = ActiveStage1Rewrite(
                        exchangeId = resp.exchangeId,
                        isVisual = true,
                        status = resp.status,
                        stage = resp.stage,
                        stageDetail = resp.stageDetail,
                        modelLabel = resp.modelLabel,
                        resultPrompt = resultText,
                        rounds = resp.rounds,
                        error = resp.error,
                    ),
                )
            }
            if (resp.status != "pending" && resp.status != "running") break
        }
    }

    fun startSplitRun() {
        val snap = _state.value
        val promptText = snap.prompt.trim()
        if (promptText.isEmpty()) {
            _state.update { it.copy(submitError = "Enter a prompt or story to split.") }
            return
        }
        val instr = snap.splitInstruction.trim().ifBlank { snap.config?.promptSplit?.defaultInstruction.orEmpty() }
        if (instr.isEmpty()) {
            _state.update { it.copy(submitError = "Split instruction is required.") }
            return
        }
        val model = snap.splitModelKey.ifBlank { snap.config?.promptSplit?.key.orEmpty() }
        if (model.isEmpty()) {
            _state.update { it.copy(submitError = "No split model available.") }
            return
        }
        stage1PollJob?.cancel()
        stage1PollJob = viewModelScope.launch {
            _state.update { it.copy(submitError = "") }
            try {
                val started = api.startPromptSplit(
                    baseUrl = snap.activeBaseUrl,
                    identity = snap.micIdentity,
                    prompt = promptText,
                    instruction = instr,
                    styleNote = snap.splitStyleNote,
                    model = model,
                    shape = effectiveShape(),
                    generators = snap.selectedGenerators.toList(),
                    imageAttached = snap.attachments.isNotEmpty(),
                    user = effectiveUser(),
                )
                _state.update {
                    it.copy(
                        activeSplit = ActiveStage1Split(
                            exchangeId = started.exchangeId,
                            status = "pending",
                            modelLabel = started.modelLabel,
                        ),
                    )
                }
                while (true) {
                    delay(1400L)
                    val resp = api.pollPromptSplit(snap.activeBaseUrl, snap.micIdentity, started.exchangeId)
                    _state.update {
                        it.copy(
                            activeSplit = ActiveStage1Split(
                                exchangeId = resp.exchangeId,
                                status = resp.status,
                                modelLabel = resp.modelLabel,
                                reason = resp.reason,
                                suggestedShape = resp.suggestedShape,
                                parts = resp.images,
                                editedPrompts = resp.images.map { p -> p.prompt },
                                error = resp.error,
                            ),
                        )
                    }
                    if (resp.status != "pending") break
                }
            } catch (ex: Exception) {
                if (ex is CancellationException) throw ex
                _state.update { it.copy(submitError = ex.message ?: "Split failed.") }
            }
        }
    }

    fun cancelActiveStage1(exchangeId: String) {
        stage1PollJob?.cancel()
        val snap = _state.value
        viewModelScope.launch {
            runCatching { api.cancelPromptExchange(snap.activeBaseUrl, snap.micIdentity, exchangeId) }
            _state.update {
                it.copy(
                    activeRewrite = if (it.activeRewrite?.exchangeId == exchangeId) null else it.activeRewrite,
                    activeSplit = if (it.activeSplit?.exchangeId == exchangeId) null else it.activeSplit,
                )
            }
            showSnack("Cancelled prompt task.")
        }
    }

    fun applyRewriteToComposer() {
        val rw = _state.value.activeRewrite ?: return
        if (rw.resultPrompt.isBlank()) return
        replacePromptWithUndo("Undo rewrite", rw.resultPrompt)
        _state.update { it.copy(stage1Mode = Stage1Mode.DIRECT) }
        showSnack("Loaded rewritten prompt into composer.")
    }

    fun renderActiveRewrite() {
        val rw = _state.value.activeRewrite ?: return
        if (rw.resultPrompt.isBlank()) return
        submitDirectOrDescribe(overridePrompt = rw.resultPrompt, rewriteExchangeId = rw.exchangeId)
    }

    fun renderActiveSplit() {
        val sp = _state.value.activeSplit ?: return
        if (sp.parts.isEmpty()) return
        if (!sp.suggestedShape.isNullOrBlank() && _state.value.shape == "auto") {
            setShape(sp.suggestedShape)
        }
        submitDirectOrDescribe(
            overridePrompt = _state.value.prompt,
            splitExchangeId = sp.exchangeId,
            splitEditedPrompts = sp.editedPrompts,
        )
    }

    // ---------- Feed, Archive, Favorites, Vibecoders Share ----------

    fun setFeedFilter(filter: FeedFilter) = _state.update { it.copy(feedFilter = filter) }
    fun setCreatorFilter(creator: String) = _state.update { it.copy(creatorFilter = creator) }

    fun toggleArchiveDay(day: String) {
        val snap = _state.value
        if (day in snap.expandedArchiveDays) {
            _state.update { it.copy(expandedArchiveDays = it.expandedArchiveDays - day) }
            return
        }
        _state.update { it.copy(expandedArchiveDays = it.expandedArchiveDays + day) }
        if (snap.archiveJobsByDay.containsKey(day) || day in snap.loadingArchiveDays) return
        viewModelScope.launch {
            _state.update { it.copy(loadingArchiveDays = it.loadingArchiveDays + day) }
            try {
                val resp = api.fetchArchiveDayJobs(snap.activeBaseUrl, snap.micIdentity, day)
                val labels = _state.value.generatorLabelMap
                val parsed = resp.jobs.map { bundle ->
                    var job = JobReducer.fromMetadata(bundle.job, labels)
                    for (ev in bundle.events) {
                        job = JobReducer.applyEvent(job, ev, labels)
                    }
                    job
                }.filterNot { it.hidden }.sortedByDescending { it.createdAtUnixMs }
                _state.update {
                    it.copy(
                        loadingArchiveDays = it.loadingArchiveDays - day,
                        archiveJobsByDay = it.archiveJobsByDay + (day to parsed),
                    )
                }
            } catch (ex: Exception) {
                _state.update {
                    it.copy(
                        loadingArchiveDays = it.loadingArchiveDays - day,
                        bannerError = "Failed to load $day: ${ex.message}",
                    )
                }
            }
        }
    }

    private suspend fun refreshFavorites() {
        val snap = _state.value
        if (snap.activeBaseUrl.isEmpty()) return
        runCatching { api.fetchFavorites(snap.activeBaseUrl, snap.micIdentity, snap.favoritesVersion) }
            .onSuccess { resp ->
                if (!resp.unchanged) {
                    val imgKeys = resp.favorites.map { favoriteImageKey(it.jobId, it.generator, it.imageIndex) }.toSet()
                    val promptIds = resp.promptFavorites.map { it.jobId }.toSet()
                    _state.update {
                        it.copy(
                            favoritesVersion = resp.version,
                            favoriteImages = resp.favorites.sortedByDescending { f -> f.jobCreatedAtUnixMs },
                            favoriteImageKeys = imgKeys,
                            favoritePromptIds = promptIds,
                        )
                    }
                }
            }
    }

    fun toggleImageFavorite(jobId: String, generator: String, imageIndex: Int) {
        val snap = _state.value
        val key = favoriteImageKey(jobId, generator, imageIndex)
        val wantFavorite = key !in snap.favoriteImageKeys
        viewModelScope.launch {
            try {
                api.setFavorite(
                    baseUrl = snap.activeBaseUrl,
                    identity = snap.micIdentity,
                    user = effectiveUser(),
                    kind = "image",
                    jobId = jobId,
                    favorite = wantFavorite,
                    generator = generator,
                    imageIndex = imageIndex,
                )
                _state.update { s ->
                    val next = if (wantFavorite) s.favoriteImageKeys + key else s.favoriteImageKeys - key
                    s.copy(favoriteImageKeys = next, favoritesVersion = "")
                }
                refreshFavorites()
                showSnack(if (wantFavorite) "Added to favorites." else "Removed from favorites.")
            } catch (ex: Exception) {
                showSnack("Favorite failed: ${ex.message}")
            }
        }
    }

    fun togglePromptFavorite(jobId: String) {
        val snap = _state.value
        val wantFavorite = jobId !in snap.favoritePromptIds
        viewModelScope.launch {
            try {
                api.setFavorite(
                    baseUrl = snap.activeBaseUrl,
                    identity = snap.micIdentity,
                    user = effectiveUser(),
                    kind = "prompt",
                    jobId = jobId,
                    favorite = wantFavorite,
                )
                _state.update { s ->
                    val next = if (wantFavorite) s.favoritePromptIds + jobId else s.favoritePromptIds - jobId
                    s.copy(favoritePromptIds = next, favoritesVersion = "")
                }
                refreshFavorites()
            } catch (ex: Exception) {
                showSnack("Favorite failed: ${ex.message}")
            }
        }
    }

    fun hidePromptOrImage(kind: String, jobId: String, generator: String = "", imageIndex: Int = -1) {
        val snap = _state.value
        viewModelScope.launch {
            try {
                api.hideItem(snap.activeBaseUrl, snap.micIdentity, kind, jobId, generator, imageIndex)
                showSnack(if (kind == "prompt") "Deleted prompt." else "Deleted image.")
                if (_state.value.viewer != null) {
                    closeViewer()
                }
                pollEventsOnce()
            } catch (ex: Exception) {
                showSnack("Delete failed: ${ex.message}")
            }
        }
    }

    fun setActivePromptFromJob(job: JobItemState) {
        replacePromptWithUndo("Undo set active", job.prompt)
        _state.update { it.copy(activeTab = MainTab.COMPOSE, viewer = null) }
        showSnack("Loaded prompt into composer.")
    }

    private suspend fun refreshVibecodersStatus() {
        val snap = _state.value
        runCatching { api.fetchVibecodersStatus(snap.activeBaseUrl, snap.micIdentity) }
            .onSuccess { resp ->
                if (!resp.unchanged) {
                    val keys = resp.items
                        .filter { it.kind == "image" || it.kind.isEmpty() }
                        .map { favoriteImageKey(it.jobId, it.generator, it.imageIndex) }
                        .toSet()
                    _state.update { it.copy(vibecodersSentKeys = keys) }
                }
            }
    }

    fun prepareVibecodersShare(jobId: String, generator: String, imageIndex: Int) {
        val snap = _state.value
        viewModelScope.launch {
            _state.update { it.copy(vibecodersBusy = true) }
            try {
                val prepared = api.prepareVibecodersShare(snap.activeBaseUrl, snap.micIdentity, jobId, generator, imageIndex)
                _state.update { it.copy(vibecodersBusy = false, vibecodersPrepare = prepared) }
            } catch (ex: Exception) {
                _state.update { it.copy(vibecodersBusy = false) }
                showSnack("Share preview failed: ${ex.message}")
            }
        }
    }

    fun dismissVibecodersShare() = _state.update { it.copy(vibecodersPrepare = null) }

    fun confirmVibecodersShare() {
        val prepared = _state.value.vibecodersPrepare ?: return
        val snap = _state.value
        viewModelScope.launch {
            _state.update { it.copy(vibecodersBusy = true) }
            try {
                api.confirmVibecodersShare(snap.activeBaseUrl, snap.micIdentity, prepared.token)
                val key = favoriteImageKey(prepared.jobId, prepared.generator, prepared.imageIndex)
                _state.update {
                    it.copy(
                        vibecodersBusy = false,
                        vibecodersPrepare = null,
                        vibecodersSentKeys = it.vibecodersSentKeys + key,
                    )
                }
                showSnack("Posted to ${prepared.threadName}.")
            } catch (ex: Exception) {
                _state.update { it.copy(vibecodersBusy = false) }
                showSnack("Discord post failed: ${ex.message}")
            }
        }
    }

    fun loadInputLibrary() {
        val snap = _state.value
        if (snap.activeBaseUrl.isEmpty()) return
        viewModelScope.launch {
            _state.update { it.copy(loadingInputLibrary = true) }
            runCatching { api.fetchInputImages(snap.activeBaseUrl, snap.micIdentity) }
                .onSuccess { resp -> _state.update { it.copy(loadingInputLibrary = false, inputLibrary = resp.images) } }
                .onFailure { _state.update { it.copy(loadingInputLibrary = false) } }
        }
    }

    // ---------- Viewer ----------

    fun openFeedViewer(items: List<ViewerItem>, startIndex: Int) {
        if (items.isEmpty()) return
        _state.update {
            it.copy(
                viewer = ViewerLaunchState(
                    items = items,
                    startIndex = startIndex.coerceIn(0, items.lastIndex),
                    fromStudio = false,
                ),
            )
        }
    }

    fun openStudioViewer(creationId: String, pageIndex: Int = 0) {
        val creations = _state.value.studioCreations
        val base = _state.value.activeBaseUrl
        val items = mutableListOf<ViewerItem>()
        var targetIndex = 0
        for (c in creations) {
            for ((idx, page) in c.pages.withIndex()) {
                if (page.imageUrl.isBlank()) continue
                if (c.id == creationId && idx == pageIndex) {
                    targetIndex = items.size
                }
                val orig = api.resolveUrl(base, page.imageUrl)
                val thumb = api.resolveCardThumbUrl(base, page.imageUrl)
                val pageSubtitle = buildString {
                    if (c.pages.size > 1) append("Page ${page.pageNum} of ${c.pages.size}")
                    if (page.generator.isNotBlank()) {
                        if (isNotEmpty()) append(" · ")
                        append(page.generator)
                    } else if (c.imageModels.isNotEmpty()) {
                        if (isNotEmpty()) append(" · ")
                        append(c.imageModels.joinToString(", "))
                    }
                }
                items.add(
                    ViewerItem(
                        id = "studio:${c.id}:$idx",
                        groupId = c.id,
                        imageUrl = orig,
                        thumbUrl = thumb,
                        title = c.title.ifBlank { page.title.ifBlank { c.id } },
                        subtitle = pageSubtitle,
                        prompt = page.prompt.ifBlank { c.sourcePrompt },
                        creator = c.authorModel,
                        createdAtLabel = c.createdAtUtc.take(16).replace('T', ' '),
                        sizeLabel = if (page.width != null && page.height != null) "${page.width}×${page.height}" else "",
                        studioCreationId = c.id,
                        studioPageIndex = idx,
                    ),
                )
            }
        }
        if (items.isEmpty()) return
        _state.update {
            it.copy(
                viewer = ViewerLaunchState(
                    items = items,
                    startIndex = targetIndex.coerceIn(0, items.lastIndex),
                    fromStudio = true,
                ),
            )
        }
        // Automatically mark seen if currently unread.
        val creation = creations.firstOrNull { it.id == creationId }
        if (creation != null && creation.seenAtUtc.isNullOrBlank()) {
            markStudioSeen(creationId)
        }
    }

    fun closeViewer() = _state.update { it.copy(viewer = null) }

    fun saveImageToDevice(item: ViewerItem) {
        val snap = _state.value
        viewModelScope.launch {
            try {
                val (bytes, mime) = api.downloadBytes(item.imageUrl, snap.micIdentity)
                val savedName = MediaSaver.saveImageToGallery(app, bytes, mime, item.title)
                showSnack("Saved $savedName to Pictures/MIIC.")
            } catch (ex: Exception) {
                showSnack("Save failed: ${ex.message}")
            }
        }
    }

    fun shareImageToAndroid(item: ViewerItem, onIntentReady: (Intent) -> Unit) {
        val snap = _state.value
        viewModelScope.launch {
            try {
                val (bytes, mime) = api.downloadBytes(item.imageUrl, snap.micIdentity)
                val intent = MediaSaver.buildShareIntent(app, bytes, mime, item.title)
                onIntentReady(Intent.createChooser(intent, "Share image"))
            } catch (ex: Exception) {
                showSnack("Share failed: ${ex.message}")
            }
        }
    }

    // ---------- AI Art Studio ----------

    fun setStudioFilter(filter: String) {
        if (_state.value.studioFilter == filter && _state.value.studioCreations.isNotEmpty()) return
        _state.update { it.copy(studioFilter = filter) }
        loadStudio(reset = true)
    }

    fun loadStudio(reset: Boolean) {
        val snap = _state.value
        if (!snap.hasStudio || snap.activeBaseUrl.isEmpty()) return
        val before = if (reset) null else snap.studioCreations.lastOrNull()?.createdAtUtc
        if (!reset && (before.isNullOrBlank() || snap.studioLoadingMore)) return
        viewModelScope.launch {
            _state.update {
                if (reset) it.copy(studioLoading = true) else it.copy(studioLoadingMore = true)
            }
            try {
                val pageSize = 25
                val resp = api.fetchStudioCreations(
                    baseUrl = snap.activeBaseUrl,
                    identity = snap.micIdentity,
                    filter = _state.value.studioFilter,
                    limit = pageSize,
                    before = before,
                )
                _state.update { cur ->
                    val merged = if (reset) {
                        resp.creations
                    } else {
                        val existingIds = cur.studioCreations.map { it.id }.toSet()
                        cur.studioCreations + resp.creations.filterNot { it.id in existingIds }
                    }
                    cur.copy(
                        studioLoading = false,
                        studioLoadingMore = false,
                        studioCreations = merged,
                        studioIdeas = resp.ideas,
                        studioUnreadCount = resp.unreadCount,
                        studioTotalCount = resp.totalCount,
                        studioLovedCount = resp.lovedCount,
                        studioHasMore = resp.creations.size >= pageSize,
                    )
                }
            } catch (ex: Exception) {
                _state.update {
                    it.copy(
                        studioLoading = false,
                        studioLoadingMore = false,
                        bannerError = "Studio load failed: ${ex.message}",
                    )
                }
            }
        }
    }

    fun markStudioSeen(creationId: String) {
        val snap = _state.value
        viewModelScope.launch {
            runCatching { api.markStudioSeen(snap.activeBaseUrl, snap.micIdentity, creationId) }
                .onSuccess { resp ->
                    _state.update { cur ->
                        cur.copy(
                            studioUnreadCount = resp.unreadCount,
                            studioCreations = cur.studioCreations.map { c ->
                                if (c.id == creationId) c.copy(seenAtUtc = resp.seenAtUtc ?: "seen") else c
                            },
                        )
                    }
                }
        }
    }

    fun setStudioRating(creationId: String, rating: String) {
        val snap = _state.value
        val existing = snap.studioCreations.firstOrNull { it.id == creationId }?.rating.orEmpty()
        val nextRating = if (existing == rating) "" else rating
        viewModelScope.launch {
            try {
                val resp = api.setStudioRating(snap.activeBaseUrl, snap.micIdentity, creationId, nextRating)
                _state.update { cur ->
                    val deltaLoved = when {
                        existing != "love" && resp.rating == "love" -> 1
                        existing == "love" && resp.rating != "love" -> -1
                        else -> 0
                    }
                    cur.copy(
                        studioUnreadCount = resp.unreadCount,
                        studioLovedCount = (cur.studioLovedCount + deltaLoved).coerceAtLeast(0),
                        studioCreations = cur.studioCreations.map { c ->
                            if (c.id == creationId) c.copy(rating = resp.rating, ratingUpdatedAtUtc = resp.ratingUpdatedAtUtc)
                            else c
                        },
                    )
                }
            } catch (ex: Exception) {
                showSnack("Rating failed: ${ex.message}")
            }
        }
    }

    fun submitStudioReply(creationId: String, text: String) {
        val clean = text.trim()
        if (clean.isEmpty()) return
        val snap = _state.value
        viewModelScope.launch {
            try {
                val resp = api.postStudioReply(snap.activeBaseUrl, snap.micIdentity, creationId, clean)
                val added = resp.reply
                if (added != null) {
                    _state.update { cur ->
                        cur.copy(
                            studioUnreadCount = resp.unreadCount,
                            studioCreations = cur.studioCreations.map { c ->
                                if (c.id == creationId) c.copy(replies = c.replies + added) else c
                            },
                        )
                    }
                    showSnack("Reply saved.")
                }
            } catch (ex: Exception) {
                showSnack("Reply failed: ${ex.message}")
            }
        }
    }

    fun submitStudioIdea(text: String) {
        val clean = text.trim()
        if (clean.isEmpty()) return
        val snap = _state.value
        viewModelScope.launch {
            try {
                val resp = api.postStudioIdea(snap.activeBaseUrl, snap.micIdentity, clean)
                val added = resp.idea
                if (added != null) {
                    _state.update { it.copy(studioIdeas = listOf(added) + it.studioIdeas) }
                    showSnack("Idea queued for AI Art Studio.")
                }
            } catch (ex: Exception) {
                showSnack("Could not queue idea: ${ex.message}")
            }
        }
    }

    fun startStudioRegenerate(creationId: String, payload: StudioRegenerateRequestDto) {
        val snap = _state.value
        studioRegenPollJob?.cancel()
        studioRegenPollJob = viewModelScope.launch {
            try {
                val started = api.startStudioRegenerate(snap.activeBaseUrl, snap.micIdentity, creationId, payload)
                _state.update {
                    it.copy(
                        studioRegenRun = StudioRegenRunState(
                            creationId = creationId,
                            jobId = started.jobId,
                            status = "running",
                            stageDetail = started.stageDetail.ifBlank { "Generating..." },
                        ),
                    )
                }
                while (true) {
                    delay(1800L)
                    val polled = api.pollStudioRegenerate(snap.activeBaseUrl, snap.micIdentity, creationId, started.jobId)
                    _state.update { cur ->
                        var list = cur.studioCreations
                        polled.creation?.let { updated ->
                            list = list.map { if (it.id == updated.id) updated else it }
                        }
                        polled.regeneratedCreation?.let { added ->
                            if (list.none { it.id == added.id }) {
                                list = listOf(added) + list
                            }
                        }
                        cur.copy(
                            studioCreations = list,
                            studioRegenRun = StudioRegenRunState(
                                creationId = creationId,
                                jobId = started.jobId,
                                status = polled.status,
                                stageDetail = polled.stageDetail.ifBlank {
                                    if (polled.status == "succeeded") "Regeneration complete." else "Generating..."
                                },
                                error = polled.error,
                            ),
                        )
                    }
                    if (polled.status != "running") {
                        if (polled.status == "succeeded") {
                            showSnack("Regeneration complete.")
                        }
                        break
                    }
                }
            } catch (ex: Exception) {
                if (ex is CancellationException) throw ex
                _state.update {
                    it.copy(
                        studioRegenRun = StudioRegenRunState(
                            creationId = creationId,
                            jobId = "",
                            status = "failed",
                            error = ex.message ?: "Regeneration failed.",
                        ),
                    )
                }
            }
        }
    }

    fun clearStudioRegenStatus() = _state.update { it.copy(studioRegenRun = null) }

    fun startStudioFeedback(creationId: String, payload: StudioFeedbackRequestDto) {
        val snap = _state.value
        studioFeedbackPollJob?.cancel()
        studioFeedbackPollJob = viewModelScope.launch {
            try {
                val started = api.startStudioFeedback(snap.activeBaseUrl, snap.micIdentity, creationId, payload)
                _state.update {
                    it.copy(
                        studioFeedbackRun = StudioFeedbackRunState(
                            creationId = creationId,
                            feedbackJobId = started.feedbackJobId,
                            status = "running",
                            stageDetail = started.stageDetail.ifBlank { "Running reviewers..." },
                        ),
                    )
                }
                while (true) {
                    delay(2000L)
                    val polled = api.pollStudioFeedback(snap.activeBaseUrl, snap.micIdentity, creationId, started.feedbackJobId)
                    _state.update { cur ->
                        var list = cur.studioCreations
                        polled.creation?.let { updated ->
                            list = list.map { if (it.id == updated.id) updated else it }
                        }
                        cur.copy(
                            studioCreations = list,
                            studioFeedbackRun = StudioFeedbackRunState(
                                creationId = creationId,
                                feedbackJobId = started.feedbackJobId,
                                status = polled.status,
                                stageDetail = polled.stageDetail.ifBlank { "Done." },
                                error = polled.error,
                            ),
                        )
                    }
                    if (polled.status != "running") {
                        if (polled.status == "succeeded") {
                            showSnack("Feedback & revision saved.")
                        }
                        break
                    }
                }
            } catch (ex: Exception) {
                if (ex is CancellationException) throw ex
                _state.update {
                    it.copy(
                        studioFeedbackRun = StudioFeedbackRunState(
                            creationId = creationId,
                            feedbackJobId = "",
                            status = "failed",
                            error = ex.message ?: "Feedback failed.",
                        ),
                    )
                }
            }
        }
    }

    fun clearStudioFeedbackStatus() = _state.update { it.copy(studioFeedbackRun = null) }

    fun sendStudioPromptToComposer(promptText: String) {
        replacePromptWithUndo("Undo Studio load", promptText)
        _state.update { it.copy(activeTab = MainTab.COMPOSE, stage1Mode = Stage1Mode.DIRECT, viewer = null) }
        showSnack("Loaded Studio prompt into composer.")
    }

    private fun persistCurrentDrafts() {
        val snap = _state.value
        val envId = snap.activeEnv?.id ?: return
        prefs.saveDraftPrompt(envId, snap.prompt)
        prefs.saveSelectedGenerators(envId, snap.selectedGenerators)
        prefs.saveShape(envId, snap.shape)
        prefs.saveDetail(envId, snap.detail)
    }

    companion object {
        fun favoriteImageKey(jobId: String, generator: String, imageIndex: Int): String =
            "$jobId|$generator|$imageIndex"
    }
}

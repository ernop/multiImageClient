package com.fuseki.miic

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AutoAwesome
import androidx.compose.material.icons.filled.Create
import androidx.compose.material.icons.filled.GridView
import androidx.compose.material.icons.filled.Tune
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.fuseki.miic.model.StudioCreationDto
import com.fuseki.miic.state.MainTab
import com.fuseki.miic.state.MiicViewModel
import com.fuseki.miic.ui.components.ErrorBanner
import com.fuseki.miic.ui.components.FullscreenViewer
import com.fuseki.miic.ui.components.MiicTopBar
import com.fuseki.miic.ui.components.VibecodersShareDialog
import com.fuseki.miic.ui.screens.*
import com.fuseki.miic.ui.theme.LocalMiicColors
import com.fuseki.miic.ui.theme.MiicTheme

class MainActivity : ComponentActivity() {
    private val viewModel: MiicViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        viewModel.handleIncomingIntent(intent)

        setContent {
            val state by viewModel.state.collectAsStateWithLifecycle()

            LifecycleEventEffect(Lifecycle.Event.ON_START) {
                viewModel.setForegroundActive(true)
            }
            LifecycleEventEffect(Lifecycle.Event.ON_STOP) {
                viewModel.setForegroundActive(false)
            }

            MiicTheme(darkMode = state.darkMode) {
                MiicRoot(
                    viewModel = viewModel,
                    onStartActivity = { intentToStart -> startActivity(intentToStart) },
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        viewModel.handleIncomingIntent(intent)
    }
}

@Composable
private fun MiicRoot(
    viewModel: MiicViewModel,
    onStartActivity: (Intent) -> Unit,
) {
    val state by viewModel.state.collectAsStateWithLifecycle()
    val c = LocalMiicColors.current
    val snackbarHostState = remember { SnackbarHostState() }

    var regenTarget by remember { mutableStateOf<Pair<StudioCreationDto, Int>?>(null) }
    var feedbackTarget by remember { mutableStateOf<StudioCreationDto?>(null) }

    LaunchedEffect(state.snackMessage) {
        if (state.snackMessage.isNotBlank()) {
            snackbarHostState.showSnackbar(
                message = state.snackMessage,
                duration = SnackbarDuration.Short,
            )
            viewModel.clearSnack()
        }
    }

    Box(modifier = Modifier.fillMaxSize().background(c.paper)) {
        when {
            state.booting -> {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Column(
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        CircularProgressIndicator()
                        Text("Connecting...", color = c.ink, fontSize = 14.sp)
                    }
                }
            }
            !state.authenticated -> {
                LoginScreen(
                    defaultUrl = state.loginUrlInput,
                    busy = state.loginBusy,
                    error = state.loginError,
                    onDismissError = viewModel::clearLoginError,
                    onSignInWithLink = viewModel::signInWithLink,
                    onSignInWithPassword = viewModel::signInWithPassword,
                )
            }
            else -> {
                Scaffold(
                    containerColor = c.paper,
                    snackbarHost = { SnackbarHost(snackbarHostState) },
                    topBar = {
                        MiicTopBar(
                            environments = state.environments,
                            activeEnv = state.activeEnv,
                            runningJobCount = state.runningJobCount,
                            darkMode = state.darkMode,
                            onSwitchEnv = viewModel::switchEnvironment,
                            onRefresh = viewModel::refreshNow,
                            onToggleDarkMode = viewModel::toggleDarkMode,
                        )
                    },
                    bottomBar = {
                        NavigationBar(
                            containerColor = c.card,
                            tonalElevation = 0.dp,
                        ) {
                            NavigationBarItem(
                                selected = state.activeTab == MainTab.COMPOSE,
                                onClick = { viewModel.selectTab(MainTab.COMPOSE) },
                                icon = { Icon(Icons.Filled.Create, contentDescription = "Compose") },
                                label = { Text("Compose", fontSize = 12.sp, fontWeight = FontWeight.Medium) },
                            )
                            NavigationBarItem(
                                selected = state.activeTab == MainTab.FEED,
                                onClick = { viewModel.selectTab(MainTab.FEED) },
                                icon = {
                                    BadgedBox(
                                        badge = {
                                            if (state.runningJobCount > 0) {
                                                Badge { Text("${state.runningJobCount}") }
                                            }
                                        },
                                    ) {
                                        Icon(Icons.Filled.GridView, contentDescription = "Feed")
                                    }
                                },
                                label = { Text("Feed", fontSize = 12.sp, fontWeight = FontWeight.Medium) },
                            )
                            if (state.hasStudio) {
                                NavigationBarItem(
                                    selected = state.activeTab == MainTab.STUDIO,
                                    onClick = { viewModel.selectTab(MainTab.STUDIO) },
                                    icon = {
                                        BadgedBox(
                                            badge = {
                                                if (state.studioUnreadCount > 0) {
                                                    Badge {
                                                        Text(
                                                            if (state.studioUnreadCount > 99) "99+" else "${state.studioUnreadCount}",
                                                        )
                                                    }
                                                }
                                            },
                                        ) {
                                            Icon(Icons.Filled.AutoAwesome, contentDescription = "Studio")
                                        }
                                    },
                                    label = { Text("Studio", fontSize = 12.sp, fontWeight = FontWeight.Medium) },
                                )
                            }
                            NavigationBarItem(
                                selected = state.activeTab == MainTab.MORE,
                                onClick = { viewModel.selectTab(MainTab.MORE) },
                                icon = { Icon(Icons.Filled.Tune, contentDescription = "More") },
                                label = { Text("More", fontSize = 12.sp, fontWeight = FontWeight.Medium) },
                            )
                        }
                    },
                ) { padding ->
                    Column(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(padding),
                    ) {
                        if (state.bannerError.isNotBlank()) {
                            ErrorBanner(
                                message = state.bannerError,
                                onDismiss = viewModel::clearBannerError,
                                actionLabel = "Retry",
                                onAction = viewModel::refreshNow,
                                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                            )
                        }

                        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
                            when (state.activeTab) {
                                MainTab.COMPOSE -> ComposeScreen(
                                    state = state,
                                    api = viewModel.api,
                                    onSetPrompt = viewModel::setPrompt,
                                    onReplacePromptWithUndo = viewModel::replacePromptWithUndo,
                                    onUndoPrompt = viewModel::undoPromptAction,
                                    onInsertFanout = viewModel::insertFanoutTemplate,
                                    onInsertCharacter = viewModel::insertCharacterTag,
                                    onAttachUris = { uris -> viewModel.attachImageUris(uris) },
                                    onRemoveAttachment = viewModel::removeAttachment,
                                    onClearAttachments = viewModel::clearAttachments,
                                    onLoadInputLibrary = viewModel::loadInputLibrary,
                                    onAttachFromUrl = viewModel::attachFromUrl,
                                    onSetStage1Mode = viewModel::setStage1Mode,
                                    onToggleGenerator = viewModel::toggleGenerator,
                                    onApplyGeneratorGroup = viewModel::applyGeneratorGroup,
                                    onSetGeneratorFilterGroup = viewModel::setGeneratorFilterGroup,
                                    onToggleDescribeGenerator = viewModel::toggleDescribeGenerator,
                                    onSetShape = viewModel::setShape,
                                    onSetCustomRatio = viewModel::setCustomRatio,
                                    onSetDetail = viewModel::setDetail,
                                    onSetImageCount = viewModel::setImageCount,
                                    onSetRewriteModel = viewModel::setRewriteModel,
                                    onSetRewriteInstruction = viewModel::setRewriteInstruction,
                                    onSetRewriteVisualMode = viewModel::setRewriteVisualMode,
                                    onSetRewriteVisualRounds = viewModel::setRewriteVisualRounds,
                                    onStartRewrite = viewModel::startRewriteRun,
                                    onApplyRewrite = viewModel::applyRewriteToComposer,
                                    onRenderRewrite = viewModel::renderActiveRewrite,
                                    onSetSplitModel = viewModel::setSplitModel,
                                    onSetSplitInstruction = viewModel::setSplitInstruction,
                                    onSetSplitStyleNote = viewModel::setSplitStyleNote,
                                    onUpdateSplitPart = viewModel::updateSplitPartPrompt,
                                    onStartSplit = viewModel::startSplitRun,
                                    onRenderSplit = viewModel::renderActiveSplit,
                                    onCancelStage1 = viewModel::cancelActiveStage1,
                                    onSubmitDirect = { viewModel.submitDirectOrDescribe() },
                                    onClearSubmitError = viewModel::clearSubmitError,
                                )
                                MainTab.FEED -> FeedScreen(
                                    state = state,
                                    api = viewModel.api,
                                    onSetFeedFilter = viewModel::setFeedFilter,
                                    onSetCreatorFilter = viewModel::setCreatorFilter,
                                    onToggleArchiveDay = viewModel::toggleArchiveDay,
                                    onOpenViewer = viewModel::openFeedViewer,
                                    onSetActiveJob = viewModel::setActivePromptFromJob,
                                    onTogglePromptFavorite = viewModel::togglePromptFavorite,
                                    onDeletePrompt = { jid -> viewModel.hidePromptOrImage("prompt", jid) },
                                    onAttachInputUrl = viewModel::attachFromUrl,
                                )
                                MainTab.STUDIO -> StudioScreen(
                                    state = state,
                                    api = viewModel.api,
                                    onSetFilter = viewModel::setStudioFilter,
                                    onLoadMore = { viewModel.loadStudio(reset = false) },
                                    onOpenViewer = viewModel::openStudioViewer,
                                    onMarkSeen = viewModel::markStudioSeen,
                                    onRate = viewModel::setStudioRating,
                                    onSubmitReply = viewModel::submitStudioReply,
                                    onSubmitIdea = viewModel::submitStudioIdea,
                                    onOpenPromptInComposer = viewModel::sendStudioPromptToComposer,
                                    onOpenRegenDialog = { cDto, pageIdx -> regenTarget = cDto to pageIdx },
                                    onOpenFeedbackDialog = { cDto -> feedbackTarget = cDto },
                                    onClearRegenStatus = viewModel::clearStudioRegenStatus,
                                    onClearFeedbackStatus = viewModel::clearStudioFeedbackStatus,
                                )
                                MainTab.MORE -> MoreScreen(
                                    state = state,
                                    api = viewModel.api,
                                    onSwitchEnv = viewModel::switchEnvironment,
                                    onAddCustomEnv = viewModel::addCustomEnvironment,
                                    onRemoveCustomEnv = viewModel::removeCustomEnvironment,
                                    onInsertCharacter = { ch ->
                                        viewModel.insertCharacterTag(ch)
                                        viewModel.selectTab(MainTab.COMPOSE)
                                    },
                                    onAttachInputUrl = viewModel::attachFromUrl,
                                    onToggleDarkMode = viewModel::toggleDarkMode,
                                    onSignOut = viewModel::signOut,
                                )
                            }
                        }
                    }
                }
            }
        }

        // Edge-to-edge native fullscreen viewer overlay
        state.viewer?.let { launch ->
            FullscreenViewer(
                launch = launch,
                state = state,
                onClose = viewModel::closeViewer,
                onToggleFavorite = viewModel::toggleImageFavorite,
                onSetActivePrompt = { promptText ->
                    viewModel.sendStudioPromptToComposer(promptText)
                },
                onUseAsInput = viewModel::attachFromUrl,
                onPrepareVibecoders = viewModel::prepareVibecodersShare,
                onSaveImage = viewModel::saveImageToDevice,
                onShareImage = { item ->
                    viewModel.shareImageToAndroid(item, onStartActivity)
                },
                onDeleteImage = { jid, gen, idx ->
                    viewModel.hidePromptOrImage("image", jid, gen, idx)
                },
                onStudioMarkSeen = viewModel::markStudioSeen,
                onStudioRate = viewModel::setStudioRating,
                onStudioOpenRegen = { cDto, pIdx -> regenTarget = cDto to pIdx },
                onStudioOpenFeedback = { cDto -> feedbackTarget = cDto },
            )
        }

        // Vibecoders Discord share preview & confirmation dialog
        state.vibecodersPrepare?.let { prepared ->
            VibecodersShareDialog(
                prepared = prepared,
                baseUrl = state.activeBaseUrl,
                api = viewModel.api,
                busy = state.vibecodersBusy,
                onDismiss = viewModel::dismissVibecodersShare,
                onConfirm = viewModel::confirmVibecodersShare,
            )
        }

        // Studio inline Regenerate dialog
        regenTarget?.let { (creation, pageIdx) ->
            StudioRegenerateDialog(
                creation = creation,
                pageIndex = pageIdx,
                config = state.config,
                onDismiss = { regenTarget = null },
                onSubmit = { req ->
                    regenTarget = null
                    viewModel.startStudioRegenerate(creation.id, req)
                },
            )
        }

        // Studio Feedback & revise dialog
        feedbackTarget?.let { creation ->
            StudioFeedbackDialog(
                creation = creation,
                config = state.config,
                onDismiss = { feedbackTarget = null },
                onSubmit = { req ->
                    feedbackTarget = null
                    viewModel.startStudioFeedback(creation.id, req)
                },
            )
        }
    }
}

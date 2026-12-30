package com.fuseki.miic.ui.components

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.SingletonImageLoader
import coil3.compose.AsyncImage
import coil3.compose.AsyncImagePainter
import coil3.request.ImageRequest
import com.fuseki.miic.model.StudioCreationDto
import com.fuseki.miic.model.ViewerItem
import com.fuseki.miic.state.MiicViewModel
import com.fuseki.miic.state.UiState
import com.fuseki.miic.state.ViewerLaunchState
import com.fuseki.miic.ui.theme.LocalMiicColors

/**
 * Native edge-to-edge solid #000000 fullscreen viewer for both Feed/Archive and AI Art Studio.
 * - Swipe left/right steps through items via HorizontalPager.
 * - Pinch zoom (1x..6x), double-tap zoom (1x <-> 2.5x), pan while zoomed.
 * - Single tap toggles subtle top-right frosted controls (Details + Close).
 * - Atomic preview-first presentation: shows card thumbnail immediately until full-res decodes.
 */
@Composable
fun FullscreenViewer(
    launch: ViewerLaunchState,
    state: UiState,
    onClose: () -> Unit,
    onToggleFavorite: (jobId: String, gen: String, idx: Int) -> Unit,
    onSetActivePrompt: (String) -> Unit,
    onUseAsInput: (url: String, label: String) -> Unit,
    onPrepareVibecoders: (jobId: String, gen: String, idx: Int) -> Unit,
    onSaveImage: (ViewerItem) -> Unit,
    onShareImage: (ViewerItem) -> Unit,
    onDeleteImage: (jobId: String, gen: String, idx: Int) -> Unit,
    onStudioMarkSeen: (String) -> Unit,
    onStudioRate: (String, String) -> Unit,
    onStudioOpenRegen: (StudioCreationDto, Int) -> Unit,
    onStudioOpenFeedback: (StudioCreationDto) -> Unit,
) {
    val context = LocalContext.current
    val clipboard = LocalClipboardManager.current
    val pagerState = rememberPagerState(
        initialPage = launch.startIndex.coerceIn(0, (launch.items.size - 1).coerceAtLeast(0)),
        pageCount = { launch.items.size },
    )
    var chromeVisible by remember { mutableStateOf(true) }
    var showDetails by remember {
        mutableStateOf(launch.items.getOrNull(launch.startIndex)?.resultKind == "text")
    }
    var currentZoomed by remember { mutableStateOf(false) }
    var showDeleteConfirm by remember { mutableStateOf(false) }

    val currentItem = launch.items.getOrNull(pagerState.currentPage)

    // Preload immediate neighbors into Coil cache for instant swipe stepping.
    LaunchedEffect(pagerState.currentPage, launch.items) {
        val loader = SingletonImageLoader.get(context)
        val targets = listOf(pagerState.currentPage - 1, pagerState.currentPage + 1)
            .filter { it in launch.items.indices }
        for (idx in targets) {
            val url = launch.items[idx].imageUrl
            if (url.isNotBlank()) {
                loader.enqueue(ImageRequest.Builder(context).data(url).build())
            }
        }
        // Auto-mark Studio creation seen as you swipe into it.
        val cid = currentItem?.studioCreationId
        if (!cid.isNullOrBlank()) {
            val creation = state.studioCreations.firstOrNull { it.id == cid }
            if (creation != null && creation.seenAtUtc.isNullOrBlank()) {
                onStudioMarkSeen(cid)
            }
        }
    }

    BackHandler {
        if (showDetails) {
            showDetails = false
        } else {
            onClose()
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black),
    ) {
        HorizontalPager(
            state = pagerState,
            userScrollEnabled = !currentZoomed && !showDetails,
            modifier = Modifier.fillMaxSize(),
        ) { page ->
            val item = launch.items[page]
            if (item.resultKind == "text") {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .statusBarsPadding()
                        .navigationBarsPadding()
                        .padding(16.dp)
                        .verticalScroll(rememberScrollState()),
                ) {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(item.title, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                        Text(item.textContent, color = Color.White, fontSize = 14.sp, lineHeight = 20.sp)
                    }
                }
            } else {
                ZoomableStageImage(
                    item = item,
                    onZoomedChanged = { z ->
                        if (page == pagerState.currentPage) currentZoomed = z
                    },
                    onSingleTap = {
                        if (showDetails) showDetails = false
                        else chromeVisible = !chromeVisible
                    },
                )
            }
        }

        // Subtle top-right frosted controls (matches mobile fullscreen web viewer contract)
        if (chromeVisible && !showDetails) {
            Row(
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .statusBarsPadding()
                    .padding(top = 10.dp, end = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                FrostedGlassButton(
                    label = "details",
                    onClick = { showDetails = true },
                )
                FrostedGlassButton(
                    label = "×",
                    onClick = onClose,
                )
            }
        }

        // Details drawer / overlay panel
        if (showDetails && currentItem != null) {
            ViewerDetailsPanel(
                item = currentItem,
                positionText = "${pagerState.currentPage + 1} / ${launch.items.size}",
                state = state,
                onEnterFullscreen = { showDetails = false },
                onCloseViewer = onClose,
                onCopyPrompt = {
                    clipboard.setText(AnnotatedString(currentItem.prompt))
                },
                onSetActivePrompt = { onSetActivePrompt(currentItem.prompt) },
                onUseAsInput = { onUseAsInput(currentItem.imageUrl, currentItem.title) },
                onToggleFavorite = {
                    val jid = currentItem.jobId
                    val gen = currentItem.generatorKey
                    val idx = currentItem.imageIndex
                    if (jid != null && gen != null && idx != null) {
                        onToggleFavorite(jid, gen, idx)
                    }
                },
                onPrepareVibecoders = {
                    val jid = currentItem.jobId
                    val gen = currentItem.generatorKey
                    val idx = currentItem.imageIndex
                    if (jid != null && gen != null && idx != null) {
                        onPrepareVibecoders(jid, gen, idx)
                    }
                },
                onSaveImage = { onSaveImage(currentItem) },
                onShareImage = { onShareImage(currentItem) },
                onRequestDelete = { showDeleteConfirm = true },
                onStudioRate = onStudioRate,
                onStudioOpenRegen = onStudioOpenRegen,
                onStudioOpenFeedback = onStudioOpenFeedback,
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .fillMaxWidth()
                    .fillMaxHeight(0.58f),
            )
        }
    }

    if (showDeleteConfirm && currentItem?.jobId != null && currentItem.generatorKey != null && currentItem.imageIndex != null) {
        AlertDialog(
            onDismissRequest = { showDeleteConfirm = false },
            title = { Text("Delete this image?") },
            text = { Text("This hides and deletes this generated image on the server.") },
            confirmButton = {
                Button(
                    onClick = {
                        showDeleteConfirm = false
                        onDeleteImage(currentItem.jobId, currentItem.generatorKey, currentItem.imageIndex)
                    },
                ) { Text("Delete") }
            },
            dismissButton = {
                TextButton(onClick = { showDeleteConfirm = false }) { Text("Cancel") }
            },
        )
    }
}

@Composable
private fun FrostedGlassButton(
    label: String,
    onClick: () -> Unit,
) {
    Surface(
        color = Color.Black.copy(alpha = 0.62f),
        shape = RoundedCornerShape(8.dp),
        border = BorderStroke(1.dp, Color.White.copy(alpha = 0.35f)),
        modifier = Modifier.clickable(onClick = onClick),
    ) {
        Text(
            text = label,
            color = Color.White,
            fontSize = 14.sp,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
        )
    }
}

@Composable
private fun ZoomableStageImage(
    item: ViewerItem,
    onZoomedChanged: (Boolean) -> Unit,
    onSingleTap: () -> Unit,
) {
    var scale by remember(item.id) { mutableFloatStateOf(1f) }
    var offset by remember(item.id) { mutableStateOf(Offset.Zero) }
    var fullLoaded by remember(item.id) { mutableStateOf(false) }
    var loadError by remember(item.id) { mutableStateOf<String?>(null) }
    var retryNonce by remember(item.id) { mutableIntStateOf(0) }

    LaunchedEffect(scale) {
        onZoomedChanged(scale > 1.05f)
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .pointerInput(item.id) {
                detectTapGestures(
                    onTap = { onSingleTap() },
                    onDoubleTap = {
                        if (scale > 1.1f) {
                            scale = 1f
                            offset = Offset.Zero
                        } else {
                            scale = 2.5f
                        }
                    },
                )
            }
            .pointerInput(item.id) {
                awaitEachGesture {
                    awaitFirstDown(requireUnconsumed = false)
                    do {
                        val event = awaitPointerEvent()
                        val pointerCount = event.changes.count { it.pressed }
                        if (pointerCount >= 2 || scale > 1.05f) {
                            val zoomChange = event.calculateZoom()
                            val panChange = event.calculatePan()
                            val nextScale = (scale * zoomChange).coerceIn(1f, 6f)
                            scale = nextScale
                            offset = if (nextScale <= 1.02f) {
                                Offset.Zero
                            } else {
                                Offset(offset.x + panChange.x, offset.y + panChange.y)
                            }
                            if (pointerCount >= 2 || scale > 1.05f) {
                                event.changes.forEach { if (it.positionChanged()) it.consume() }
                            }
                        }
                    } while (event.changes.any { it.pressed })
                }
            },
        contentAlignment = Alignment.Center,
    ) {
        val transformModifier = Modifier
            .fillMaxSize()
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
                translationX = offset.x
                translationY = offset.y
            }

        // Preview-first card thumbnail underneath while full resolution decodes
        if (!fullLoaded && item.thumbUrl.isNotBlank() && item.thumbUrl != item.imageUrl) {
            AsyncImage(
                model = item.thumbUrl,
                contentDescription = null,
                contentScale = ContentScale.Fit,
                modifier = transformModifier,
            )
        }

        val requestUrl = remember(item.imageUrl, retryNonce) {
            if (retryNonce == 0) item.imageUrl
            else if (item.imageUrl.contains('?')) "${item.imageUrl}&_r=$retryNonce" else "${item.imageUrl}?_r=$retryNonce"
        }

        AsyncImage(
            model = requestUrl,
            contentDescription = item.title,
            contentScale = ContentScale.Fit,
            onState = { st ->
                when (st) {
                    is AsyncImagePainter.State.Success -> {
                        fullLoaded = true
                        loadError = null
                    }
                    is AsyncImagePainter.State.Error -> {
                        loadError = st.result.throwable.message ?: "Image failed to load."
                    }
                    else -> Unit
                }
            },
            modifier = transformModifier,
        )

        if (!fullLoaded && loadError == null) {
            Surface(
                color = Color.Black.copy(alpha = 0.65f),
                shape = RoundedCornerShape(6.dp),
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .statusBarsPadding()
                    .padding(12.dp),
            ) {
                Text(
                    text = "loading full res...",
                    color = Color.White,
                    fontSize = 12.sp,
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp),
                )
            }
        }

        if (loadError != null) {
            Surface(
                color = Color(0xFF451414),
                shape = RoundedCornerShape(10.dp),
                border = BorderStroke(1.dp, Color(0xFFFCA5A5)),
                modifier = Modifier.padding(20.dp),
            ) {
                Column(
                    modifier = Modifier.padding(14.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(loadError!!, color = Color.White, fontSize = 13.sp)
                    Button(onClick = {
                        loadError = null
                        retryNonce += 1
                    }) { Text("Retry") }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ViewerDetailsPanel(
    item: ViewerItem,
    positionText: String,
    state: UiState,
    onEnterFullscreen: () -> Unit,
    onCloseViewer: () -> Unit,
    onCopyPrompt: () -> Unit,
    onSetActivePrompt: () -> Unit,
    onUseAsInput: () -> Unit,
    onToggleFavorite: () -> Unit,
    onPrepareVibecoders: () -> Unit,
    onSaveImage: () -> Unit,
    onShareImage: () -> Unit,
    onRequestDelete: () -> Unit,
    onStudioRate: (String, String) -> Unit,
    onStudioOpenRegen: (StudioCreationDto, Int) -> Unit,
    onStudioOpenFeedback: (StudioCreationDto) -> Unit,
    modifier: Modifier = Modifier,
) {
    val c = LocalMiicColors.current
    val isFav = item.jobId != null && item.generatorKey != null && item.imageIndex != null &&
        MiicViewModel.favoriteImageKey(item.jobId, item.generatorKey, item.imageIndex) in state.favoriteImageKeys
    val isSharedToDiscord = item.jobId != null && item.generatorKey != null && item.imageIndex != null &&
        MiicViewModel.favoriteImageKey(item.jobId, item.generatorKey, item.imageIndex) in state.vibecodersSentKeys
    val studioCreation = item.studioCreationId?.let { id -> state.studioCreations.firstOrNull { it.id == id } }

    Surface(
        color = c.card,
        shape = RoundedCornerShape(topStart = 14.dp, topEnd = 14.dp),
        border = BorderStroke(1.dp, c.border.copy(alpha = 0.5f)),
        modifier = modifier.navigationBarsPadding(),
    ) {
        Column(modifier = Modifier.fillMaxSize()) {
            // Sticky details header with position counter, fullscreen, and close
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(c.subtleSurface)
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = positionText,
                    color = c.ink,
                    fontWeight = FontWeight.Bold,
                    fontSize = 13.sp,
                )
                Text(
                    text = item.title,
                    color = c.ink,
                    fontWeight = FontWeight.SemiBold,
                    fontSize = 14.sp,
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                )
                CompactOutlineButton(label = "Fullscreen", onClick = onEnterFullscreen)
                CompactOutlineButton(label = "×", onClick = onCloseViewer)
            }
            HorizontalDivider(color = c.border.copy(alpha = 0.25f))

            Column(
                modifier = Modifier
                    .weight(1f)
                    .verticalScroll(rememberScrollState())
                    .padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                val metaParts = listOf(item.subtitle, item.sizeLabel, item.creator, item.createdAtLabel)
                    .filter { it.isNotBlank() }
                if (metaParts.isNotEmpty()) {
                    Text(
                        text = metaParts.joinToString(" · "),
                        color = c.ink,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                    )
                }

                // Studio actions if viewing a Studio item
                if (studioCreation != null) {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        CompactOutlineButton(
                            label = if (studioCreation.rating == "love") "♥ Loved" else "♡ Love",
                            accent = studioCreation.rating == "love",
                            onClick = { onStudioRate(studioCreation.id, "love") },
                        )
                        CompactOutlineButton(
                            label = if (studioCreation.rating == "meh") "Meh ✓" else "Meh",
                            accent = studioCreation.rating == "meh",
                            onClick = { onStudioRate(studioCreation.id, "meh") },
                        )
                        CompactOutlineButton(
                            label = "Regenerate",
                            onClick = {
                                onCloseViewer()
                                onStudioOpenRegen(studioCreation, item.studioPageIndex ?: 0)
                            },
                        )
                        CompactOutlineButton(
                            label = "Feedback & revise",
                            onClick = {
                                onCloseViewer()
                                onStudioOpenFeedback(studioCreation)
                            },
                        )
                    }
                }

                // Common media & composer actions
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    CompactOutlineButton(label = "Save", onClick = onSaveImage)
                    CompactOutlineButton(label = "Share", onClick = onShareImage)
                    if (item.prompt.isNotBlank()) {
                        CompactOutlineButton(label = "Copy prompt", onClick = onCopyPrompt)
                        CompactOutlineButton(label = "Use in composer", onClick = onSetActivePrompt)
                    }
                    if (!item.isVideo && item.imageUrl.isNotBlank()) {
                        CompactOutlineButton(label = "Use as input", onClick = onUseAsInput)
                    }
                    if (item.jobId != null && item.generatorKey != null && item.imageIndex != null) {
                        CompactOutlineButton(
                            label = if (isFav) "★ Favorited" else "☆ Favorite",
                            accent = isFav,
                            onClick = onToggleFavorite,
                        )
                        if (state.config?.vibecoders?.available == true && item.canHide && !isSharedToDiscord) {
                            CompactOutlineButton(
                                label = if (state.vibecodersBusy) "Preparing..." else "Send to Vibecoders",
                                enabled = !state.vibecodersBusy,
                                onClick = onPrepareVibecoders,
                            )
                        } else if (isSharedToDiscord) {
                            CompactOutlineButton(label = "Posted to Vibecoders", enabled = false, onClick = {})
                        }
                        if (item.canHide) {
                            CompactOutlineButton(label = "Delete", onClick = onRequestDelete)
                        }
                    }
                }

                if (studioCreation != null && studioCreation.studioNote.isNotBlank()) {
                    Text("Studio note", color = c.ink, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    Text(studioCreation.studioNote, color = c.ink, fontSize = 13.sp)
                }

                if (item.prompt.isNotBlank()) {
                    Text("Prompt", color = c.ink, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    Surface(
                        color = c.subtleSurface,
                        shape = RoundedCornerShape(8.dp),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(
                            text = item.prompt,
                            color = c.ink,
                            fontSize = 13.sp,
                            lineHeight = 19.sp,
                            modifier = Modifier.padding(10.dp),
                        )
                    }
                }
            }
        }
    }
}

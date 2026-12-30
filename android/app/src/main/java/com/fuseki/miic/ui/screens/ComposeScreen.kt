package com.fuseki.miic.ui.screens

import android.graphics.BitmapFactory
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.AddPhotoAlternate
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.PhotoLibrary
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import com.fuseki.miic.data.MiicApiClient
import com.fuseki.miic.model.GeneratorConfig
import com.fuseki.miic.model.PromptFanout
import com.fuseki.miic.state.AttachedImage
import com.fuseki.miic.state.Stage1Mode
import com.fuseki.miic.state.UiState
import com.fuseki.miic.ui.components.CompactOutlineButton
import com.fuseki.miic.ui.components.ErrorBanner
import com.fuseki.miic.ui.theme.LocalMiicColors

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun ComposeScreen(
    state: UiState,
    api: MiicApiClient,
    onSetPrompt: (String) -> Unit,
    onReplacePromptWithUndo: (String, String) -> Unit,
    onUndoPrompt: () -> Unit,
    onInsertFanout: () -> Unit,
    onInsertCharacter: (com.fuseki.miic.model.SubjectTagDto) -> Unit,
    onAttachUris: (List<android.net.Uri>) -> Unit,
    onRemoveAttachment: (String) -> Unit,
    onClearAttachments: () -> Unit,
    onLoadInputLibrary: () -> Unit,
    onAttachFromUrl: (String, String) -> Unit,
    onSetStage1Mode: (Stage1Mode) -> Unit,
    onToggleGenerator: (String) -> Unit,
    onApplyGeneratorGroup: (String) -> Unit,
    onSetGeneratorFilterGroup: (String) -> Unit,
    onToggleDescribeGenerator: (String) -> Unit,
    onSetShape: (String) -> Unit,
    onSetCustomRatio: (String) -> Unit,
    onSetDetail: (String) -> Unit,
    onSetImageCount: (Int) -> Unit,
    onSetRewriteModel: (String) -> Unit,
    onSetRewriteInstruction: (String) -> Unit,
    onSetRewriteVisualMode: (Boolean) -> Unit,
    onSetRewriteVisualRounds: (Int) -> Unit,
    onStartRewrite: () -> Unit,
    onApplyRewrite: () -> Unit,
    onRenderRewrite: () -> Unit,
    onSetSplitModel: (String) -> Unit,
    onSetSplitInstruction: (String) -> Unit,
    onSetSplitStyleNote: (String) -> Unit,
    onUpdateSplitPart: (Int, String) -> Unit,
    onStartSplit: () -> Unit,
    onRenderSplit: () -> Unit,
    onCancelStage1: (String) -> Unit,
    onSubmitDirect: () -> Unit,
    onClearSubmitError: () -> Unit,
) {
    val c = LocalMiicColors.current
    val clipboard = LocalClipboardManager.current
    val config = state.config
    val envCfg = state.envConfig
    val promptRewriteAllowed = envCfg?.promptRewrite != false

    var showFanoutPreview by remember { mutableStateOf(false) }
    var showLargeFanoutConfirm by remember { mutableStateOf(false) }
    var showInputLibraryDialog by remember { mutableStateOf(false) }
    var showCharactersSheet by remember { mutableStateOf(false) }

    val photoPicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.PickMultipleVisualMedia(maxItems = 10),
    ) { uris ->
        if (uris.isNotEmpty()) onAttachUris(uris)
    }

    val fanoutResult = remember(state.prompt, state.stage1Mode) {
        if (state.stage1Mode == Stage1Mode.DIRECT) PromptFanout.expand(state.prompt)
        else PromptFanout.ExpansionResult(ok = true, hasFanout = false, variants = listOf(state.prompt))
    }

    // Check per-generator prompt-length limits for selected image generators.
    val overLimitWarnings = remember(state.prompt, state.selectedGenerators, state.attachments.size, config) {
        val gens = config?.generators.orEmpty()
        val hasImg = state.attachments.isNotEmpty()
        val promptCodePoints = state.prompt.replace("\r\n", "\n").codePointCount(0, state.prompt.replace("\r\n", "\n").length)
        gens.filter { it.key in state.selectedGenerators }.mapNotNull { g ->
            val max = if (hasImg) g.maxImagePromptChars else g.maxPromptChars
            if (max != null && promptCodePoints > max) {
                "${g.label}: $promptCodePoints / $max chars"
            } else null
        }
    }

    Column(modifier = Modifier.fillMaxSize().background(c.paper)) {
        Column(
            modifier = Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 12.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            // Stage-1 mode bar
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                val modes = buildList {
                    add(Stage1Mode.DIRECT to "Direct")
                    if (promptRewriteAllowed) {
                        add(Stage1Mode.REWRITE to "Rewrite")
                        add(Stage1Mode.SPLIT to "Split")
                    }
                    add(Stage1Mode.DESCRIBE to "Describe")
                }
                for ((mode, label) in modes) {
                    CompactOutlineButton(
                        label = label,
                        accent = state.stage1Mode == mode,
                        onClick = { onSetStage1Mode(mode) },
                    )
                }
            }

            // Input image attachment strip
            AttachmentStrip(
                attachments = state.attachments,
                onPickPhotos = {
                    photoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
                },
                onOpenInputLibrary = {
                    onLoadInputLibrary()
                    showInputLibraryDialog = true
                },
                onRemove = onRemoveAttachment,
                onClearAll = onClearAttachments,
            )

            // Prompt input card + field-scoped direct buttons immediately beneath
            Surface(
                color = c.card,
                shape = RoundedCornerShape(10.dp),
                border = BorderStroke(1.dp, c.border.copy(alpha = 0.45f)),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(
                        value = state.prompt,
                        onValueChange = onSetPrompt,
                        placeholder = {
                            Text(
                                text = when (state.stage1Mode) {
                                    Stage1Mode.DIRECT -> "Prompt..."
                                    Stage1Mode.REWRITE -> "Source prompt to rewrite..."
                                    Stage1Mode.SPLIT -> "Story or multi-image prompt to split..."
                                    Stage1Mode.DESCRIBE -> "Describe instruction (optional)..."
                                },
                                color = c.accent,
                            )
                        },
                        modifier = Modifier.fillMaxWidth(),
                        minLines = 5,
                        maxLines = 14,
                    )

                    // Direct field-scoped actions immediately below prompt (matches mobile web rules)
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        CompactOutlineButton(
                            label = "Copy",
                            enabled = state.prompt.isNotEmpty(),
                            onClick = { clipboard.setText(AnnotatedString(state.prompt)) },
                            modifier = Modifier.weight(1f),
                        )
                        CompactOutlineButton(
                            label = "Paste",
                            onClick = {
                                val text = clipboard.getText()?.text.orEmpty()
                                if (text.isNotEmpty()) {
                                    onReplacePromptWithUndo("Undo paste", text)
                                }
                            },
                            modifier = Modifier.weight(1f),
                        )
                        CompactOutlineButton(
                            label = "{a|b}",
                            onClick = onInsertFanout,
                            modifier = Modifier.weight(1f),
                        )
                        CompactOutlineButton(
                            label = "Clear",
                            enabled = state.prompt.isNotEmpty(),
                            onClick = { onReplacePromptWithUndo("Undo clear", "") },
                            modifier = Modifier.weight(1f),
                        )
                    }

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        val lastUndo = state.undoStack.lastOrNull()
                        if (lastUndo != null) {
                            CompactOutlineButton(
                                label = lastUndo.label,
                                accent = true,
                                onClick = onUndoPrompt,
                            )
                        }
                        if (state.subjects.isNotEmpty()) {
                            CompactOutlineButton(
                                label = "@Characters (${state.subjects.size})",
                                onClick = { showCharactersSheet = true },
                            )
                        }
                        Spacer(Modifier.weight(1f))
                        Text(
                            text = "${state.prompt.length} chars",
                            color = c.ink,
                            fontSize = 12.sp,
                        )
                    }

                    // Inline {a|b} fanout status & preview
                    if (fanoutResult.hasFanout) {
                        Surface(
                            color = if (fanoutResult.ok) c.accentSoft else c.dangerSoft,
                            shape = RoundedCornerShape(7.dp),
                            border = BorderStroke(1.dp, if (fanoutResult.ok) c.accent else c.danger),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(modifier = Modifier.padding(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                if (!fanoutResult.ok) {
                                    Text(fanoutResult.error, color = c.ink, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                                } else {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(
                                            text = "Fanout: ${fanoutResult.variants.size} variants",
                                            color = c.ink,
                                            fontSize = 13.sp,
                                            fontWeight = FontWeight.SemiBold,
                                            modifier = Modifier.weight(1f),
                                        )
                                        TextButton(
                                            onClick = { showFanoutPreview = !showFanoutPreview },
                                            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
                                        ) {
                                            Text(if (showFanoutPreview) "Hide" else "Preview", color = c.accent, fontSize = 12.sp)
                                        }
                                    }
                                    if (showFanoutPreview) {
                                        fanoutResult.variants.take(20).forEachIndexed { idx, v ->
                                            Text(
                                                text = "${idx + 1}. $v",
                                                color = c.ink,
                                                fontSize = 12.sp,
                                            )
                                        }
                                        if (fanoutResult.variants.size > 20) {
                                            Text("...and ${fanoutResult.variants.size - 20} more", color = c.ink, fontSize = 12.sp)
                                        }
                                    }
                                }
                            }
                        }
                    }

                    if (overLimitWarnings.isNotEmpty()) {
                        Surface(
                            color = c.warningSoft,
                            shape = RoundedCornerShape(7.dp),
                            border = BorderStroke(1.dp, c.warning),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Column(modifier = Modifier.padding(8.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text("Prompt exceeds model limit:", color = c.ink, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                overLimitWarnings.forEach { line ->
                                    Text(line, color = c.ink, fontSize = 12.sp)
                                }
                            }
                        }
                    }
                }
            }

            // Stage-1 specific controls (Rewrite / Split / Describe)
            when (state.stage1Mode) {
                Stage1Mode.REWRITE -> RewritePanel(
                    state = state,
                    api = api,
                    onSetModel = onSetRewriteModel,
                    onSetInstruction = onSetRewriteInstruction,
                    onSetVisualMode = onSetRewriteVisualMode,
                    onSetVisualRounds = onSetRewriteVisualRounds,
                    onApplyRewrite = onApplyRewrite,
                    onRenderRewrite = onRenderRewrite,
                    onCancel = onCancelStage1,
                )
                Stage1Mode.SPLIT -> SplitPanel(
                    state = state,
                    onSetModel = onSetSplitModel,
                    onSetInstruction = onSetSplitInstruction,
                    onSetStyleNote = onSetSplitStyleNote,
                    onUpdatePart = onUpdateSplitPart,
                    onRenderSplit = onRenderSplit,
                    onCancel = onCancelStage1,
                )
                Stage1Mode.DESCRIBE -> DescribePanel(
                    state = state,
                    onSetPrompt = onSetPrompt,
                    onToggleDescribeGen = onToggleDescribeGenerator,
                )
                Stage1Mode.DIRECT -> Unit
            }

            // Generator picker (for Direct, Rewrite render, and Split render)
            if (state.stage1Mode != Stage1Mode.DESCRIBE && config != null) {
                GeneratorPickerCard(
                    generators = config.generators.filter { it.kind == "image" },
                    standardGroups = config.standardGeneratorGroups,
                    selectedKeys = state.selectedGenerators,
                    filterGroup = state.generatorFilterGroup,
                    incompatibleKeys = state.incompatibleGenerators.toSet(),
                    onToggle = onToggleGenerator,
                    onApplyGroup = onApplyGeneratorGroup,
                    onSetFilterGroup = onSetGeneratorFilterGroup,
                )

                // Shape, Detail, Count
                OutputOptionsCard(
                    shapes = config.shapes,
                    details = config.details,
                    hasInputImage = state.attachments.isNotEmpty(),
                    selectedShape = state.shape,
                    customRatio = state.customRatio,
                    selectedDetail = state.detail,
                    imageCount = state.imageCount,
                    allowCount = state.stage1Mode == Stage1Mode.DIRECT,
                    onSetShape = onSetShape,
                    onSetCustomRatio = onSetCustomRatio,
                    onSetDetail = onSetDetail,
                    onSetImageCount = onSetImageCount,
                )
            }

            if (state.submitError.isNotBlank()) {
                val aspectConflict = state.incompatibleGenerators.isNotEmpty() && state.shape != "auto"
                ErrorBanner(
                    message = state.submitError,
                    onDismiss = onClearSubmitError,
                    actionLabel = if (aspectConflict) "Switch to match input image" else null,
                    onAction = if (aspectConflict) {
                        {
                            onSetShape("auto")
                            onClearSubmitError()
                        }
                    } else null,
                )
            }

            Spacer(Modifier.height(12.dp))
        }

        // Sticky bottom Generate / Run bar
        Surface(
            color = c.card,
            shadowElevation = 4.dp,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column {
                HorizontalDivider(thickness = 1.dp, color = c.border.copy(alpha = 0.25f))
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 9.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    val summaryText = when (state.stage1Mode) {
                        Stage1Mode.DIRECT -> {
                            val gens = state.selectedGenerators.size
                            val vars = if (fanoutResult.ok && fanoutResult.hasFanout) fanoutResult.variants.size else 1
                            if (vars > 1) "$gens model(s) · $vars variants"
                            else "$gens model(s) · ${state.detail}"
                        }
                        Stage1Mode.REWRITE -> if (state.rewriteVisualMode) "Visual draft loop (${state.rewriteVisualRounds}r)" else "Text rewrite"
                        Stage1Mode.SPLIT -> "Multi-page split"
                        Stage1Mode.DESCRIBE -> "${state.describeSelectedKeys.size} describer(s)"
                    }
                    Text(
                        text = summaryText,
                        color = c.ink,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.weight(1f),
                    )

                    val actionLabel = when (state.stage1Mode) {
                        Stage1Mode.DIRECT -> when {
                            state.submittingJob -> "Sending..."
                            fanoutResult.ok && fanoutResult.hasFanout -> "Generate (${fanoutResult.variants.size})"
                            else -> "Generate"
                        }
                        Stage1Mode.REWRITE -> if (state.activeRewrite?.status == "pending") "Running..." else "Run Rewrite"
                        Stage1Mode.SPLIT -> if (state.activeSplit?.status == "pending") "Splitting..." else "Run Split"
                        Stage1Mode.DESCRIBE -> if (state.submittingJob) "Sending..." else "Describe"
                    }

                    Button(
                        onClick = {
                            when (state.stage1Mode) {
                                Stage1Mode.DIRECT -> {
                                    if (fanoutResult.ok && fanoutResult.variants.size > PromptFanout.ConfirmAboveVariants) {
                                        showLargeFanoutConfirm = true
                                    } else {
                                        onSubmitDirect()
                                    }
                                }
                                Stage1Mode.REWRITE -> onStartRewrite()
                                Stage1Mode.SPLIT -> onStartSplit()
                                Stage1Mode.DESCRIBE -> onSubmitDirect()
                            }
                        },
                        enabled = !state.submittingJob,
                        contentPadding = PaddingValues(horizontal = 18.dp, vertical = 10.dp),
                    ) {
                        Text(actionLabel, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                    }
                }
            }
        }
    }

    if (showLargeFanoutConfirm) {
        AlertDialog(
            onDismissRequest = { showLargeFanoutConfirm = false },
            title = { Text("Submit ${fanoutResult.variants.size} variants?") },
            text = {
                Text("This prompt expands to ${fanoutResult.variants.size} separate jobs across ${state.selectedGenerators.size} model(s).")
            },
            confirmButton = {
                Button(onClick = {
                    showLargeFanoutConfirm = false
                    onSubmitDirect()
                }) { Text("Submit all") }
            },
            dismissButton = {
                TextButton(onClick = { showLargeFanoutConfirm = false }) { Text("Cancel") }
            },
        )
    }

    if (showInputLibraryDialog) {
        AlertDialog(
            onDismissRequest = { showInputLibraryDialog = false },
            title = { Text("Previous input images") },
            text = {
                if (state.loadingInputLibrary) {
                    Box(Modifier.fillMaxWidth().height(120.dp), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator()
                    }
                } else if (state.inputLibrary.isEmpty()) {
                    Text("No archived input images yet.", color = c.ink)
                } else {
                    LazyVerticalGrid(
                        columns = GridCells.Fixed(3),
                        modifier = Modifier.fillMaxWidth().heightIn(max = 360.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        items(state.inputLibrary.take(60), key = { "${it.jobId}_${it.index}" }) { item ->
                            val thumb = api.resolveCardThumbUrl(state.activeBaseUrl, item.url)
                            AsyncImage(
                                model = thumb,
                                contentDescription = item.prompt.take(60),
                                contentScale = ContentScale.Crop,
                                modifier = Modifier
                                    .aspectRatio(1f)
                                    .clip(RoundedCornerShape(6.dp))
                                    .border(1.dp, c.border.copy(alpha = 0.35f), RoundedCornerShape(6.dp))
                                    .clickable {
                                        showInputLibraryDialog = false
                                        onAttachFromUrl(item.url, "Previous input")
                                    },
                            )
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showInputLibraryDialog = false }) { Text("Close") }
            },
        )
    }

    if (showCharactersSheet) {
        AlertDialog(
            onDismissRequest = { showCharactersSheet = false },
            title = { Text("Insert @Character tag") },
            text = {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .heightIn(max = 360.dp)
                        .verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    for (ch in state.subjects) {
                        Surface(
                            color = c.subtleSurface,
                            shape = RoundedCornerShape(8.dp),
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable {
                                    onInsertCharacter(ch)
                                    showCharactersSheet = false
                                },
                        ) {
                            Row(
                                modifier = Modifier.padding(8.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                if (ch.hasImage && ch.imageUrl.isNotBlank()) {
                                    AsyncImage(
                                        model = api.resolveUrl(state.activeBaseUrl, ch.imageUrl),
                                        contentDescription = ch.name,
                                        contentScale = ContentScale.Crop,
                                        modifier = Modifier.size(38.dp).clip(RoundedCornerShape(6.dp)),
                                    )
                                }
                                Column(Modifier.weight(1f)) {
                                    Text("@${ch.name}", color = c.ink, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                                    if (ch.description.isNotBlank()) {
                                        Text(ch.description, color = c.ink, fontSize = 12.sp, maxLines = 2)
                                    }
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showCharactersSheet = false }) { Text("Close") }
            },
        )
    }
}

@Composable
private fun AttachmentStrip(
    attachments: List<AttachedImage>,
    onPickPhotos: () -> Unit,
    onOpenInputLibrary: () -> Unit,
    onRemove: (String) -> Unit,
    onClearAll: () -> Unit,
) {
    val c = LocalMiicColors.current
    Surface(
        color = c.card,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, c.border.copy(alpha = 0.35f)),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OutlinedButton(
                    onClick = onPickPhotos,
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(Icons.Filled.AddPhotoAlternate, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("Attach photo", color = c.ink, fontSize = 13.sp)
                }
                OutlinedButton(
                    onClick = onOpenInputLibrary,
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    Icon(Icons.Filled.PhotoLibrary, contentDescription = null, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("Previous inputs", color = c.ink, fontSize = 13.sp)
                }
            }
            if (attachments.isNotEmpty()) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    for (att in attachments) {
                        val bmp = remember(att.id) {
                            runCatching { BitmapFactory.decodeByteArray(att.part.bytes, 0, att.part.bytes.size)?.asImageBitmap() }.getOrNull()
                        }
                        Box(modifier = Modifier.size(72.dp)) {
                            if (bmp != null) {
                                Image(
                                    bitmap = bmp,
                                    contentDescription = att.part.filename,
                                    contentScale = ContentScale.Crop,
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .clip(RoundedCornerShape(8.dp))
                                        .border(1.dp, c.border.copy(alpha = 0.4f), RoundedCornerShape(8.dp)),
                                )
                            } else {
                                Box(
                                    Modifier.fillMaxSize().clip(RoundedCornerShape(8.dp)).background(c.subtleSurface),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text("IMG", color = c.ink, fontSize = 11.sp)
                                }
                            }
                            Box(
                                modifier = Modifier
                                    .align(Alignment.TopEnd)
                                    .padding(2.dp)
                                    .size(20.dp)
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(c.card)
                                    .border(1.dp, c.border, RoundedCornerShape(10.dp))
                                    .clickable { onRemove(att.id) },
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(Icons.Filled.Close, contentDescription = "Remove", tint = c.ink, modifier = Modifier.size(13.dp))
                            }
                        }
                    }
                    if (attachments.size > 1) {
                        TextButton(onClick = onClearAll) {
                            Text("Clear all", color = c.danger, fontSize = 12.sp)
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun RewritePanel(
    state: UiState,
    api: MiicApiClient,
    onSetModel: (String) -> Unit,
    onSetInstruction: (String) -> Unit,
    onSetVisualMode: (Boolean) -> Unit,
    onSetVisualRounds: (Int) -> Unit,
    onApplyRewrite: () -> Unit,
    onRenderRewrite: () -> Unit,
    onCancel: (String) -> Unit,
) {
    val c = LocalMiicColors.current
    val models = state.config?.promptRewrites.orEmpty().filter { it.available }
    val presets = state.config?.claudeAdvice?.rewritePresets.orEmpty()

    Surface(
        color = c.card,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, c.border.copy(alpha = 0.4f)),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Rewrite settings", color = c.ink, fontWeight = FontWeight.Bold, fontSize = 14.sp)
            if (models.isNotEmpty()) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (m in models) {
                        CompactOutlineButton(
                            label = m.label,
                            accent = state.rewriteModelKey == m.key || state.rewriteModelKey == m.model,
                            onClick = { onSetModel(m.key) },
                        )
                    }
                }
            }
            if (presets.isNotEmpty()) {
                Row(
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    for (p in presets) {
                        CompactOutlineButton(
                            label = p.name,
                            accent = state.rewriteInstruction == p.text,
                            onClick = { onSetInstruction(p.text) },
                        )
                    }
                }
            }
            OutlinedTextField(
                value = state.rewriteInstruction,
                onValueChange = onSetInstruction,
                label = { Text("Rewrite instruction (blank = default flesh-out)", color = c.ink) },
                modifier = Modifier.fillMaxWidth(),
                minLines = 2,
                maxLines = 5,
            )
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Switch(checked = state.rewriteVisualMode, onCheckedChange = onSetVisualMode)
                Text("Visual draft test loop", color = c.ink, fontSize = 13.sp, modifier = Modifier.weight(1f))
                if (state.rewriteVisualMode) {
                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        for (r in 1..4) {
                            CompactOutlineButton(
                                label = "${r}r",
                                accent = state.rewriteVisualRounds == r,
                                onClick = { onSetVisualRounds(r) },
                            )
                        }
                    }
                }
            }

            state.activeRewrite?.let { rw ->
                HorizontalDivider(color = c.border.copy(alpha = 0.25f))
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = "${rw.modelLabel.ifBlank { "Rewrite" }} · ${rw.status}",
                        color = c.ink,
                        fontWeight = FontWeight.Bold,
                        fontSize = 13.sp,
                        modifier = Modifier.weight(1f),
                    )
                    if (rw.status == "pending" || rw.status == "running") {
                        CompactOutlineButton(label = "Cancel", onClick = { onCancel(rw.exchangeId) })
                    }
                }
                if (rw.stageDetail.isNotBlank()) {
                    Text(rw.stageDetail, color = c.ink, fontSize = 12.sp)
                }
                if (rw.rounds.isNotEmpty()) {
                    Row(
                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        for (round in rw.rounds) {
                            val imgUrl = round.draftThumbUrl.ifBlank { round.draftImageUrl }
                            if (imgUrl.isNotBlank()) {
                                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                    AsyncImage(
                                        model = api.resolveUrl(state.activeBaseUrl, imgUrl),
                                        contentDescription = "Round ${round.round}",
                                        contentScale = ContentScale.Crop,
                                        modifier = Modifier.size(72.dp).clip(RoundedCornerShape(6.dp)),
                                    )
                                    Text("R${round.round}", color = c.ink, fontSize = 11.sp)
                                }
                            }
                        }
                    }
                }
                if (rw.error.isNotBlank()) {
                    Text(rw.error, color = c.danger, fontSize = 13.sp)
                }
                if (rw.resultPrompt.isNotBlank()) {
                    Surface(
                        color = c.subtleSurface,
                        shape = RoundedCornerShape(7.dp),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(rw.resultPrompt, color = c.ink, fontSize = 13.sp, modifier = Modifier.padding(8.dp))
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        CompactOutlineButton(
                            label = "Use in composer",
                            onClick = onApplyRewrite,
                            modifier = Modifier.weight(1f),
                        )
                        CompactOutlineButton(
                            label = "Render now",
                            accent = true,
                            onClick = onRenderRewrite,
                            modifier = Modifier.weight(1f),
                        )
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SplitPanel(
    state: UiState,
    onSetModel: (String) -> Unit,
    onSetInstruction: (String) -> Unit,
    onSetStyleNote: (String) -> Unit,
    onUpdatePart: (Int, String) -> Unit,
    onRenderSplit: () -> Unit,
    onCancel: (String) -> Unit,
) {
    val c = LocalMiicColors.current
    val splitCfg = state.config?.promptSplit
    val models = state.config?.promptAssistantModels.orEmpty().filter { it.available }

    Surface(
        color = c.card,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, c.border.copy(alpha = 0.4f)),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Split into multi-page series", color = c.ink, fontWeight = FontWeight.Bold, fontSize = 14.sp)
            if (models.isNotEmpty()) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (m in models) {
                        CompactOutlineButton(
                            label = m.label,
                            accent = state.splitModelKey == m.key || state.splitModelKey == m.model,
                            onClick = { onSetModel(m.key) },
                        )
                    }
                }
            }
            val presets = splitCfg?.presets.orEmpty()
            if (presets.isNotEmpty()) {
                Row(
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    for (p in presets) {
                        CompactOutlineButton(
                            label = p.name,
                            accent = state.splitInstruction == p.text,
                            onClick = { onSetInstruction(p.text) },
                        )
                    }
                }
            }
            OutlinedTextField(
                value = state.splitInstruction,
                onValueChange = onSetInstruction,
                label = { Text("Split instruction", color = c.ink) },
                modifier = Modifier.fillMaxWidth(),
                minLines = 2,
                maxLines = 4,
            )
            OutlinedTextField(
                value = state.splitStyleNote,
                onValueChange = onSetStyleNote,
                label = { Text("Style note (optional)", color = c.ink) },
                modifier = Modifier.fillMaxWidth(),
                minLines = 1,
                maxLines = 3,
            )

            state.activeSplit?.let { sp ->
                HorizontalDivider(color = c.border.copy(alpha = 0.25f))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = "${sp.modelLabel.ifBlank { "Split" }} · ${sp.status} (${sp.parts.size} pages)",
                        color = c.ink,
                        fontWeight = FontWeight.Bold,
                        fontSize = 13.sp,
                        modifier = Modifier.weight(1f),
                    )
                    if (sp.status == "pending") {
                        CompactOutlineButton(label = "Cancel", onClick = { onCancel(sp.exchangeId) })
                    }
                }
                if (sp.error.isNotBlank()) {
                    Text(sp.error, color = c.danger, fontSize = 13.sp)
                }
                if (sp.reason.isNotBlank()) {
                    Text(sp.reason, color = c.ink, fontSize = 12.sp)
                }
                sp.parts.forEachIndexed { idx, part ->
                    val edited = sp.editedPrompts.getOrElse(idx) { part.prompt }
                    OutlinedTextField(
                        value = edited,
                        onValueChange = { onUpdatePart(idx, it) },
                        label = { Text("Page ${idx + 1}: ${part.title}", color = c.ink) },
                        modifier = Modifier.fillMaxWidth(),
                        minLines = 2,
                        maxLines = 6,
                    )
                }
                if (sp.parts.isNotEmpty() && sp.status == "succeeded") {
                    CompactOutlineButton(
                        label = "Render all ${sp.parts.size} pages",
                        accent = true,
                        onClick = onRenderSplit,
                        modifier = Modifier.fillMaxWidth(),
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DescribePanel(
    state: UiState,
    onSetPrompt: (String) -> Unit,
    onToggleDescribeGen: (String) -> Unit,
) {
    val c = LocalMiicColors.current
    val describeGens = state.config?.generators.orEmpty().filter { it.kind == "describe" && it.available }
    val presets = state.config?.describe?.presets.orEmpty()

    Surface(
        color = c.card,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, c.border.copy(alpha = 0.4f)),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Describe models (requires attached image)", color = c.ink, fontWeight = FontWeight.Bold, fontSize = 14.sp)
            if (presets.isNotEmpty()) {
                Row(
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    for (p in presets) {
                        CompactOutlineButton(
                            label = p.name,
                            accent = state.prompt == p.text,
                            onClick = { onSetPrompt(p.text) },
                        )
                    }
                }
            }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                for (g in describeGens) {
                    CompactOutlineButton(
                        label = g.label,
                        accent = g.key in state.describeSelectedKeys,
                        onClick = { onToggleDescribeGen(g.key) },
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun GeneratorPickerCard(
    generators: List<GeneratorConfig>,
    standardGroups: List<com.fuseki.miic.model.StandardGeneratorGroup>,
    selectedKeys: Set<String>,
    filterGroup: String,
    incompatibleKeys: Set<String>,
    onToggle: (String) -> Unit,
    onApplyGroup: (String) -> Unit,
    onSetFilterGroup: (String) -> Unit,
) {
    val c = LocalMiicColors.current
    val available = generators.filter { it.available }
    val shown = when (filterGroup) {
        "all" -> available
        else -> available.filter { filterGroup in it.standardGroupIds || it.key in selectedKeys }
    }

    Surface(
        color = c.card,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, c.border.copy(alpha = 0.4f)),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(
                    text = "Generators (${selectedKeys.size})",
                    color = c.ink,
                    fontWeight = FontWeight.Bold,
                    fontSize = 14.sp,
                    modifier = Modifier.weight(1f),
                )
                TextButton(
                    onClick = { onApplyGroup("only-sota") },
                    contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp),
                ) { Text("Select SOTA", color = c.accent, fontSize = 12.sp) }
                TextButton(
                    onClick = { onApplyGroup("none") },
                    contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp),
                ) { Text("Clear", color = c.accent, fontSize = 12.sp) }
            }

            // View filter chips (SOTA vs All vs standard groups)
            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                for (grp in standardGroups) {
                    CompactOutlineButton(
                        label = grp.name,
                        accent = filterGroup == grp.id,
                        onClick = { onSetFilterGroup(grp.id) },
                    )
                }
                CompactOutlineButton(
                    label = "All (${available.size})",
                    accent = filterGroup == "all",
                    onClick = { onSetFilterGroup("all") },
                )
            }

            // Wrapped full model labels — never truncate or ellipsize model names!
            FlowRow(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                for (g in shown) {
                    val selected = g.key in selectedKeys
                    val incompatible = g.key in incompatibleKeys
                    val bg = when {
                        incompatible -> c.dangerSoft
                        selected -> c.accentSoft
                        else -> c.subtleSurface
                    }
                    val borderColor = when {
                        incompatible -> c.danger
                        selected -> c.accent
                        else -> c.border.copy(alpha = 0.35f)
                    }
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .background(bg)
                            .border(if (selected) 1.5.dp else 1.dp, borderColor, RoundedCornerShape(8.dp))
                            .clickable { onToggle(g.key) }
                            .padding(horizontal = 9.dp, vertical = 7.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Text(
                            text = if (selected) "✓" else "○",
                            color = if (selected) c.accent else c.ink,
                            fontWeight = FontWeight.Bold,
                            fontSize = 13.sp,
                        )
                        Text(
                            text = g.label,
                            color = c.ink,
                            fontSize = 13.sp,
                            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                        )
                        if (g.imageCapable) {
                            Text("🖼", fontSize = 11.sp)
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun OutputOptionsCard(
    shapes: List<com.fuseki.miic.model.ShapeConfig>,
    details: List<com.fuseki.miic.model.DetailConfig>,
    hasInputImage: Boolean,
    selectedShape: String,
    customRatio: String,
    selectedDetail: String,
    imageCount: Int,
    allowCount: Boolean,
    onSetShape: (String) -> Unit,
    onSetCustomRatio: (String) -> Unit,
    onSetDetail: (String) -> Unit,
    onSetImageCount: (Int) -> Unit,
) {
    val c = LocalMiicColors.current
    Surface(
        color = c.card,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, c.border.copy(alpha = 0.4f)),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Shape", color = c.ink, fontWeight = FontWeight.Bold, fontSize = 13.sp)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                for (sh in shapes) {
                    val label = if (sh.key == "auto") {
                        if (hasInputImage) "match input" else "auto"
                    } else sh.label
                    CompactOutlineButton(
                        label = label,
                        accent = selectedShape == sh.key,
                        onClick = { onSetShape(sh.key) },
                    )
                }
                CompactOutlineButton(
                    label = "W:H",
                    accent = selectedShape == "custom",
                    onClick = { onSetShape("custom") },
                )
            }
            if (selectedShape == "custom") {
                OutlinedTextField(
                    value = customRatio,
                    onValueChange = onSetCustomRatio,
                    label = { Text("Custom ratio (e.g. 4:5, 21:9)", color = c.ink) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            }

            Text("Detail", color = c.ink, fontWeight = FontWeight.Bold, fontSize = 13.sp)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                for (d in details) {
                    CompactOutlineButton(
                        label = d.label,
                        accent = selectedDetail == d.key,
                        onClick = { onSetDetail(d.key) },
                    )
                }
            }

            if (allowCount) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Images / model", color = c.ink, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    Spacer(Modifier.width(4.dp))
                    for (n in 1..4) {
                        CompactOutlineButton(
                            label = "$n",
                            accent = imageCount == n,
                            onClick = { onSetImageCount(n) },
                        )
                    }
                }
            }
        }
    }
}

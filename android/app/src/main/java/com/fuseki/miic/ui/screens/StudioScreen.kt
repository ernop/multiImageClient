package com.fuseki.miic.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import com.fuseki.miic.data.MiicApiClient
import com.fuseki.miic.model.*
import com.fuseki.miic.state.UiState
import com.fuseki.miic.ui.components.CompactOutlineButton
import com.fuseki.miic.ui.theme.LocalMiicColors
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

@Composable
fun StudioScreen(
    state: UiState,
    api: MiicApiClient,
    onSetFilter: (String) -> Unit,
    onLoadMore: () -> Unit,
    onOpenViewer: (creationId: String, pageIndex: Int) -> Unit,
    onMarkSeen: (String) -> Unit,
    onRate: (String, String) -> Unit,
    onSubmitReply: (String, String) -> Unit,
    onSubmitIdea: (String) -> Unit,
    onOpenPromptInComposer: (String) -> Unit,
    onOpenRegenDialog: (StudioCreationDto, Int) -> Unit,
    onOpenFeedbackDialog: (StudioCreationDto) -> Unit,
    onClearRegenStatus: () -> Unit,
    onClearFeedbackStatus: () -> Unit,
) {
    val c = LocalMiicColors.current
    var ideaPanelOpen by remember { mutableStateOf(false) }
    var ideaDraft by remember { mutableStateOf("") }

    Column(modifier = Modifier.fillMaxSize().background(c.paper)) {
        // Filter strip: Unread / All / Loved + collapsed Idea box trigger
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(c.card)
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 10.dp, vertical = 7.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            CompactOutlineButton(
                label = "Unread (${state.studioUnreadCount})",
                accent = state.studioFilter == "unread",
                onClick = { onSetFilter("unread") },
            )
            CompactOutlineButton(
                label = "All (${state.studioTotalCount})",
                accent = state.studioFilter == "all",
                onClick = { onSetFilter("all") },
            )
            CompactOutlineButton(
                label = "♥ Loved (${state.studioLovedCount})",
                accent = state.studioFilter == "loved",
                onClick = { onSetFilter("loved") },
            )
            val queuedIdeas = state.studioIdeas.count { it.status == "queued" }
            CompactOutlineButton(
                label = if (queuedIdeas > 0) "Ideas ($queuedIdeas)" else "+ Idea",
                accent = ideaPanelOpen,
                onClick = { ideaPanelOpen = !ideaPanelOpen },
            )
        }
        HorizontalDivider(thickness = 1.dp, color = c.border.copy(alpha = 0.2f))

        // Active regen or feedback status bars
        state.studioRegenRun?.let { run ->
            Surface(
                color = if (run.status == "failed") c.dangerSoft else c.accentSoft,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = if (run.status == "failed") "Regen failed: ${run.error}" else "Regen: ${run.stageDetail}",
                        color = c.ink,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.weight(1f),
                    )
                    if (run.status != "running") {
                        TextButton(onClick = onClearRegenStatus, contentPadding = PaddingValues(4.dp)) {
                            Text("Dismiss", color = c.ink, fontSize = 12.sp)
                        }
                    }
                }
            }
        }

        state.studioFeedbackRun?.let { run ->
            Surface(
                color = if (run.status == "failed") c.dangerSoft else c.accentSoft,
                modifier = Modifier.fillMaxWidth(),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = if (run.status == "failed") "Feedback failed: ${run.error}" else "Feedback: ${run.stageDetail}",
                        color = c.ink,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        modifier = Modifier.weight(1f),
                    )
                    if (run.status != "running") {
                        TextButton(onClick = onClearFeedbackStatus, contentPadding = PaddingValues(4.dp)) {
                            Text("Dismiss", color = c.ink, fontSize = 12.sp)
                        }
                    }
                }
            }
        }

        if (ideaPanelOpen) {
            Surface(
                color = c.card,
                border = BorderStroke(1.dp, c.border.copy(alpha = 0.35f)),
                modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp),
                shape = RoundedCornerShape(10.dp),
            ) {
                Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("New idea or direction for AI Art Studio", color = c.ink, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    OutlinedTextField(
                        value = ideaDraft,
                        onValueChange = { ideaDraft = it },
                        placeholder = { Text("Seed idea, theme, or creative feedback...", color = c.accent) },
                        modifier = Modifier.fillMaxWidth(),
                        minLines = 2,
                        maxLines = 5,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Button(
                            onClick = {
                                onSubmitIdea(ideaDraft)
                                ideaDraft = ""
                            },
                            enabled = ideaDraft.isNotBlank(),
                        ) { Text("Queue idea") }
                        TextButton(onClick = { ideaPanelOpen = false }) { Text("Close") }
                    }
                    if (state.studioIdeas.isNotEmpty()) {
                        HorizontalDivider(color = c.border.copy(alpha = 0.2f))
                        state.studioIdeas.take(5).forEach { idea ->
                            Text(
                                text = "[${idea.status}] ${idea.body}",
                                color = c.ink,
                                fontSize = 12.sp,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }
        }

        if (state.studioLoading && state.studioCreations.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator()
            }
        } else if (state.studioCreations.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text(
                    text = if (state.studioFilter == "unread") "All caught up. Switch to All to browse earlier drops."
                    else "No Studio creations in this filter.",
                    color = c.ink,
                    fontSize = 14.sp,
                )
            }
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(10.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                items(state.studioCreations, key = { it.id }) { creation ->
                    StudioCreationCard(
                        creation = creation,
                        baseUrl = state.activeBaseUrl,
                        api = api,
                        onOpenViewer = { pageIdx -> onOpenViewer(creation.id, pageIdx) },
                        onMarkSeen = { onMarkSeen(creation.id) },
                        onRate = { r -> onRate(creation.id, r) },
                        onSubmitReply = { text -> onSubmitReply(creation.id, text) },
                        onOpenPromptInComposer = onOpenPromptInComposer,
                        onOpenRegen = { pageIdx -> onOpenRegenDialog(creation, pageIdx) },
                        onOpenFeedback = { onOpenFeedbackDialog(creation) },
                    )
                }

                if (state.studioHasMore) {
                    item(key = "load_more") {
                        Box(Modifier.fillMaxWidth().padding(vertical = 8.dp), contentAlignment = Alignment.Center) {
                            OutlinedButton(
                                onClick = onLoadMore,
                                enabled = !state.studioLoadingMore,
                            ) {
                                Text(
                                    if (state.studioLoadingMore) "Loading..." else "Load more",
                                    color = c.ink,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun StudioCreationCard(
    creation: StudioCreationDto,
    baseUrl: String,
    api: MiicApiClient,
    onOpenViewer: (pageIndex: Int) -> Unit,
    onMarkSeen: () -> Unit,
    onRate: (String) -> Unit,
    onSubmitReply: (String) -> Unit,
    onOpenPromptInComposer: (String) -> Unit,
    onOpenRegen: (pageIndex: Int) -> Unit,
    onOpenFeedback: () -> Unit,
) {
    val c = LocalMiicColors.current
    var activePageIdx by remember(creation.id, creation.pages.size) { mutableIntStateOf(0) }
    var showAllComicPages by remember(creation.id) { mutableStateOf(false) }
    var traceOpen by remember(creation.id) { mutableStateOf(false) }
    var repliesOpen by remember(creation.id) { mutableStateOf(false) }
    var replyDraft by remember(creation.id) { mutableStateOf("") }

    val safePageIdx = activePageIdx.coerceIn(0, (creation.pages.size - 1).coerceAtLeast(0))
    val activePage = creation.pages.getOrNull(safePageIdx)
    val teaser = remember(creation.details) {
        (creation.details?.get("teaser") as? JsonPrimitive)?.takeIf { it.isString }?.content.orEmpty()
    }
    val isUnread = creation.seenAtUtc.isNullOrBlank()

    Surface(
        color = c.card,
        shape = RoundedCornerShape(12.dp),
        border = BorderStroke(
            width = if (isUnread) 1.5.dp else 1.dp,
            color = if (isUnread) c.accent else c.border.copy(alpha = 0.35f),
        ),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            // Header row: title + unread dot + metadata
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (isUnread) {
                    Box(Modifier.size(8.dp).clip(CircleShape).background(c.accent))
                }
                Text(
                    text = creation.title.ifBlank { creation.id },
                    color = c.ink,
                    fontWeight = FontWeight.Bold,
                    fontSize = 15.sp,
                    modifier = Modifier.weight(1f),
                )
                if (creation.status != "published") {
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .background(c.dangerSoft)
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                    ) {
                        Text(creation.status, color = c.ink, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                    }
                }
            }

            if (teaser.isNotBlank()) {
                Text(
                    text = teaser,
                    color = c.ink,
                    fontSize = 13.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }

            val metaLine = buildList {
                if (creation.kind == "comic") add("${creation.pages.size}-page comic")
                if (creation.styleLabel.isNotBlank()) add(creation.styleLabel)
                if (creation.authorModel.isNotBlank()) add(creation.authorModel)
                if (creation.createdAtUtc.isNotBlank()) add(creation.createdAtUtc.take(10))
            }.joinToString(" · ")
            if (metaLine.isNotBlank()) {
                Text(metaLine, color = c.ink, fontSize = 12.sp)
            }

            // Page / Take switcher when > 1 page
            if (creation.pages.size > 1) {
                Row(
                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    creation.pages.forEachIndexed { idx, p ->
                        val label = when {
                            creation.kind == "comic" -> "P${p.pageNum}"
                            p.title.isNotBlank() -> p.title.take(24)
                            p.generator.isNotBlank() -> p.generator
                            else -> "Take ${idx + 1}"
                        }
                        CompactOutlineButton(
                            label = label,
                            accent = !showAllComicPages && safePageIdx == idx,
                            onClick = {
                                showAllComicPages = false
                                activePageIdx = idx
                            },
                        )
                    }
                    CompactOutlineButton(
                        label = "All (${creation.pages.size})",
                        accent = showAllComicPages,
                        onClick = { showAllComicPages = !showAllComicPages },
                    )
                }
            }

            // Artwork image(s)
            if (creation.pages.isEmpty()) {
                if (creation.errorMessage.isNotBlank()) {
                    Surface(color = c.dangerSoft, shape = RoundedCornerShape(8.dp), modifier = Modifier.fillMaxWidth()) {
                        Text(creation.errorMessage, color = c.ink, fontSize = 13.sp, modifier = Modifier.padding(10.dp))
                    }
                }
            } else if (showAllComicPages) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    creation.pages.forEachIndexed { idx, p ->
                        if (p.imageUrl.isNotBlank()) {
                            Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                if (p.title.isNotBlank()) {
                                    Text("Page ${p.pageNum}: ${p.title}", color = c.ink, fontWeight = FontWeight.SemiBold, fontSize = 12.sp)
                                }
                                AsyncImage(
                                    model = api.resolveCardThumbUrl(baseUrl, p.imageUrl),
                                    contentDescription = p.title,
                                    contentScale = ContentScale.FillWidth,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(8.dp))
                                        .clickable { onOpenViewer(idx) },
                                )
                            }
                        }
                    }
                }
            } else if (activePage != null && activePage.imageUrl.isNotBlank()) {
                val aspectRatio = remember(activePage.width, activePage.height) {
                    val w = activePage.width ?: 0
                    val h = activePage.height ?: 0
                    if (w > 0 && h > 0) (w.toFloat() / h.toFloat()).coerceIn(0.45f, 2.4f) else null
                }
                val imgMod = Modifier
                    .fillMaxWidth()
                    .let { m -> if (aspectRatio != null) m.aspectRatio(aspectRatio) else m.heightIn(min = 220.dp, max = 520.dp) }
                    .clip(RoundedCornerShape(8.dp))
                    .background(c.subtleSurface)
                    .clickable { onOpenViewer(safePageIdx) }
                AsyncImage(
                    model = api.resolveCardThumbUrl(baseUrl, activePage.imageUrl),
                    contentDescription = activePage.title.ifBlank { creation.title },
                    contentScale = ContentScale.Fit,
                    modifier = imgMod,
                )
            }

            // Action strip
            Row(
                modifier = Modifier.horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                CompactOutlineButton(
                    label = if (creation.rating == "love") "♥ Loved" else "♡ Love",
                    accent = creation.rating == "love",
                    onClick = { onRate("love") },
                )
                CompactOutlineButton(
                    label = if (creation.rating == "meh") "Meh ✓" else "Meh",
                    accent = creation.rating == "meh",
                    onClick = { onRate("meh") },
                )
                if (isUnread) {
                    CompactOutlineButton(label = "Mark seen", onClick = onMarkSeen)
                }
                CompactOutlineButton(
                    label = if (creation.replies.isNotEmpty()) "Reply (${creation.replies.size})" else "Reply",
                    accent = repliesOpen,
                    onClick = { repliesOpen = !repliesOpen },
                )
                CompactOutlineButton(label = "Regenerate", onClick = { onOpenRegen(safePageIdx) })
                CompactOutlineButton(label = "Feedback", onClick = onOpenFeedback)
                CompactOutlineButton(
                    label = if (traceOpen) "Hide details" else "Prompt & reasoning",
                    accent = traceOpen,
                    onClick = { traceOpen = !traceOpen },
                )
            }

            // Replies drawer
            if (repliesOpen) {
                Surface(
                    color = c.subtleSurface,
                    shape = RoundedCornerShape(8.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(modifier = Modifier.padding(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        creation.replies.forEach { r ->
                            Text("• ${r.body}", color = c.ink, fontSize = 13.sp)
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                            OutlinedTextField(
                                value = replyDraft,
                                onValueChange = { replyDraft = it },
                                placeholder = { Text("Note or reply...", color = c.accent) },
                                modifier = Modifier.weight(1f),
                                singleLine = true,
                            )
                            Button(
                                onClick = {
                                    onSubmitReply(replyDraft)
                                    replyDraft = ""
                                },
                                enabled = replyDraft.isNotBlank(),
                            ) { Text("Send") }
                        }
                    }
                }
            }

            // Collapsible Prompt & Reasoning drawer (collapsed by default per studio-prd.md)
            if (traceOpen) {
                StudioProvenanceDrawer(
                    creation = creation,
                    activePage = activePage,
                    baseUrl = baseUrl,
                    api = api,
                    onOpenPromptInComposer = onOpenPromptInComposer,
                )
            }
        }
    }
}

@Composable
private fun StudioProvenanceDrawer(
    creation: StudioCreationDto,
    activePage: StudioPageDto?,
    baseUrl: String,
    api: MiicApiClient,
    onOpenPromptInComposer: (String) -> Unit,
) {
    val c = LocalMiicColors.current
    fun JsonObject.str(k: String): String = (this[k] as? JsonPrimitive)?.takeIf { it.isString }?.content.orEmpty()

    Surface(
        color = c.subtleSurface,
        shape = RoundedCornerShape(8.dp),
        border = BorderStroke(1.dp, c.border.copy(alpha = 0.3f)),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            // Compact summary card (thesis, blindVerdict, medium/roles) when present
            val summary = creation.details?.get("summary") as? JsonObject
            if (summary != null) {
                val thesis = summary.str("thesis")
                val verdict = summary.str("blindVerdict")
                val medium = summary.str("mediumFamily")
                if (thesis.isNotBlank() || verdict.isNotBlank() || medium.isNotBlank()) {
                    Surface(
                        color = c.card,
                        shape = RoundedCornerShape(7.dp),
                        border = BorderStroke(1.dp, c.accent.copy(alpha = 0.5f)),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Column(modifier = Modifier.padding(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            val tags = listOf(medium, verdict).filter { it.isNotBlank() }.joinToString(" · ")
                            if (tags.isNotBlank()) {
                                Text(tags, color = c.accent, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                            }
                            if (thesis.isNotBlank()) {
                                Text(thesis, color = c.ink, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                            }
                        }
                    }
                }
            }

            if (creation.studioNote.isNotBlank()) {
                Text("Studio note", color = c.ink, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                Text(creation.studioNote, color = c.ink, fontSize = 13.sp)
            }
            val promptToShow = activePage?.prompt?.ifBlank { creation.sourcePrompt } ?: creation.sourcePrompt
            if (promptToShow.isNotBlank()) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Prompt", color = c.ink, fontWeight = FontWeight.Bold, fontSize = 12.sp, modifier = Modifier.weight(1f))
                    TextButton(
                        onClick = { onOpenPromptInComposer(promptToShow) },
                        contentPadding = PaddingValues(horizontal = 6.dp, vertical = 2.dp),
                    ) { Text("Open in composer", color = c.accent, fontSize = 12.sp) }
                }
                Text(promptToShow, color = c.ink, fontSize = 12.sp, lineHeight = 17.sp)
            }

            // Generic details.sections[] accordions (schema v5: kv, items, text, code, round, salon)
            val sections = creation.details?.get("sections") as? JsonArray
            if (sections != null && sections.isNotEmpty()) {
                for (secElem in sections) {
                    val sec = secElem as? JsonObject ?: continue
                    val title = sec.str("title").ifBlank { continue }
                    var expanded by remember(creation.id, title) { mutableStateOf(false) }
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(6.dp))
                            .background(c.card)
                            .border(1.dp, c.border.copy(alpha = 0.25f), RoundedCornerShape(6.dp))
                            .padding(8.dp),
                        verticalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Text(
                            text = if (expanded) "▾ $title" else "▸ $title",
                            color = c.ink,
                            fontWeight = FontWeight.SemiBold,
                            fontSize = 13.sp,
                            modifier = Modifier.fillMaxWidth().clickable { expanded = !expanded },
                        )
                        if (expanded) {
                            val blocks = sec["blocks"] as? JsonArray
                            if (blocks != null) {
                                for (blkElem in blocks) {
                                    val blk = blkElem as? JsonObject ?: continue
                                    val btype = blk.str("type")
                                    when (btype) {
                                        "kv" -> {
                                            val items = blk["items"] as? JsonArray
                                            items?.forEach { kvElem ->
                                                val kv = kvElem as? JsonObject ?: return@forEach
                                                val k = kv.str("label").ifBlank { kv.str("key") }
                                                val v = kv.str("value")
                                                if (k.isNotBlank() || v.isNotBlank()) {
                                                    Text("$k: $v", color = c.ink, fontSize = 12.sp)
                                                }
                                            }
                                        }
                                        "items" -> {
                                            val lbl = blk.str("label")
                                            if (lbl.isNotBlank()) {
                                                Text(lbl, color = c.accent, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                                            }
                                            val items = blk["items"] as? JsonArray
                                            items?.forEach { itElem ->
                                                val item = itElem as? JsonObject ?: return@forEach
                                                val head = item.str("title").ifBlank { item.str("label") }
                                                val role = item.str("role")
                                                val usedFor = item.str("usedFor")
                                                val body = item.str("text").ifBlank { item.str("value") }
                                                val prefix = buildString {
                                                    if (role.isNotBlank()) append("[$role] ")
                                                    if (head.isNotBlank()) append(head)
                                                }
                                                if (prefix.isNotBlank()) {
                                                    Text("• $prefix", color = c.ink, fontWeight = FontWeight.SemiBold, fontSize = 12.sp)
                                                }
                                                if (usedFor.isNotBlank()) {
                                                    Text("  Used for: $usedFor", color = c.accent, fontSize = 12.sp)
                                                }
                                                if (body.isNotBlank()) {
                                                    Text("  ${body.take(280)}${if (body.length > 280) "…" else ""}", color = c.ink, fontSize = 12.sp)
                                                }
                                            }
                                        }
                                        "round" -> {
                                            val lbl = blk.str("label").ifBlank { "Critique round" }
                                            val problem = blk.str("problemDiagnosed")
                                            val changed = blk.str("intendedChange")
                                            val preserved = blk.str("preserveElements")
                                            val imgs = blk["images"] as? JsonArray
                                            Surface(
                                                color = c.subtleSurface,
                                                shape = RoundedCornerShape(6.dp),
                                                modifier = Modifier.fillMaxWidth(),
                                            ) {
                                                Column(modifier = Modifier.padding(7.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                                    Text(lbl, color = c.accent, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                                                    if (imgs != null && imgs.isNotEmpty()) {
                                                        Row(
                                                            modifier = Modifier.horizontalScroll(rememberScrollState()),
                                                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                                                        ) {
                                                            imgs.forEach { imgElem ->
                                                                val url = (imgElem as? JsonPrimitive)?.takeIf { it.isString }?.content
                                                                    ?: (imgElem as? JsonObject)?.str("url")
                                                                    ?: (imgElem as? JsonObject)?.str("imageUrl")
                                                                    ?: ""
                                                                if (url.isNotBlank()) {
                                                                    AsyncImage(
                                                                        model = api.resolveCardThumbUrl(baseUrl, url),
                                                                        contentDescription = lbl,
                                                                        contentScale = ContentScale.Crop,
                                                                        modifier = Modifier.size(64.dp).clip(RoundedCornerShape(5.dp)),
                                                                    )
                                                                }
                                                            }
                                                        }
                                                    }
                                                    if (problem.isNotBlank()) Text("Wrong: $problem", color = c.ink, fontSize = 12.sp)
                                                    if (changed.isNotBlank()) Text("Changed to: $changed", color = c.ink, fontSize = 12.sp)
                                                    if (preserved.isNotBlank()) Text("Preserved: $preserved", color = c.ink, fontSize = 12.sp)
                                                }
                                            }
                                        }
                                        "salon" -> {
                                            val cands = blk["candidates"] as? JsonArray
                                            if (cands != null && cands.isNotEmpty()) {
                                                Text("Salon candidates (${cands.size})", color = c.accent, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                                                Row(
                                                    modifier = Modifier.horizontalScroll(rememberScrollState()),
                                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                                ) {
                                                    cands.forEach { cElem ->
                                                        val cand = cElem as? JsonObject ?: return@forEach
                                                        val imgUrl = cand.str("imageUrl").ifBlank { cand.str("thumbUrl") }
                                                        if (imgUrl.isNotBlank()) {
                                                            AsyncImage(
                                                                model = api.resolveCardThumbUrl(baseUrl, imgUrl),
                                                                contentDescription = cand.str("title"),
                                                                contentScale = ContentScale.Crop,
                                                                modifier = Modifier.size(72.dp).clip(RoundedCornerShape(6.dp)),
                                                            )
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                        else -> {
                                            val heading = blk.str("label").ifBlank { blk.str("title") }
                                            val text = blk.str("text").ifBlank { blk.str("value") }
                                            if (heading.isNotBlank()) {
                                                Text(heading, color = c.accent, fontWeight = FontWeight.SemiBold, fontSize = 12.sp)
                                            }
                                            if (text.isNotBlank()) {
                                                Text(text, color = c.ink, fontSize = 12.sp, lineHeight = 17.sp)
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun StudioRegenerateDialog(
    creation: StudioCreationDto,
    pageIndex: Int,
    config: ConfigResponse?,
    onDismiss: () -> Unit,
    onSubmit: (StudioRegenerateRequestDto) -> Unit,
) {
    val c = LocalMiicColors.current
    val isComic = creation.kind == "comic" && creation.pages.size > 1
    var mode by remember { mutableStateOf(if (isComic) "comic_all_pages" else "base") }
    val allGens = config?.generators.orEmpty().filter { it.available && it.kind == "image" }
    val shownGens = if (mode == "descriptor") allGens.filter { it.imageCapable } else allGens
    val sotaGens = shownGens.filter { "only-sota" in it.standardGroupIds }
    val otherGens = shownGens.filterNot { "only-sota" in it.standardGroupIds }

    val doneModels = remember(creation) { creation.imageModels.toSet() + creation.pages.map { it.generator }.toSet() }
    var selectedGen by remember(mode) { mutableStateOf((sotaGens.firstOrNull() ?: shownGens.firstOrNull())?.key.orEmpty()) }
    var detail by remember { mutableStateOf("high") }
    var shape by remember { mutableStateOf("auto") }

    val activePage = creation.pages.getOrNull(pageIndex) ?: creation.pages.firstOrNull()
    var singlePrompt by remember { mutableStateOf(activePage?.prompt?.ifBlank { creation.sourcePrompt } ?: creation.sourcePrompt) }
    val comicPagePrompts = remember {
        mutableStateListOf<String>().apply {
            creation.pages.forEach { add(it.prompt.ifBlank { creation.sourcePrompt }) }
        }
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Regenerate: ${creation.title.take(36)}", color = c.ink, fontWeight = FontWeight.Bold, fontSize = 16.sp) },
        text = {
            Column(
                modifier = Modifier.fillMaxWidth().heightIn(max = 460.dp).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (isComic) {
                        CompactOutlineButton(
                            label = "Entire comic",
                            accent = mode == "comic_all_pages",
                            onClick = { mode = "comic_all_pages" },
                            modifier = Modifier.weight(1f),
                        )
                        CompactOutlineButton(
                            label = "This page",
                            accent = mode == "base",
                            onClick = { mode = "base" },
                            modifier = Modifier.weight(1f),
                        )
                    } else {
                        CompactOutlineButton(
                            label = "Base image",
                            accent = mode == "base",
                            onClick = { mode = "base" },
                            modifier = Modifier.weight(1f),
                        )
                    }
                    CompactOutlineButton(
                        label = "Descriptor",
                        accent = mode == "descriptor",
                        onClick = { mode = "descriptor" },
                        modifier = Modifier.weight(1f),
                    )
                }

                Text("Model (SOTA first)", color = c.ink, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                    for (g in sotaGens + otherGens) {
                        val done = g.key in doneModels || g.label in doneModels
                        CompactOutlineButton(
                            label = if (done) "${g.label} ✓" else g.label,
                            accent = selectedGen == g.key,
                            onClick = { selectedGen = g.key },
                        )
                    }
                }

                Text("Detail & Shape", color = c.ink, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                    for (d in listOf("standard", "high", "max", "ultra")) {
                        CompactOutlineButton(label = d, accent = detail == d, onClick = { detail = d })
                    }
                }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                    for (sh in listOf("auto", "square", "landscape", "portrait", "wide", "tall")) {
                        CompactOutlineButton(label = sh, accent = shape == sh, onClick = { shape = sh })
                    }
                }

                if (mode == "comic_all_pages") {
                    comicPagePrompts.forEachIndexed { idx, txt ->
                        OutlinedTextField(
                            value = txt,
                            onValueChange = { comicPagePrompts[idx] = it },
                            label = { Text("Page ${idx + 1}", color = c.ink) },
                            modifier = Modifier.fillMaxWidth(),
                            minLines = 2,
                            maxLines = 5,
                        )
                    }
                } else {
                    OutlinedTextField(
                        value = singlePrompt,
                        onValueChange = { singlePrompt = it },
                        label = { Text(if (mode == "descriptor") "Descriptor edit prompt" else "Prompt", color = c.ink) },
                        modifier = Modifier.fillMaxWidth(),
                        minLines = 5,
                        maxLines = 10,
                    )
                }
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    val req = if (mode == "comic_all_pages") {
                        StudioRegenerateRequestDto(
                            generator = selectedGen,
                            shape = shape,
                            detail = detail,
                            mode = "comic_all_pages",
                            pagePrompts = creation.pages.mapIndexed { idx, p ->
                                StudioRegenPagePrompt(
                                    title = p.title.ifBlank { "Page ${idx + 1}" },
                                    prompt = comicPagePrompts.getOrElse(idx) { p.prompt },
                                )
                            },
                        )
                    } else {
                        StudioRegenerateRequestDto(
                            prompt = singlePrompt,
                            generator = selectedGen,
                            shape = shape,
                            sourcePageNum = activePage?.pageNum ?: 1,
                            detail = detail,
                            mode = mode,
                            sourceImagePageIndex = if (mode == "descriptor") pageIndex else null,
                        )
                    }
                    onSubmit(req)
                },
                enabled = selectedGen.isNotBlank(),
            ) { Text("Regenerate") }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Cancel") }
        },
    )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun StudioFeedbackDialog(
    creation: StudioCreationDto,
    config: ConfigResponse?,
    onDismiss: () -> Unit,
    onSubmit: (StudioFeedbackRequestDto) -> Unit,
) {
    val c = LocalMiicColors.current
    val assistants = config?.promptAssistantModels.orEmpty().filter { it.available }
    val imageGens = config?.generators.orEmpty().filter { it.available && it.kind == "image" }
    var selectedReviewers by remember {
        mutableStateOf(assistants.take(1).map { it.key }.toSet())
    }
    var authorModel by remember { mutableStateOf(assistants.firstOrNull()?.key.orEmpty()) }
    var inputMode by remember { mutableStateOf("images_only") }
    var focusInstruction by remember { mutableStateOf("") }
    var rerender by remember { mutableStateOf(false) }
    var rerenderGen by remember { mutableStateOf(imageGens.firstOrNull { "only-sota" in it.standardGroupIds }?.key ?: imageGens.firstOrNull()?.key.orEmpty()) }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Feedback & revise", color = c.ink, fontWeight = FontWeight.Bold, fontSize = 16.sp) },
        text = {
            Column(
                modifier = Modifier.fillMaxWidth().heightIn(max = 440.dp).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text("Blind reviewer(s)", color = c.ink, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                    for (m in assistants) {
                        val on = m.key in selectedReviewers
                        CompactOutlineButton(
                            label = m.label,
                            accent = on,
                            onClick = {
                                selectedReviewers = if (on) selectedReviewers - m.key else selectedReviewers + m.key
                            },
                        )
                    }
                }
                Text("Author / reviser", color = c.ink, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                    for (m in assistants) {
                        CompactOutlineButton(
                            label = m.label,
                            accent = authorModel == m.key,
                            onClick = { authorModel = m.key },
                        )
                    }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    CompactOutlineButton(
                        label = "Blind (images only)",
                        accent = inputMode == "images_only",
                        onClick = { inputMode = "images_only" },
                        modifier = Modifier.weight(1f),
                    )
                    CompactOutlineButton(
                        label = "Images + prompt",
                        accent = inputMode == "images_and_prompt",
                        onClick = { inputMode = "images_and_prompt" },
                        modifier = Modifier.weight(1f),
                    )
                }
                OutlinedTextField(
                    value = focusInstruction,
                    onValueChange = { focusInstruction = it },
                    label = { Text("Focus instruction (optional)", color = c.ink) },
                    modifier = Modifier.fillMaxWidth(),
                    minLines = 2,
                    maxLines = 4,
                )
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Switch(checked = rerender, onCheckedChange = { rerender = it })
                    Text("Re-render revised prompt", color = c.ink, fontSize = 13.sp)
                }
                if (rerender && imageGens.isNotEmpty()) {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(5.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
                        for (g in imageGens.filter { "only-sota" in it.standardGroupIds }.ifEmpty { imageGens }) {
                            CompactOutlineButton(
                                label = g.label,
                                accent = rerenderGen == g.key,
                                onClick = { rerenderGen = g.key },
                            )
                        }
                    }
                }
            }
        },
        confirmButton = {
            Button(
                onClick = {
                    onSubmit(
                        StudioFeedbackRequestDto(
                            reviewerModels = selectedReviewers.toList(),
                            authorModel = authorModel,
                            inputMode = inputMode,
                            focusInstruction = focusInstruction,
                            rerender = rerender,
                            generator = if (rerender) rerenderGen else null,
                            shape = if (rerender) "auto" else null,
                            detail = if (rerender) "high" else null,
                            splitWriter = if (rerender && creation.kind == "comic") authorModel else null,
                        ),
                    )
                },
                enabled = selectedReviewers.isNotEmpty() && authorModel.isNotBlank(),
            ) { Text("Run feedback") }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text("Cancel") }
        },
    )
}

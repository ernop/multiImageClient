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
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import com.fuseki.miic.data.MiicApiClient
import com.fuseki.miic.model.*
import com.fuseki.miic.state.FeedFilter
import com.fuseki.miic.state.MiicViewModel
import com.fuseki.miic.state.UiState
import com.fuseki.miic.ui.components.CompactOutlineButton
import com.fuseki.miic.ui.components.formatRelativeOrClock
import com.fuseki.miic.ui.theme.LocalMiicColors

@Composable
fun FeedScreen(
    state: UiState,
    api: MiicApiClient,
    onSetFeedFilter: (FeedFilter) -> Unit,
    onSetCreatorFilter: (String) -> Unit,
    onToggleArchiveDay: (String) -> Unit,
    onOpenViewer: (List<ViewerItem>, Int) -> Unit,
    onSetActiveJob: (JobItemState) -> Unit,
    onTogglePromptFavorite: (String) -> Unit,
    onDeletePrompt: (String) -> Unit,
    onAttachInputUrl: (String, String) -> Unit,
) {
    val c = LocalMiicColors.current
    val base = state.activeBaseUrl
    val todayJobs = state.orderedTodayJobs
    val creators = remember(todayJobs) {
        todayJobs.mapNotNull { it.user.takeIf { u -> u.isNotBlank() } }.distinct().sorted()
    }
    val filteredToday = remember(todayJobs, state.creatorFilter) {
        if (state.creatorFilter.isBlank()) todayJobs
        else todayJobs.filter { it.user.equals(state.creatorFilter, ignoreCase = true) }
    }

    // Flatten all currently visible images across today + expanded archive days for seamless swipe stepping.
    val visibleFeedViewerItems = remember(filteredToday, state.expandedArchiveDays, state.archiveJobsByDay, base) {
        val allVisibleJobs = buildList {
            addAll(filteredToday)
            for (day in state.archiveDays.map { it.day }) {
                if (day in state.expandedArchiveDays) {
                    val dayJobs = state.archiveJobsByDay[day].orEmpty()
                    addAll(
                        if (state.creatorFilter.isBlank()) dayJobs
                        else dayJobs.filter { it.user.equals(state.creatorFilter, ignoreCase = true) },
                    )
                }
            }
        }
        buildViewerItemsForJobs(allVisibleJobs, base, api)
    }

    val favoriteViewerItems = remember(state.favoriteImages, base) {
        state.favoriteImages.map { f ->
            ViewerItem(
                id = "fav:${f.jobId}:${f.generator}:${f.imageIndex}",
                groupId = f.jobId,
                imageUrl = api.resolveUrl(base, f.imageUrl),
                thumbUrl = api.resolveCardThumbUrl(base, f.imageUrl, f.thumbUrl),
                title = state.generatorLabelMap[f.generator] ?: f.generator,
                subtitle = if (f.users.isNotEmpty()) "★ ${f.users.joinToString(", ")}" else "",
                prompt = f.prompt,
                creator = f.createdBy,
                createdAtLabel = formatRelativeOrClock(f.jobCreatedAtUnixMs),
                sizeLabel = f.size,
                jobId = f.jobId,
                generatorKey = f.generator,
                imageIndex = f.imageIndex,
                canHide = f.canHide,
            )
        }
    }

    var confirmDeleteJobId by remember { mutableStateOf<String?>(null) }

    Column(modifier = Modifier.fillMaxSize().background(c.paper)) {
        // Filter strip: All / Favorites + Creator chips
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
                label = "Feed (${todayJobs.size})",
                accent = state.feedFilter == FeedFilter.ALL,
                onClick = { onSetFeedFilter(FeedFilter.ALL) },
            )
            CompactOutlineButton(
                label = "★ Favorites (${state.favoriteImages.size})",
                accent = state.feedFilter == FeedFilter.FAVORITES,
                onClick = { onSetFeedFilter(FeedFilter.FAVORITES) },
            )
            if (state.feedFilter == FeedFilter.ALL && creators.size > 1) {
                VerticalDivider(modifier = Modifier.height(22.dp), color = c.border.copy(alpha = 0.3f))
                CompactOutlineButton(
                    label = "Everyone",
                    accent = state.creatorFilter.isBlank(),
                    onClick = { onSetCreatorFilter("") },
                )
                for (person in creators) {
                    CompactOutlineButton(
                        label = person,
                        accent = state.creatorFilter.equals(person, ignoreCase = true),
                        onClick = { onSetCreatorFilter(person) },
                    )
                }
            }
        }
        HorizontalDivider(thickness = 1.dp, color = c.border.copy(alpha = 0.2f))

        if (state.feedFilter == FeedFilter.FAVORITES) {
            if (state.favoriteImages.isEmpty()) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text("No favorite images yet.", color = c.ink, fontSize = 14.sp)
                }
            } else {
                LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(10.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    val rows = state.favoriteImages.chunked(2)
                    items(rows.size) { rowIdx ->
                        val pair = rows[rowIdx]
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            pair.forEachIndexed { colIdx, fav ->
                                val flatIdx = rowIdx * 2 + colIdx
                                val thumb = api.resolveCardThumbUrl(base, fav.imageUrl, fav.thumbUrl)
                                Surface(
                                    color = c.card,
                                    shape = RoundedCornerShape(9.dp),
                                    border = BorderStroke(1.dp, c.border.copy(alpha = 0.35f)),
                                    modifier = Modifier
                                        .weight(1f)
                                        .clickable { onOpenViewer(favoriteViewerItems, flatIdx) },
                                ) {
                                    Column {
                                        AsyncImage(
                                            model = thumb,
                                            contentDescription = fav.prompt.take(60),
                                            contentScale = ContentScale.Crop,
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .aspectRatio(1f)
                                                .clip(RoundedCornerShape(topStart = 9.dp, topEnd = 9.dp)),
                                        )
                                        Column(modifier = Modifier.padding(7.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                            Text(
                                                text = state.generatorLabelMap[fav.generator] ?: fav.generator,
                                                color = c.ink,
                                                fontWeight = FontWeight.Bold,
                                                fontSize = 12.sp,
                                            )
                                            Text(
                                                text = fav.prompt,
                                                color = c.ink,
                                                fontSize = 12.sp,
                                                maxLines = 2,
                                                overflow = TextOverflow.Ellipsis,
                                            )
                                        }
                                    }
                                }
                            }
                            if (pair.size == 1) Spacer(Modifier.weight(1f))
                        }
                    }
                }
            }
        } else {
            LazyColumn(
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(10.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (filteredToday.isEmpty()) {
                    item(key = "empty_today") {
                        Surface(
                            color = c.card,
                            shape = RoundedCornerShape(10.dp),
                            border = BorderStroke(1.dp, c.border.copy(alpha = 0.35f)),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            Text(
                                text = "No jobs today yet. Open Compose to start one, or expand an archived day below.",
                                color = c.ink,
                                fontSize = 14.sp,
                                modifier = Modifier.padding(14.dp),
                            )
                        }
                    }
                } else {
                    items(filteredToday, key = { it.id }) { job ->
                        JobCard(
                            job = job,
                            baseUrl = base,
                            api = api,
                            isPromptFav = job.id in state.favoritePromptIds,
                            favImageKeys = state.favoriteImageKeys,
                            onOpenImage = { viewerId ->
                                val idx = visibleFeedViewerItems.indexOfFirst { it.id == viewerId }
                                if (idx >= 0) onOpenViewer(visibleFeedViewerItems, idx)
                            },
                            onSetActive = { onSetActiveJob(job) },
                            onTogglePromptFav = { onTogglePromptFavorite(job.id) },
                            onDeletePrompt = { confirmDeleteJobId = job.id },
                            onAttachInputUrl = onAttachInputUrl,
                        )
                    }
                }

                // Expandable Archive Days
                if (state.archiveDays.isNotEmpty()) {
                    item(key = "archive_heading") {
                        Text(
                            text = "Archive (${state.archiveDays.size} days)",
                            color = c.ink,
                            fontWeight = FontWeight.Bold,
                            fontSize = 15.sp,
                            modifier = Modifier.padding(top = 8.dp, bottom = 2.dp),
                        )
                    }
                    for (day in state.archiveDays) {
                        val expanded = day.day in state.expandedArchiveDays
                        val loading = day.day in state.loadingArchiveDays
                        item(key = "day_header_${day.day}") {
                            Surface(
                                color = if (expanded) c.accentSoft else c.card,
                                shape = RoundedCornerShape(9.dp),
                                border = BorderStroke(1.dp, if (expanded) c.accent else c.border.copy(alpha = 0.35f)),
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clickable { onToggleArchiveDay(day.day) },
                            ) {
                                Row(
                                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = if (expanded) "▾ ${day.label}" else "▸ ${day.label}",
                                        color = c.ink,
                                        fontWeight = FontWeight.SemiBold,
                                        fontSize = 14.sp,
                                        modifier = Modifier.weight(1f),
                                    )
                                    Text(
                                        text = if (loading) "loading..." else "${day.count}",
                                        color = c.ink,
                                        fontWeight = FontWeight.Bold,
                                        fontSize = 13.sp,
                                    )
                                }
                            }
                        }
                        if (expanded) {
                            val dayJobs = state.archiveJobsByDay[day.day].orEmpty().let { list ->
                                if (state.creatorFilter.isBlank()) list
                                else list.filter { it.user.equals(state.creatorFilter, ignoreCase = true) }
                            }
                            items(dayJobs, key = { "arch_${day.day}_${it.id}" }) { job ->
                                JobCard(
                                    job = job,
                                    baseUrl = base,
                                    api = api,
                                    isPromptFav = job.id in state.favoritePromptIds,
                                    favImageKeys = state.favoriteImageKeys,
                                    onOpenImage = { viewerId ->
                                        val idx = visibleFeedViewerItems.indexOfFirst { it.id == viewerId }
                                        if (idx >= 0) onOpenViewer(visibleFeedViewerItems, idx)
                                    },
                                    onSetActive = { onSetActiveJob(job) },
                                    onTogglePromptFav = { onTogglePromptFavorite(job.id) },
                                    onDeletePrompt = { confirmDeleteJobId = job.id },
                                    onAttachInputUrl = onAttachInputUrl,
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    if (confirmDeleteJobId != null) {
        val idToDelete = confirmDeleteJobId!!
        AlertDialog(
            onDismissRequest = { confirmDeleteJobId = null },
            title = { Text("Delete this prompt and its images?") },
            text = { Text("This hides and deletes this job on the server.") },
            confirmButton = {
                Button(onClick = {
                    confirmDeleteJobId = null
                    onDeletePrompt(idToDelete)
                }) { Text("Delete") }
            },
            dismissButton = {
                TextButton(onClick = { confirmDeleteJobId = null }) { Text("Cancel") }
            },
        )
    }
}

@Composable
private fun JobCard(
    job: JobItemState,
    baseUrl: String,
    api: MiicApiClient,
    isPromptFav: Boolean,
    favImageKeys: Set<String>,
    onOpenImage: (viewerId: String) -> Unit,
    onSetActive: () -> Unit,
    onTogglePromptFav: () -> Unit,
    onDeletePrompt: () -> Unit,
    onAttachInputUrl: (String, String) -> Unit,
) {
    val c = LocalMiicColors.current
    val clipboard = LocalClipboardManager.current
    var promptExpanded by remember(job.id) { mutableStateOf(false) }
    var promptOverflowed by remember(job.id) { mutableStateOf(false) }

    Surface(
        color = c.card,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, c.border.copy(alpha = 0.4f)),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            // Top metadata row: creator, time, badges
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.fillMaxWidth(),
            ) {
                if (job.user.isNotBlank()) {
                    Text(job.user, color = c.accent, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                }
                Text(formatRelativeOrClock(job.createdAtUnixMs), color = c.ink, fontSize = 12.sp)
                job.split?.let { sp ->
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .background(c.accentSoft)
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                    ) {
                        Text("Page ${sp.index}/${sp.total}", color = c.ink, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
                job.rewrite?.let { rw ->
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(6.dp))
                            .background(c.subtleSurface)
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                    ) {
                        Text(rw.modelLabel.ifBlank { "Rewritten" }, color = c.ink, fontSize = 11.sp)
                    }
                }
                Spacer(Modifier.weight(1f))
                if (job.isRunning) {
                    Text("running...", color = c.warning, fontWeight = FontWeight.Bold, fontSize = 12.sp)
                }
            }

            // Input thumbnail + 6-line clamped prompt (matching phone layout spec)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Top) {
                if (job.inputUrls.isNotEmpty()) {
                    val firstInput = job.inputUrls.first()
                    AsyncImage(
                        model = api.resolveCardThumbUrl(baseUrl, firstInput),
                        contentDescription = "Input image",
                        contentScale = ContentScale.Crop,
                        modifier = Modifier
                            .size(56.dp)
                            .clip(RoundedCornerShape(6.dp))
                            .border(1.dp, c.border.copy(alpha = 0.4f), RoundedCornerShape(6.dp))
                            .clickable { onAttachInputUrl(firstInput, "Job input") },
                    )
                }
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(
                        text = job.prompt,
                        color = c.ink,
                        fontSize = 14.sp,
                        lineHeight = 19.sp,
                        maxLines = if (promptExpanded) Int.MAX_VALUE else 6,
                        overflow = TextOverflow.Ellipsis,
                        onTextLayout = { layout ->
                            if (!promptExpanded) promptOverflowed = layout.hasVisualOverflow
                        },
                    )
                    if (promptOverflowed || promptExpanded) {
                        Text(
                            text = if (promptExpanded) "show less" else "show full prompt",
                            color = c.accent,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.clickable { promptExpanded = !promptExpanded },
                        )
                    }
                }
            }

            // Prompt actions row
            Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.horizontalScroll(rememberScrollState()),
            ) {
                CompactOutlineButton(label = "Set active", onClick = onSetActive)
                CompactOutlineButton(label = "Copy", onClick = { clipboard.setText(AnnotatedString(job.prompt)) })
                CompactOutlineButton(
                    label = if (isPromptFav) "★" else "☆",
                    accent = isPromptFav,
                    onClick = onTogglePromptFav,
                )
                if (job.canHide && job.done) {
                    CompactOutlineButton(label = "Delete", onClick = onDeletePrompt)
                }
            }

            // Generator outputs grid (2 columns on phone portrait)
            val orderedOutputs = job.gens.mapNotNull { job.outputs[it] }
            val cells = buildList {
                for (out in orderedOutputs) {
                    if (out.resultKind == "text" && out.texts.isNotEmpty()) {
                        add(Triple(out, -1, out.texts.first().text))
                    } else if (out.images.isNotEmpty()) {
                        out.images.forEachIndexed { idx, imgUrl ->
                            if (imgUrl.isNotBlank()) add(Triple(out, idx, imgUrl))
                        }
                    } else {
                        // Queued / running / partial / error placeholder cell
                        add(Triple(out, 0, ""))
                    }
                }
            }

            cells.chunked(2).forEach { row ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    for ((out, idx, mediaOrText) in row) {
                        val isFav = idx >= 0 && MiicViewModel.favoriteImageKey(job.id, out.key, idx) in favImageKeys
                        Surface(
                            color = c.subtleSurface,
                            shape = RoundedCornerShape(8.dp),
                            border = BorderStroke(
                                1.dp,
                                if (out.status == GenRunStatus.ERROR) c.danger else c.border.copy(alpha = 0.35f),
                            ),
                            modifier = Modifier.weight(1f),
                        ) {
                            Column {
                                // Model header — full name, never truncated
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 7.dp, vertical = 5.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        text = out.label,
                                        color = c.ink,
                                        fontWeight = FontWeight.SemiBold,
                                        fontSize = 12.sp,
                                        modifier = Modifier.weight(1f),
                                    )
                                    if (isFav) {
                                        Text("★", color = c.accent, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                                    }
                                }

                                when {
                                    out.resultKind == "text" && idx == -1 -> {
                                        Text(
                                            text = mediaOrText,
                                            color = c.ink,
                                            fontSize = 12.sp,
                                            maxLines = 6,
                                            overflow = TextOverflow.Ellipsis,
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clickable { onOpenImage("job:${job.id}:${out.key}:text:0") }
                                                .padding(horizontal = 7.dp, vertical = 6.dp),
                                        )
                                    }
                                    mediaOrText.isNotBlank() -> {
                                        val recordedThumb = out.thumbs.getOrNull(idx)
                                        val thumbUrl = api.resolveCardThumbUrl(baseUrl, mediaOrText, recordedThumb)
                                        AsyncImage(
                                            model = thumbUrl,
                                            contentDescription = out.label,
                                            contentScale = ContentScale.Crop,
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .aspectRatio(1f)
                                                .clip(RoundedCornerShape(bottomStart = 8.dp, bottomEnd = 8.dp))
                                                .clickable { onOpenImage("job:${job.id}:${out.key}:$idx") },
                                        )
                                    }
                                    out.partialUrl != null -> {
                                        val partialResolved = api.resolveUrl(baseUrl, out.partialUrl) +
                                            "?thumb=1&p=${out.partialTick}"
                                        Box(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .aspectRatio(1f),
                                        ) {
                                            AsyncImage(
                                                model = partialResolved,
                                                contentDescription = "${out.label} preview",
                                                contentScale = ContentScale.Crop,
                                                modifier = Modifier.fillMaxSize(),
                                            )
                                            Surface(
                                                color = c.card.copy(alpha = 0.85f),
                                                shape = RoundedCornerShape(4.dp),
                                                modifier = Modifier.align(Alignment.BottomStart).padding(6.dp),
                                            ) {
                                                Text(
                                                    "streaming...",
                                                    color = c.ink,
                                                    fontSize = 11.sp,
                                                    modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                                                )
                                            }
                                        }
                                    }
                                    out.status == GenRunStatus.ERROR -> {
                                        Text(
                                            text = out.error.ifBlank { "Generation failed." },
                                            color = c.danger,
                                            fontSize = 12.sp,
                                            modifier = Modifier.padding(8.dp),
                                        )
                                    }
                                    else -> {
                                        Box(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .aspectRatio(1f),
                                            contentAlignment = Alignment.Center,
                                        ) {
                                            Column(
                                                horizontalAlignment = Alignment.CenterHorizontally,
                                                verticalArrangement = Arrangement.spacedBy(6.dp),
                                            ) {
                                                CircularProgressIndicator(modifier = Modifier.size(22.dp), strokeWidth = 2.dp)
                                                Text(
                                                    text = if (out.status == GenRunStatus.RUNNING) "generating..." else "queued",
                                                    color = c.ink,
                                                    fontSize = 12.sp,
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    if (row.size == 1) Spacer(Modifier.weight(1f))
                }
            }
        }
    }
}

fun buildViewerItemsForJobs(
    jobs: List<JobItemState>,
    baseUrl: String,
    api: MiicApiClient,
): List<ViewerItem> {
    val out = mutableListOf<ViewerItem>()
    for (job in jobs) {
        for (genKey in job.gens) {
            val g = job.outputs[genKey] ?: continue
            if (g.resultKind == "text" && g.texts.isNotEmpty()) {
                g.texts.forEachIndexed { tIdx, desc ->
                    out.add(
                        ViewerItem(
                            id = "job:${job.id}:$genKey:text:$tIdx",
                            groupId = job.id,
                            imageUrl = "",
                            thumbUrl = "",
                            title = g.label,
                            subtitle = "Describe result",
                            prompt = job.prompt,
                            creator = job.user,
                            createdAtLabel = formatRelativeOrClock(job.createdAtUnixMs),
                            resultKind = "text",
                            textContent = desc.text,
                            jobId = job.id,
                            generatorKey = genKey,
                            imageIndex = tIdx,
                            canHide = job.canHide,
                        ),
                    )
                }
            } else {
                g.images.forEachIndexed { idx, imgUrl ->
                    if (imgUrl.isBlank()) return@forEachIndexed
                    val isVideo = g.mediaType.startsWith("video/", ignoreCase = true)
                    val recordedThumb = g.thumbs.getOrNull(idx)
                    out.add(
                        ViewerItem(
                            id = "job:${job.id}:$genKey:$idx",
                            groupId = job.id,
                            imageUrl = api.resolveUrl(baseUrl, imgUrl),
                            thumbUrl = api.resolveCardThumbUrl(baseUrl, imgUrl, recordedThumb),
                            title = g.label,
                            subtitle = buildString {
                                if (g.images.size > 1) append("Image ${idx + 1}/${g.images.size}")
                                if (g.elapsedMs > 0) {
                                    if (isNotEmpty()) append(" · ")
                                    append("${g.elapsedMs / 1000.0}s")
                                }
                            },
                            prompt = job.prompt,
                            creator = job.user,
                            createdAtLabel = formatRelativeOrClock(job.createdAtUnixMs),
                            sizeLabel = g.size,
                            isVideo = isVideo,
                            jobId = job.id,
                            generatorKey = genKey,
                            imageIndex = idx,
                            canHide = job.canHide,
                        ),
                    )
                }
            }
        }
    }
    return out
}

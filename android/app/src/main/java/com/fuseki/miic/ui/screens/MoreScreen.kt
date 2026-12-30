package com.fuseki.miic.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import com.fuseki.miic.BuildConfig
import com.fuseki.miic.data.AppPrefs
import com.fuseki.miic.data.MiicApiClient
import com.fuseki.miic.model.SavedEnvironment
import com.fuseki.miic.model.SubjectTagDto
import com.fuseki.miic.state.UiState
import com.fuseki.miic.ui.components.CompactOutlineButton
import com.fuseki.miic.ui.components.openInCustomTab
import com.fuseki.miic.ui.components.shortEnvLabel
import com.fuseki.miic.ui.theme.LocalMiicColors

@Composable
fun MoreScreen(
    state: UiState,
    api: MiicApiClient,
    onSwitchEnv: (SavedEnvironment) -> Unit,
    onAddCustomEnv: (name: String, url: String) -> Unit,
    onRemoveCustomEnv: (String) -> Unit,
    onInsertCharacter: (SubjectTagDto) -> Unit,
    onAttachInputUrl: (String, String) -> Unit,
    onToggleDarkMode: () -> Unit,
    onSignOut: () -> Unit,
) {
    val c = LocalMiicColors.current
    val context = LocalContext.current
    val base = state.activeBaseUrl
    val origin = api.originOf(base)

    var showAddServer by remember { mutableStateOf(false) }
    var customName by remember { mutableStateOf("Local PC") }
    var customUrl by remember { mutableStateOf(AppPrefs.LOCAL_PC_URL) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(c.paper)
            .verticalScroll(rememberScrollState())
            .padding(12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // Environments & Servers
        SectionCard(title = "Environments") {
            for (env in state.environments) {
                val active = env.id == state.activeEnv?.id
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(8.dp))
                        .background(if (active) c.accentSoft else c.subtleSurface)
                        .clickable { onSwitchEnv(env) }
                        .padding(horizontal = 10.dp, vertical = 9.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = "${shortEnvLabel(env)}${if (active) " (active)" else ""}",
                            color = c.ink,
                            fontWeight = FontWeight.Bold,
                            fontSize = 14.sp,
                        )
                        Text(
                            text = if (env.isCustom) env.baseUrl else env.name,
                            color = c.ink,
                            fontSize = 12.sp,
                        )
                    }
                    if (env.isCustom) {
                        TextButton(onClick = { onRemoveCustomEnv(env.id) }) {
                            Text("Remove", color = c.danger, fontSize = 12.sp)
                        }
                    }
                }
            }
            if (showAddServer) {
                OutlinedTextField(
                    value = customName,
                    onValueChange = { customName = it },
                    label = { Text("Name", color = c.ink) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = customUrl,
                    onValueChange = { customUrl = it },
                    label = { Text("Base URL", color = c.ink) },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(onClick = {
                        onAddCustomEnv(customName, customUrl)
                        showAddServer = false
                    }) { Text("Add & connect") }
                    TextButton(onClick = { showAddServer = false }) { Text("Cancel") }
                }
            } else {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    val hasLocal = state.environments.any { it.baseUrl.contains("multi-image-client.localhost") }
                    if (!hasLocal) {
                        CompactOutlineButton(
                            label = "+ Local PC (home Wi-Fi)",
                            onClick = { onAddCustomEnv("Local PC", AppPrefs.LOCAL_PC_URL) },
                        )
                    }
                    CompactOutlineButton(
                        label = "+ Custom server",
                        onClick = { showAddServer = true },
                    )
                }
            }
        }

        // Quick-open web links for secondary pages
        SectionCard(title = "Web pages (open in browser)") {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (state.envConfig?.goalLoops != false) {
                    CompactOutlineButton(
                        label = "Goal Loops",
                        onClick = { openInCustomTab(context, api.resolveUrl(base, "goal.html")) },
                        modifier = Modifier.weight(1f),
                    )
                }
                if (state.config?.promptArchive?.available == true) {
                    CompactOutlineButton(
                        label = "Prompt Archive",
                        onClick = { openInCustomTab(context, api.resolveUrl(base, "prompt-archive.html")) },
                        modifier = Modifier.weight(1f),
                    )
                }
            }
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                val adminUrl = state.envConfig?.adminUrl
                if (state.isAdmin && !adminUrl.isNullOrBlank()) {
                    val fullAdmin = if (adminUrl.startsWith("http")) adminUrl
                    else if (adminUrl.startsWith("/")) origin + adminUrl
                    else api.resolveUrl(base, adminUrl)
                    CompactOutlineButton(
                        label = "Administration",
                        onClick = { openInCustomTab(context, fullAdmin) },
                        modifier = Modifier.weight(1f),
                    )
                }
                CompactOutlineButton(
                    label = "Full Web UI",
                    onClick = { openInCustomTab(context, base) },
                    modifier = Modifier.weight(1f),
                )
            }
        }

        // Characters quick list
        if (state.subjects.isNotEmpty()) {
            SectionCard(title = "Characters (${state.subjects.size})") {
                state.subjects.take(12).forEach { ch ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(8.dp))
                            .background(c.subtleSurface)
                            .clickable { onInsertCharacter(ch) }
                            .padding(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        if (ch.hasImage && ch.imageUrl.isNotBlank()) {
                            AsyncImage(
                                model = api.resolveUrl(base, ch.imageUrl),
                                contentDescription = ch.name,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier.size(36.dp).clip(RoundedCornerShape(6.dp)),
                            )
                        }
                        Column(Modifier.weight(1f)) {
                            Text("@${ch.name}", color = c.ink, fontWeight = FontWeight.Bold, fontSize = 13.sp)
                            if (ch.description.isNotBlank()) {
                                Text(ch.description, color = c.ink, fontSize = 12.sp, maxLines = 2)
                            }
                        }
                        Text("Insert", color = c.accent, fontWeight = FontWeight.SemiBold, fontSize = 12.sp)
                    }
                }
            }
        }

        // Recent input images quick picker
        if (state.inputLibrary.isNotEmpty()) {
            SectionCard(title = "Recent uploaded inputs (${state.inputLibrary.size})") {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    state.inputLibrary.take(4).forEach { item ->
                        AsyncImage(
                            model = api.resolveCardThumbUrl(base, item.url),
                            contentDescription = item.prompt.take(40),
                            contentScale = ContentScale.Crop,
                            modifier = Modifier
                                .weight(1f)
                                .aspectRatio(1f)
                                .clip(RoundedCornerShape(6.dp))
                                .clickable { onAttachInputUrl(item.url, "Previous input") },
                        )
                    }
                }
            }
        }

        // Display, Account, Build info
        SectionCard(title = "App & Account") {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Dark mode", color = c.ink, fontSize = 14.sp, modifier = Modifier.weight(1f))
                Switch(checked = state.darkMode, onCheckedChange = { onToggleDarkMode() })
            }
            val userDisplay = state.config?.auth?.profile?.displayName?.ifBlank { state.config.auth.user }
                ?: state.envConfig?.user.orEmpty()
            if (userDisplay.isNotBlank()) {
                Text("Signed in as: $userDisplay (${state.envConfig?.role ?: state.config?.auth?.role ?: "local"})", color = c.ink, fontSize = 13.sp)
            }
            state.config?.build?.let { b ->
                if (b.commit.isNotBlank()) {
                    Text("Server build: ${b.commit.take(7)} (${b.builtAtUtc.take(16).replace('T', ' ')})", color = c.ink, fontSize = 12.sp)
                }
            }
            Text("Android build: v${BuildConfig.VERSION_NAME} (${BuildConfig.GIT_SHA})", color = c.ink, fontSize = 12.sp)
            OutlinedButton(
                onClick = onSignOut,
                border = BorderStroke(1.dp, c.danger),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text("Sign out", color = c.danger, fontWeight = FontWeight.SemiBold)
            }
        }
    }
}

@Composable
private fun SectionCard(
    title: String,
    content: @Composable ColumnScope.() -> Unit,
) {
    val c = LocalMiicColors.current
    Surface(
        color = c.card,
        shape = RoundedCornerShape(10.dp),
        border = BorderStroke(1.dp, c.border.copy(alpha = 0.4f)),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(title, color = c.ink, fontWeight = FontWeight.Bold, fontSize = 14.sp)
            content()
        }
    }
}

package com.fuseki.miic.ui.components

import android.content.Context
import android.net.Uri
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.DarkMode
import androidx.compose.material.icons.filled.LightMode
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.fuseki.miic.model.SavedEnvironment
import com.fuseki.miic.ui.theme.LocalMiicColors
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

fun openInCustomTab(context: Context, url: String) {
    if (url.isBlank()) return
    runCatching {
        val intent = CustomTabsIntent.Builder().setShowTitle(true).build()
        intent.launchUrl(context, Uri.parse(url))
    }
}

fun shortEnvLabel(env: SavedEnvironment): String {
    val lower = env.name.lowercase()
    return when {
        "vibecoder" in lower -> "Vibecoders"
        env.id == "original" || "ave" in lower || "multiimage" in lower -> "AVE"
        else -> env.name
    }
}

fun formatRelativeOrClock(unixMs: Long): String {
    if (unixMs <= 0L) return ""
    val diffSec = (System.currentTimeMillis() - unixMs) / 1000L
    return when {
        diffSec < 60 -> "just now"
        diffSec < 3600 -> "${diffSec / 60}m ago"
        diffSec < 86400 -> SimpleDateFormat("h:mm a", Locale.US).format(Date(unixMs))
        else -> SimpleDateFormat("MMM d, h:mm a", Locale.US).format(Date(unixMs))
    }
}

@Composable
fun MiicTopBar(
    environments: List<SavedEnvironment>,
    activeEnv: SavedEnvironment?,
    runningJobCount: Int,
    darkMode: Boolean,
    onSwitchEnv: (SavedEnvironment) -> Unit,
    onRefresh: () -> Unit,
    onToggleDarkMode: () -> Unit,
) {
    val c = LocalMiicColors.current
    Surface(
        color = c.card,
        tonalElevation = 0.dp,
        modifier = Modifier
            .fillMaxWidth()
            .statusBarsPadding(),
    ) {
        Column {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 10.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    modifier = Modifier
                        .weight(1f)
                        .horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (environments.isEmpty() && activeEnv != null) {
                        EnvChip(
                            label = shortEnvLabel(activeEnv),
                            selected = true,
                            dotColor = c.accent,
                            onClick = {},
                        )
                    } else {
                        for (env in environments) {
                            val selected = env.id == activeEnv?.id
                            val dot = when {
                                "vibecoder" in env.name.lowercase() -> c.vibecodersBadge
                                env.id == "original" -> c.aveBadge
                                else -> c.accent
                            }
                            EnvChip(
                                label = shortEnvLabel(env),
                                selected = selected,
                                dotColor = dot,
                                onClick = { onSwitchEnv(env) },
                            )
                        }
                    }
                    if (runningJobCount > 0) {
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .background(c.warningSoft)
                                .border(1.dp, c.warning, RoundedCornerShape(999.dp))
                                .padding(horizontal = 8.dp, vertical = 3.dp),
                        ) {
                            Text(
                                text = "$runningJobCount running",
                                color = c.ink,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                    }
                }
                IconButton(
                    onClick = onRefresh,
                    modifier = Modifier.size(36.dp),
                ) {
                    Icon(
                        imageVector = Icons.Filled.Refresh,
                        contentDescription = "Refresh",
                        tint = c.ink,
                        modifier = Modifier.size(20.dp),
                    )
                }
                IconButton(
                    onClick = onToggleDarkMode,
                    modifier = Modifier.size(36.dp),
                ) {
                    Icon(
                        imageVector = if (darkMode) Icons.Filled.LightMode else Icons.Filled.DarkMode,
                        contentDescription = if (darkMode) "Light mode" else "Dark mode",
                        tint = c.ink,
                        modifier = Modifier.size(20.dp),
                    )
                }
            }
            HorizontalDivider(thickness = 1.dp, color = c.border.copy(alpha = 0.25f))
        }
    }
}

@Composable
private fun EnvChip(
    label: String,
    selected: Boolean,
    dotColor: Color,
    onClick: () -> Unit,
) {
    val c = LocalMiicColors.current
    val bg = if (selected) c.accentSoft else c.subtleSurface
    val border = if (selected) c.accent else c.border.copy(alpha = 0.35f)
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(8.dp))
            .background(bg)
            .border(if (selected) 1.5.dp else 1.dp, border, RoundedCornerShape(8.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Box(
            modifier = Modifier
                .size(8.dp)
                .clip(CircleShape)
                .background(dotColor),
        )
        Text(
            text = label,
            color = c.ink,
            fontSize = 14.sp,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
        )
    }
}

@Composable
fun ErrorBanner(
    message: String,
    onDismiss: () -> Unit,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null,
    modifier: Modifier = Modifier,
) {
    if (message.isBlank()) return
    val c = LocalMiicColors.current
    Surface(
        color = c.dangerSoft,
        shape = RoundedCornerShape(8.dp),
        border = BorderStroke(1.dp, c.danger),
        modifier = modifier.fillMaxWidth(),
    ) {
        Column(modifier = Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(
                verticalAlignment = Alignment.Top,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = message,
                    color = c.ink,
                    fontSize = 13.sp,
                    modifier = Modifier.weight(1f),
                )
                Icon(
                    imageVector = Icons.Filled.Close,
                    contentDescription = "Dismiss error",
                    tint = c.ink,
                    modifier = Modifier
                        .size(18.dp)
                        .clickable(onClick = onDismiss),
                )
            }
            if (!actionLabel.isNullOrBlank() && onAction != null) {
                OutlinedButton(
                    onClick = onAction,
                    border = BorderStroke(1.dp, c.danger),
                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                ) {
                    Text(actionLabel, color = c.ink, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                }
            }
        }
    }
}

@Composable
fun CompactOutlineButton(
    label: String,
    onClick: () -> Unit,
    enabled: Boolean = true,
    accent: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val c = LocalMiicColors.current
    val bg = when {
        !enabled -> c.subtleSurface
        accent -> c.accent
        else -> c.card
    }
    val fg = when {
        !enabled -> c.ink
        accent -> c.onAccent
        else -> c.ink
    }
    val borderColor = if (accent) c.accent else c.border.copy(alpha = if (enabled) 0.7f else 0.35f)
    Box(
        modifier = modifier
            .clip(RoundedCornerShape(7.dp))
            .background(bg)
            .border(1.dp, borderColor, RoundedCornerShape(7.dp))
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 10.dp, vertical = 8.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = label,
            color = fg,
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
        )
    }
}

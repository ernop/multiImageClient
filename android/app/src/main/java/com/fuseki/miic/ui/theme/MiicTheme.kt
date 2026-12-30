package com.fuseki.miic.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color

/**
 * MultiImageClient palette following Ernest's rules:
 * - Light mode default; opt-in dark mode.
 * - Zero mid-gray UI text: use pure black (#000000) in light mode and crisp #F8FAFF in dark mode,
 *   relying on font size, borders, and semantic colors for visual hierarchy.
 */
data class MiicColors(
    val isDark: Boolean,
    val paper: Color,
    val card: Color,
    val subtleSurface: Color,
    val border: Color,
    val ink: Color,
    val accent: Color,
    val accentSoft: Color,
    val onAccent: Color,
    val success: Color,
    val successSoft: Color,
    val warning: Color,
    val warningSoft: Color,
    val danger: Color,
    val dangerSoft: Color,
    val aveBadge: Color,
    val vibecodersBadge: Color,
)

val LightMiicColors = MiicColors(
    isDark = false,
    paper = Color(0xFFF6F5F0),
    card = Color(0xFFFFFFFF),
    subtleSurface = Color(0xFFECEAE2),
    border = Color(0xFF1F2937),
    ink = Color(0xFF000000),
    accent = Color(0xFF2838B8),
    accentSoft = Color(0xFFE6E9FC),
    onAccent = Color(0xFFFFFFFF),
    success = Color(0xFF126331),
    successSoft = Color(0xFFDEF7E5),
    warning = Color(0xFF92400E),
    warningSoft = Color(0xFFFEF3C7),
    danger = Color(0xFFB91C1C),
    dangerSoft = Color(0xFFFEE2E2),
    aveBadge = Color(0xFF1D4ED8),
    vibecodersBadge = Color(0xFF0F766E),
)

val DarkMiicColors = MiicColors(
    isDark = true,
    paper = Color(0xFF0E1118),
    card = Color(0xFF161B26),
    subtleSurface = Color(0xFF1D2434),
    border = Color(0xFF3E4C6A),
    ink = Color(0xFFF8FAFF),
    accent = Color(0xFF7B93FF),
    accentSoft = Color(0xFF1E294D),
    onAccent = Color(0xFF070B14),
    success = Color(0xFF5EEAA0),
    successSoft = Color(0xFF103424),
    warning = Color(0xFFFCD34D),
    warningSoft = Color(0xFF3A280A),
    danger = Color(0xFFFCA5A5),
    dangerSoft = Color(0xFF451414),
    aveBadge = Color(0xFF7B93FF),
    vibecodersBadge = Color(0xFF5EEAD4),
)

val LocalMiicColors = staticCompositionLocalOf { LightMiicColors }

@Composable
fun MiicTheme(
    darkMode: Boolean,
    content: @Composable () -> Unit,
) {
    val palette = if (darkMode) DarkMiicColors else LightMiicColors
    val m3Scheme = if (darkMode) {
        darkColorScheme(
            primary = palette.accent,
            onPrimary = palette.onAccent,
            background = palette.paper,
            onBackground = palette.ink,
            surface = palette.card,
            onSurface = palette.ink,
            surfaceVariant = palette.subtleSurface,
            onSurfaceVariant = palette.ink,
            outline = palette.border,
            error = palette.danger,
            onError = palette.onAccent,
        )
    } else {
        lightColorScheme(
            primary = palette.accent,
            onPrimary = palette.onAccent,
            background = palette.paper,
            onBackground = palette.ink,
            surface = palette.card,
            onSurface = palette.ink,
            surfaceVariant = palette.subtleSurface,
            onSurfaceVariant = palette.ink,
            outline = palette.border,
            error = palette.danger,
            onError = palette.onAccent,
        )
    }

    CompositionLocalProvider(LocalMiicColors provides palette) {
        MaterialTheme(
            colorScheme = m3Scheme,
            content = content,
        )
    }
}

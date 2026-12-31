package com.fuseki.miic.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.fuseki.miic.data.AppPrefs
import com.fuseki.miic.ui.components.CompactOutlineButton
import com.fuseki.miic.ui.components.ErrorBanner
import com.fuseki.miic.ui.theme.LocalMiicColors

@Composable
fun LoginScreen(
    defaultUrl: String,
    busy: Boolean,
    error: String,
    onDismissError: () -> Unit,
    onSignInWithLink: (String) -> Unit,
    onSignInWithPassword: (url: String, username: String, password: String) -> Unit,
) {
    val c = LocalMiicColors.current
    val clipboard = LocalClipboardManager.current
    var mode by remember { mutableIntStateOf(0) } // 0 = Sign-in link, 1 = Password / URL
    var linkInput by remember { mutableStateOf("") }
    var siteUrl by remember { mutableStateOf(defaultUrl.ifBlank { AppPrefs.DEFAULT_ENTRY_URL }) }
    var username by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(c.paper)
            .statusBarsPadding()
            .navigationBarsPadding()
            .imePadding()
            .verticalScroll(rememberScrollState())
            .padding(20.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Spacer(Modifier.height(12.dp))
        Text(
            text = "MIIC",
            color = c.ink,
            fontSize = 26.sp,
            fontWeight = FontWeight.Bold,
        )
        Text(
            text = "Sign in once to access both AVE and Vibecoders. Your environments are discovered automatically from your account.",
            color = c.ink,
            fontSize = 14.sp,
            lineHeight = 20.sp,
        )

        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            CompactOutlineButton(
                label = "Device sign-in link",
                accent = mode == 0,
                onClick = { mode = 0 },
                modifier = Modifier.weight(1f),
            )
            CompactOutlineButton(
                label = "Password / URL",
                accent = mode == 1,
                onClick = { mode = 1 },
                modifier = Modifier.weight(1f),
            )
        }

        if (error.isNotBlank()) {
            ErrorBanner(message = error, onDismiss = onDismissError)
        }

        Surface(
            color = c.card,
            shape = RoundedCornerShape(10.dp),
            border = BorderStroke(1.dp, c.border.copy(alpha = 0.4f)),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(
                modifier = Modifier.padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (mode == 0) {
                    Text(
                        text = "Paste a sign-in link from Administration → Sign in another device (or a personal login link).",
                        color = c.ink,
                        fontSize = 13.sp,
                    )
                    OutlinedTextField(
                        value = linkInput,
                        onValueChange = { linkInput = it },
                        label = { Text("Sign-in link (including #token)", color = c.ink) },
                        modifier = Modifier.fillMaxWidth(),
                        minLines = 2,
                        maxLines = 4,
                        enabled = !busy,
                    )
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        CompactOutlineButton(
                            label = "Paste",
                            enabled = !busy,
                            onClick = {
                                val text = clipboard.getText()?.text.orEmpty()
                                if (text.isNotBlank()) linkInput = text
                            },
                        )
                        Button(
                            onClick = { onSignInWithLink(linkInput) },
                            enabled = !busy && linkInput.isNotBlank(),
                            modifier = Modifier.weight(1f),
                        ) {
                            Text(if (busy) "Signing in..." else "Sign in with link")
                        }
                    }
                } else {
                    OutlinedTextField(
                        value = siteUrl,
                        onValueChange = { siteUrl = it },
                        label = { Text("Site URL", color = c.ink) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                        enabled = !busy,
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        CompactOutlineButton(
                            label = "Vibecoders URL",
                            enabled = !busy,
                            onClick = { siteUrl = AppPrefs.DEFAULT_ENTRY_URL },
                        )
                        CompactOutlineButton(
                            label = "Local PC",
                            enabled = !busy,
                            onClick = { siteUrl = AppPrefs.LOCAL_PC_URL },
                        )
                    }
                    OutlinedTextField(
                        value = username,
                        onValueChange = { username = it },
                        label = { Text("Username (blank for local PC)", color = c.ink) },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth(),
                        enabled = !busy,
                    )
                    OutlinedTextField(
                        value = password,
                        onValueChange = { password = it },
                        label = { Text("Password (blank for local PC)", color = c.ink) },
                        singleLine = true,
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                        modifier = Modifier.fillMaxWidth(),
                        enabled = !busy,
                    )
                    Button(
                        onClick = { onSignInWithPassword(siteUrl, username, password) },
                        enabled = !busy && siteUrl.isNotBlank(),
                        modifier = Modifier.fillMaxWidth(),
                    ) {
                        Text(if (busy) "Signing in..." else "Sign in")
                    }
                }
            }
        }
    }
}

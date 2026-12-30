package com.fuseki.miic.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import com.fuseki.miic.data.MiicApiClient
import com.fuseki.miic.model.VibecodersPrepareResponse
import com.fuseki.miic.ui.theme.LocalMiicColors

@Composable
fun VibecodersShareDialog(
    prepared: VibecodersPrepareResponse,
    baseUrl: String,
    api: MiicApiClient,
    busy: Boolean,
    onDismiss: () -> Unit,
    onConfirm: () -> Unit,
) {
    val c = LocalMiicColors.current
    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        title = { Text("Post to Vibecoders Discord", color = c.ink, fontWeight = FontWeight.Bold) },
        text = {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (prepared.mediaUrl.isNotBlank()) {
                    AsyncImage(
                        model = api.resolveUrl(baseUrl, prepared.mediaUrl),
                        contentDescription = "Share preview",
                        contentScale = ContentScale.Fit,
                        modifier = Modifier
                            .fillMaxWidth()
                            .heightIn(max = 220.dp)
                            .clip(RoundedCornerShape(8.dp)),
                    )
                }
                Surface(
                    color = c.subtleSurface,
                    shape = RoundedCornerShape(8.dp),
                    border = BorderStroke(1.dp, c.border.copy(alpha = 0.35f)),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Column(modifier = Modifier.padding(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            text = "${prepared.serverName} → #${prepared.channelName}",
                            color = c.ink,
                            fontWeight = FontWeight.Bold,
                            fontSize = 13.sp,
                        )
                        Text("Thread: ${prepared.threadName}", color = c.ink, fontSize = 13.sp)
                        Text(
                            "Public page includes ${prepared.outputCount} output(s)" +
                                (if (prepared.inputCount > 0) ", ${prepared.inputCount} input(s)" else "") +
                                (if (prepared.hasContactSheet) ", contact sheet" else ""),
                            color = c.ink,
                            fontSize = 12.sp,
                        )
                    }
                }
                if (prepared.disclosure.isNotBlank()) {
                    Text(prepared.disclosure, color = c.ink, fontSize = 12.sp)
                }
            }
        },
        confirmButton = {
            Button(onClick = onConfirm, enabled = !busy) {
                Text(if (busy) "Posting..." else "Confirm & post")
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss, enabled = !busy) {
                Text("Cancel")
            }
        },
    )
}

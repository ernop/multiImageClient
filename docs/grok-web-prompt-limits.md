# Grok-web prompt truncation

## Decision — 2026-09-09

The user requires automatic truncation instead of a shortening dialog or rewrite.
Grok-web text-to-image generation sends the longest complete Unicode prefix within 8,192 UTF-8 bytes.
Truncation occurs after prompt composition and before request capture and transmission.
Other generators never truncate; see [prompt-length-limits.md](prompt-length-limits.md) (2026-10-12).
The original composer text remains unchanged.
The composer warns when prompt text plus endpoint additions exceeds this byte budget.

Grok-web edits use grok.com app-chat, not the image WebSocket (checked 2026-10-12).
They send the full prompt, so the composer shows no grok-web notice while grok-web receives the attached image.
The server logs the original and transmitted character counts without logging prompt text there.

The previous cutoff used 8,192 UTF-16 units.
Non-ASCII prompts can exceed 8,192 UTF-8 bytes within that cutoff.
The July 30 boundary observation did not establish how Grok counts Unicode text.
This byte budget is a local policy, not a newly verified provider limit.
Further provider rejections remain visible errors without automatic retries.

## Contract and files

`GET /api/config` exposes `maxPromptUtf8Bytes` for grok-web.
Since 2026-10-12, grok-web publishes no `maxPromptChars`; that field carries other targets' failure limits.
`GrokWebClient.TruncateImagePrompt` applies the byte budget to WebSocket image requests.
`Ui/wwwroot/prompt-limits.js` measures UTF-8 bytes for the notice.
`MultiImageClient.Tests/GrokWebPromptTests.cs` checks ASCII, accented text, CJK text, emoji, and prefix boundaries.

## Single-image default — 2026-12-01

`grok-web pro` (`grok-web`) defaults to single-image output (`enable_side_by_side = false`, 1 image per call) across UI, Showcase, and CLI.
Setting `n > 1` in the UI runs up to 10 separate single-image calls.
Goal loops already keep `GrokWebSideBySide = false` explicitly (`UiGoalLoops.cs`).
CLI runs can opt back into 4-up variants with `--grok-web-side-by-side`.

package com.fuseki.miic.model

/**
 * Kotlin port of MultiImageClient/Ui/wwwroot/prompt-fanout.js.
 * - Any curly-brace group containing an unescaped '|' expands into all combinations.
 * - Brace groups without '|' remain literal.
 * - Escape literal syntax characters with '\{', '\|', '\}'.
 * - Fails closed on unclosed fanout groups, all-empty groups ('{|}'), and expansions > MaxVariants.
 */
object PromptFanout {
    const val MaxVariants = 1000
    const val ConfirmAboveVariants = 16

    data class ExpansionResult(
        val ok: Boolean,
        val hasFanout: Boolean,
        val variants: List<String> = emptyList(),
        val error: String = "",
    )

    private data class Piece(
        val text: String,
        val isEmptyOption: Boolean = false,
        val hadLeadingSpace: Boolean = false,
        val hadEmptyTail: Boolean = false,
        val pendingTrailingSpace: Boolean = false,
    )

    private data class ParseResult(
        val pieces: List<Piece>,
        val nextIndex: Int,
        val hasFanout: Boolean,
    )

    private class FanoutParseException(message: String) : Exception(message)

    fun expand(raw: String): ExpansionResult {
        if (!raw.contains('{') && !raw.contains('\\')) {
            return ExpansionResult(ok = true, hasFanout = false, variants = listOf(raw))
        }
        return try {
            val parsed = parseSequence(raw, 0, stopAtPipeOrClose = false)
            val variants = parsed.pieces.map { p ->
                var out = p.text
                if (p.pendingTrailingSpace && out.isNotEmpty() && !out.last().isWhitespace()) {
                    out += " "
                }
                out
            }
            if (!parsed.hasFanout) {
                ExpansionResult(ok = true, hasFanout = false, variants = listOf(variants.firstOrNull() ?: raw))
            } else {
                ExpansionResult(ok = true, hasFanout = true, variants = variants)
            }
        } catch (ex: FanoutParseException) {
            ExpansionResult(ok = false, hasFanout = true, error = ex.message ?: "Invalid fanout syntax.")
        }
    }

    private fun parseSequence(src: String, start: Int, stopAtPipeOrClose: Boolean): ParseResult {
        var i = start
        var pieces = listOf(Piece(""))
        var hasFanout = false
        val literal = StringBuilder()

        fun flushLiteral() {
            if (literal.isEmpty()) return
            val chunk = literal.toString()
            literal.clear()
            pieces = combineAll(pieces, listOf(Piece(chunk)))
        }

        while (i < src.length) {
            val ch = src[i]
            if (ch == '\\' && i + 1 < src.length) {
                val next = src[i + 1]
                if (next == '{' || next == '|' || next == '}') {
                    literal.append(next)
                    i += 2
                    continue
                }
            }
            if (stopAtPipeOrClose && (ch == '|' || ch == '}')) {
                break
            }
            if (ch == '{') {
                val group = parseGroup(src, i)
                if (group != null) {
                    flushLiteral()
                    hasFanout = hasFanout || group.hasFanout
                    pieces = combineAll(pieces, group.pieces)
                    i = group.nextIndex
                    continue
                }
            }
            literal.append(ch)
            i += 1
        }
        flushLiteral()
        return ParseResult(pieces = pieces, nextIndex = i, hasFanout = hasFanout)
    }

    private fun parseGroup(src: String, openIndex: Int): ParseResult? {
        // Scan for matching closing brace and detect whether an unescaped top-level '|' exists.
        var depth = 0
        var hasTopLevelPipe = false
        var closeIndex = -1
        var i = openIndex
        while (i < src.length) {
            val ch = src[i]
            if (ch == '\\' && i + 1 < src.length && src[i + 1] in charArrayOf('{', '|', '}')) {
                i += 2
                continue
            }
            if (ch == '{') {
                depth += 1
            } else if (ch == '}') {
                depth -= 1
                if (depth == 0) {
                    closeIndex = i
                    break
                }
            } else if (ch == '|' && depth == 1) {
                hasTopLevelPipe = true
            }
            i += 1
        }
        if (closeIndex < 0) {
            // Check whether there is a '|' inside this unclosed brace group; if so fail closed.
            var scan = openIndex + 1
            while (scan < src.length) {
                val c = src[scan]
                if (c == '\\' && scan + 1 < src.length) {
                    scan += 2
                    continue
                }
                if (c == '|') {
                    throw FanoutParseException("Unclosed '{a|b}' fanout group.")
                }
                scan += 1
            }
            return null
        }
        if (!hasTopLevelPipe) {
            return null
        }

        // Parse each '|'-delimited branch inside openIndex+1 .. closeIndex-1.
        val branchPieces = mutableListOf<Piece>()
        var cursor = openIndex + 1
        while (cursor <= closeIndex) {
            val branchStart = cursor
            val parsed = parseSequence(src, cursor, stopAtPipeOrClose = true)
            val rawBranch = src.substring(branchStart, parsed.nextIndex)
            val allEmpty = parsed.pieces.all { it.text.trim().isEmpty() }
            if (allEmpty) {
                branchPieces.add(
                    Piece(
                        text = "",
                        isEmptyOption = true,
                        hadLeadingSpace = rawBranch.firstOrNull()?.isWhitespace() == true,
                    ),
                )
            } else {
                for (bp in parsed.pieces) {
                    val trimmed = bp.text.trim()
                    val leadingSpace = bp.text.firstOrNull()?.isWhitespace() == true
                    val trailingSpace = bp.text.lastOrNull()?.isWhitespace() == true
                    branchPieces.add(
                        Piece(
                            text = trimmed,
                            isEmptyOption = trimmed.isEmpty(),
                            hadLeadingSpace = leadingSpace,
                            pendingTrailingSpace = trailingSpace,
                        ),
                    )
                }
            }
            if (branchPieces.size > MaxVariants) {
                throw FanoutParseException("Prompt fanout exceeds the $MaxVariants-variant limit.")
            }
            if (parsed.nextIndex >= closeIndex) break
            cursor = parsed.nextIndex + 1 // skip '|'
        }

        if (branchPieces.all { it.isEmptyOption }) {
            throw FanoutParseException("Empty fanout group '{|}' has no non-empty options.")
        }

        return ParseResult(
            pieces = branchPieces,
            nextIndex = closeIndex + 1,
            hasFanout = true,
        )
    }

    private fun combineAll(prefixes: List<Piece>, options: List<Piece>): List<Piece> {
        val total = prefixes.size.toLong() * options.size.toLong()
        if (total > MaxVariants) {
            throw FanoutParseException("Prompt fanout produces $total variants (limit $MaxVariants).")
        }
        val out = ArrayList<Piece>(total.toInt())
        for (prefix in prefixes) {
            for (option in options) {
                out.add(combineOne(prefix, option))
            }
        }
        return out
    }

    private fun combineOne(prefix: Piece, option: Piece): Piece {
        var text = prefix.text
        var piece = option.text
        if (option.isEmptyOption) {
            return Piece(
                text = text,
                hadEmptyTail = true,
                pendingTrailingSpace = prefix.pendingTrailingSpace,
            )
        }
        if (prefix.pendingTrailingSpace && piece.isNotEmpty() && !piece.first().isWhitespace() && text.isNotEmpty() && !text.last().isWhitespace()) {
            text += " "
        }
        if (option.hadLeadingSpace && text.isNotEmpty() && !text.last().isWhitespace() && piece.isNotEmpty() && !piece.first().isWhitespace()) {
            piece = " $piece"
        }
        if (prefix.hadEmptyTail && text.endsWith(" ") && piece.startsWith(" ")) {
            piece = piece.substring(1)
        }
        return Piece(
            text = text + piece,
            hadEmptyTail = false,
            pendingTrailingSpace = option.pendingTrailingSpace,
        )
    }
}

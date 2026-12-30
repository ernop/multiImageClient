package com.fuseki.miic.model

/**
 * Kotlin port of MultiImageClient/Ui/wwwroot/prompt-characters.js for @Name auto-expansion.
 * First @Name becomes "Name (description)"; repeated @Name tags strip '@'.
 * Collects referenced characters so their saved reference photos can be attached automatically.
 */
object PromptCharacters {
    data class ExpandedPrompt(
        val text: String,
        val referencedCharacters: List<SubjectTagDto>,
    )

    private val possessiveRegex = Regex("^['\u2019]s(?![\\p{L}\\p{N}_])")
    private val describedAfterRegex = Regex("^\\s*\\(")

    fun expandAtTags(prompt: String, characters: List<SubjectTagDto>): ExpandedPrompt {
        if (!prompt.contains('@') || characters.isEmpty()) {
            return ExpandedPrompt(prompt, emptyList())
        }
        val ordered = characters
            .filter { it.name.trim().isNotEmpty() }
            .sortedWith(
                compareByDescending<SubjectTagDto> { it.name.trim().length }
                    .thenBy { if (it.isOwner) 0 else 1 },
            )

        data class MatchSpan(
            val atIndex: Int,
            val start: Int,
            val end: Int,
            val insertAt: Int,
            val matchedText: String,
            val character: SubjectTagDto,
            val described: Boolean,
        )

        val taken = mutableListOf<IntRange>()
        val matches = mutableListOf<MatchSpan>()

        for (character in ordered) {
            val regex = buildNameRegex(character.name)
            for (m in regex.findAll(prompt)) {
                val start = m.range.first
                val end = m.range.last + 1
                if (!isAtBoundary(prompt, start - 1)) continue
                if (end < prompt.length && isWordChar(prompt[end])) continue
                val atIndex = start - 1
                if (taken.any { atIndex <= it.last && end - 1 >= it.first }) continue
                taken.add(atIndex until end)
                val insertAt = possessiveEnd(prompt, end)
                val described = describedAfterRegex.containsMatchIn(prompt.substring(insertAt))
                matches.add(
                    MatchSpan(
                        atIndex = atIndex,
                        start = start,
                        end = end,
                        insertAt = insertAt,
                        matchedText = m.value,
                        character = character,
                        described = described,
                    ),
                )
            }
        }

        if (matches.isEmpty()) {
            return ExpandedPrompt(prompt, emptyList())
        }

        matches.sortBy { it.atIndex }
        val seenIds = LinkedHashSet<String>()
        val referenced = mutableListOf<SubjectTagDto>()
        val sb = StringBuilder(prompt.length + 256)
        var cursor = 0

        for (m in matches) {
            sb.append(prompt, cursor, m.atIndex)
            val firstTime = seenIds.add(m.character.id)
            if (firstTime) {
                referenced.add(m.character)
            }
            val desc = m.character.description.trim()
            sb.append(prompt, m.start, m.insertAt)
            if (firstTime && !m.described && desc.isNotEmpty()) {
                sb.append(" (").append(desc).append(")")
            }
            cursor = m.insertAt
        }
        sb.append(prompt, cursor, prompt.length)
        return ExpandedPrompt(sb.toString(), referenced)
    }

    private fun isWordChar(ch: Char): Boolean = ch.isLetterOrDigit() || ch == '_'

    private fun isAtBoundary(text: String, atIndex: Int): Boolean {
        if (atIndex < 0 || text[atIndex] != '@') return false
        if (atIndex == 0) return true
        val prev = text[atIndex - 1]
        return !isWordChar(prev) && prev != '@'
    }

    private fun possessiveEnd(text: String, end: Int): Int {
        val slice = text.substring(end, minOf(text.length, end + 3))
        val m = possessiveRegex.find(slice)
        return if (m != null) end + m.value.length else end
    }

    private fun buildNameRegex(name: String): Regex {
        val sb = StringBuilder()
        var inSpace = false
        for (ch in name.trim()) {
            if (ch.isWhitespace()) {
                if (!inSpace) {
                    sb.append("\\s+")
                    inSpace = true
                }
            } else {
                inSpace = false
                if (ch == '\'' || ch == '\u2019') {
                    sb.append("['\u2019]")
                } else {
                    sb.append(Regex.escape(ch.toString()))
                }
            }
        }
        return Regex(sb.toString(), RegexOption.IGNORE_CASE)
    }
}

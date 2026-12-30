package com.fuseki.miic

import com.fuseki.miic.model.PromptCharacters
import com.fuseki.miic.model.SubjectTagDto
import org.junit.Assert.*
import org.junit.Test

class PromptCharactersTest {
    private val chars = listOf(
        SubjectTagDto(id = "1", name = "Ernie", description = "tall man with glasses", hasImage = true, imageUrl = "api/prompt/subjects/1/image"),
        SubjectTagDto(id = "2", name = "Jing", description = "smiling woman"),
        SubjectTagDto(id = "3", name = "Jing Li", description = "full name override"),
    )

    @Test
    fun expandsFirstOccurrenceAndStripsAtOnRepeat() {
        val res = PromptCharacters.expandAtTags("@Ernie walks with @Ernie's dog", chars)
        assertEquals("Ernie (tall man with glasses) walks with Ernie's dog", res.text)
        assertEquals(listOf("1"), res.referencedCharacters.map { it.id })
    }

    @Test
    fun prefersLongestNameFirst() {
        val res = PromptCharacters.expandAtTags("Portrait of @Jing Li and @Jing", chars)
        assertEquals("Portrait of Jing Li (full name override) and Jing (smiling woman)", res.text)
        assertEquals(listOf("3", "2"), res.referencedCharacters.map { it.id })
    }

    @Test
    fun ignoresEmailLikeAtAndAlreadyDescribed() {
        val res = PromptCharacters.expandAtTags("email test@Ernie and @Ernie (custom desc)", chars)
        assertEquals("email test@Ernie and Ernie (custom desc)", res.text)
    }
}

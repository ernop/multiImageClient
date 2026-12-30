package com.fuseki.miic

import com.fuseki.miic.model.PromptFanout
import org.junit.Assert.*
import org.junit.Test

class PromptFanoutTest {
    @Test
    fun expandsSimpleAndCartesianGroups() {
        val res = PromptFanout.expand("a {red|blue} {cat|dog}")
        assertTrue(res.ok)
        assertTrue(res.hasFanout)
        assertEquals(
            listOf("a red cat", "a red dog", "a blue cat", "a blue dog"),
            res.variants,
        )
    }

    @Test
    fun preservesBracesWithoutPipeAndBarePipes() {
        val r1 = PromptFanout.expand("JSON {key: value} sign OPEN | 24 HRS")
        assertTrue(r1.ok)
        assertFalse(r1.hasFanout)
        assertEquals(listOf("JSON {key: value} sign OPEN | 24 HRS"), r1.variants)
    }

    @Test
    fun handlesEmptyBranchWithoutDoubleSpaces() {
        val res = PromptFanout.expand("a {small|} fox")
        assertTrue(res.ok)
        assertEquals(listOf("a small fox", "a fox"), res.variants)
    }

    @Test
    fun supportsEscapedSyntaxCharacters() {
        val res = PromptFanout.expand("""literal \{a\|b\} and {1|2}""")
        assertTrue(res.ok)
        assertEquals(listOf("literal {a|b} and 1", "literal {a|b} and 2"), res.variants)
    }

    @Test
    fun failsClosedOnUnclosedAndEmptyGroups() {
        assertFalse(PromptFanout.expand("broken {a|b").ok)
        assertFalse(PromptFanout.expand("empty {|}").ok)
    }

    @Test
    fun failsClosedAboveMaxVariants() {
        val huge = (1..11).joinToString(" ") { "{a|b}" } // 2^11 = 2048 > 1000
        val res = PromptFanout.expand(huge)
        assertFalse(res.ok)
    }
}

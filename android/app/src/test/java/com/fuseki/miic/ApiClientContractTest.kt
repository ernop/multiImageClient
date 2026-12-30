package com.fuseki.miic

import com.fuseki.miic.data.ApiException
import com.fuseki.miic.data.ClientInstanceStaleException
import com.fuseki.miic.data.MiicApiClient
import com.fuseki.miic.model.GenRunStatus
import com.fuseki.miic.model.HiddenImageDto
import com.fuseki.miic.model.JobMetadataDto
import com.fuseki.miic.model.JobReducer
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.*
import org.junit.Test

class ApiClientContractTest {
    private val api = MiicApiClient(OkHttpClient())

    @Test
    fun resolveUrlPreservesSubpathAndLeavesB2Untouched() {
        val base = "https://multiimageclient.alpha.fuseki.net/vibecoders-ai-generation/"
        assertEquals(
            "https://multiimageclient.alpha.fuseki.net/vibecoders-ai-generation/api/jobs/abc/images/gpt2/0",
            api.resolveUrl(base, "/api/jobs/abc/images/gpt2/0"),
        )
        assertEquals(
            "https://f005.backblazeb2.com/file/bucket/img.png",
            api.resolveUrl(base, "https://f005.backblazeb2.com/file/bucket/img.png"),
        )
        assertEquals(
            "https://multiimageclient.alpha.fuseki.net/vibecoders-ai-generation/api/jobs/abc/images/gpt2/0?thumb=1",
            api.resolveCardThumbUrl(base, "/api/jobs/abc/images/gpt2/0"),
        )
        assertEquals(
            "https://multiimageclient.alpha.fuseki.net/vibecoders-ai-generation/api/jobs/abc/images/gpt2/0?thumb=1",
            api.resolveCardThumbUrl(
                base,
                "https://f005.backblazeb2.com/file/bucket/img.png",
                "/api/jobs/abc/images/gpt2/0?thumb=1",
            ),
        )
    }

    @Test
    fun parsesEnvironmentJsAndAutoDiscoversBothEnvironments() {
        val js = """
            window.MicEnvironment={"id":"vibecoders-ai-generation","name":"Vibecoders AI Generation","environments":[{"id":"original","name":"AVE","url":"/example-ave-slug/"},{"id":"vibecoders-ai-generation","name":"Vibecoders AI Generation","url":"/vibecoders-ai-generation/"}],"role":"admin","user":"ernie","identity":"0123456789abcdef0123456789abcdef"};
            (() => { console.log("storage"); })();
        """.trimIndent()
        val parsed = api.parseEnvironmentJs(js)
        assertNotNull(parsed)
        assertEquals("vibecoders-ai-generation", parsed!!.id)
        assertEquals("admin", parsed.role)
        assertEquals(2, parsed.environments.size)
        assertEquals("original", parsed.environments[0].id)
        assertEquals("/example-ave-slug/", parsed.environments[0].url)
    }

    @Test
    fun parsesOwnerDeviceAndMemberLoginLinksOnly() {
        val token43 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijk012345"
        assertEquals(43, token43.length)
        val ownerLink = "https://multiimageclient.alpha.fuseki.net/vibecoders-ai-generation/enter.html#owner.$token43"
        val parsedOwner = api.parseLoginLink(ownerLink)
        assertNotNull(parsedOwner)
        assertEquals("https://multiimageclient.alpha.fuseki.net/vibecoders-ai-generation/", parsedOwner!!.baseUrl)
        assertEquals("owner.$token43", parsedOwner.token)

        val memberLink = "https://multiimageclient.alpha.fuseki.net/vibecoders-ai-generation/enter.html#0123456789abcdef0123456789abcdef.$token43"
        assertNotNull(api.parseLoginLink(memberLink))

        assertNull(api.parseLoginLink("https://multiimageclient.alpha.fuseki.net/vibecoders-ai-generation/enter.html"))
        assertNull(api.parseLoginLink("https://multiimageclient.alpha.fuseki.net/vibecoders-ai-generation/enter.html#bad"))
    }

    @Test
    fun detectsStaleClientInstanceOnWakeupAndFailsClosedOnNonJson() = runTest {
        val server = MockWebServer()
        server.start()
        try {
            val baseUrl = server.url("/subpath/").toString()

            // 1. Stale clientInstanceId (AVE wakeup from 15-min idle sleep)
            server.enqueue(
                MockResponse()
                    .setResponseCode(401)
                    .addHeader("X-Mic-Client-Instance-Stale", "1")
                    .setBody("""{"error":"client reload required"}"""),
            )
            var staleCaught = false
            try {
                api.pollEvents(baseUrl, "id123", 0, "", "old-instance")
            } catch (_: ClientInstanceStaleException) {
                staleCaught = true
            }
            assertTrue("Expected ClientInstanceStaleException", staleCaught)

            // 2. Non-JSON nginx error body fails closed cleanly with ApiException
            server.enqueue(
                MockResponse()
                    .setResponseCode(502)
                    .setBody("<html><body>502 Bad Gateway</body></html>"),
            )
            var apiErr: ApiException? = null
            try {
                api.fetchConfig(baseUrl, "id123")
            } catch (ex: ApiException) {
                apiErr = ex
            }
            assertNotNull(apiErr)
            assertEquals(502, apiErr!!.statusCode)
        } finally {
            server.shutdown()
        }
    }

    @Test
    fun jobReducerAppliesLiveLifecycleAndVisibility() {
        val labels = mapOf("gpt26" to "GPT Image 2.6", "nb3" to "Nano Banana 3")
        val meta = JobMetadataDto(
            id = "j1",
            prompt = "sunset bridge",
            user = "ernie",
            gens = listOf("gpt26", "nb3"),
            createdAtUnixMs = 1700000000000L,
        )
        var job = JobReducer.fromMetadata(meta, labels)
        assertEquals(GenRunStatus.QUEUED, job.outputs["gpt26"]?.status)

        val startEv = Json.parseToJsonElement("""{"type":"gen-start","gen":"gpt26"}""").jsonObject
        job = JobReducer.applyEvent(job, startEv, labels)
        assertEquals(GenRunStatus.RUNNING, job.outputs["gpt26"]?.status)

        val partialEv = Json.parseToJsonElement(
            """{"type":"gen-partial","gen":"gpt26","partialIndex":1,"url":"/api/jobs/j1/images/gpt26/0"}""",
        ).jsonObject
        job = JobReducer.applyEvent(job, partialEv, labels)
        assertEquals("/api/jobs/j1/images/gpt26/0", job.outputs["gpt26"]?.partialUrl)

        val resultEv = Json.parseToJsonElement(
            """{"type":"gen-result","gen":"gpt26","ok":true,"images":["/api/jobs/j1/images/gpt26/0"],"thumbs":["/api/jobs/j1/images/gpt26/0?thumb=1"],"size":"1536x1024","ms":4200,"cost":0.04}""",
        ).jsonObject
        job = JobReducer.applyEvent(job, resultEv, labels)
        assertEquals(GenRunStatus.DONE, job.outputs["gpt26"]?.status)
        assertEquals(listOf("/api/jobs/j1/images/gpt26/0"), job.outputs["gpt26"]?.images)
        assertNull(job.outputs["gpt26"]?.partialUrl)

        val doneEv = Json.parseToJsonElement("""{"type":"job-done"}""").jsonObject
        job = JobReducer.applyEvent(job, doneEv, labels)
        assertTrue(job.done)

        val hiddenMap = JobReducer.applyVisibility(
            mapOf("j1" to job),
            hiddenPromptIds = emptyList(),
            hiddenImages = listOf(HiddenImageDto(jobId = "j1", generator = "gpt26", imageIndex = 0)),
        )
        assertEquals(listOf(""), hiddenMap["j1"]?.outputs?.get("gpt26")?.images)

        val hiddenPromptMap = JobReducer.applyVisibility(
            mapOf("j1" to job),
            hiddenPromptIds = listOf("j1"),
            hiddenImages = emptyList(),
        )
        assertTrue(hiddenPromptMap.isEmpty())
    }
}

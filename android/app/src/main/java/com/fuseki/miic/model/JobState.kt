package com.fuseki.miic.model

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull

enum class GenRunStatus {
    QUEUED,
    RUNNING,
    DONE,
    ERROR,
}

data class DescribeTextResult(
    val inputIndex: Int,
    val text: String,
    val rawText: String = "",
)

data class GeneratorOutputState(
    val key: String,
    val label: String,
    val status: GenRunStatus = GenRunStatus.QUEUED,
    val images: List<String> = emptyList(),
    val thumbs: List<String> = emptyList(),
    val partialUrl: String? = null,
    val partialTick: Int = 0,
    val mediaType: String = "",
    val resultKind: String = "image",
    val texts: List<DescribeTextResult> = emptyList(),
    val size: String = "",
    val elapsedMs: Long = 0L,
    val costUsd: Double = 0.0,
    val error: String = "",
    val errorHint: String = "",
    val errorHintUrl: String = "",
    val provisional: Boolean = false,
)

data class JobItemState(
    val id: String,
    val prompt: String,
    val user: String,
    val createdAtUnixMs: Long,
    val gens: List<String>,
    val hasImage: Boolean,
    val inputCount: Int,
    val done: Boolean,
    val canHide: Boolean,
    val split: JobSplitMetadata? = null,
    val rewrite: JobRewriteMetadata? = null,
    val describeViz: JobDescribeVizMetadata? = null,
    val outputs: Map<String, GeneratorOutputState> = emptyMap(),
    val gridUrl: String? = null,
    val shape: String = "",
    val detail: String = "",
    val hidden: Boolean = false,
) {
    val inputUrls: List<String>
        get() = if (inputCount > 0) {
            (0 until inputCount).map { idx -> "/api/jobs/$id/images/input/$idx" }
        } else if (hasImage) {
            listOf("/api/jobs/$id/images/input/0")
        } else {
            emptyList()
        }

    val isRunning: Boolean
        get() = !done && outputs.values.any { it.status == GenRunStatus.QUEUED || it.status == GenRunStatus.RUNNING }

    val totalCostUsd: Double
        get() = outputs.values.sumOf { it.costUsd }
}

/**
 * Unified item shown in the native edge-to-edge FullscreenViewer, supporting both
 * Feed/Archive/Favorites images and AI Art Studio pages.
 */
data class ViewerItem(
    val id: String,
    val groupId: String,
    val imageUrl: String,
    val thumbUrl: String,
    val title: String,
    val subtitle: String,
    val prompt: String,
    val creator: String = "",
    val createdAtLabel: String = "",
    val sizeLabel: String = "",
    val isVideo: Boolean = false,
    val resultKind: String = "image",
    val textContent: String = "",
    // Feed / Archive fields
    val jobId: String? = null,
    val generatorKey: String? = null,
    val imageIndex: Int? = null,
    val canHide: Boolean = false,
    // Studio fields
    val studioCreationId: String? = null,
    val studioPageIndex: Int? = null,
)

object JobReducer {
    fun fromMetadata(
        meta: JobMetadataDto,
        generatorLabels: Map<String, String>,
    ): JobItemState {
        val initialOutputs = meta.gens.associateWith { key ->
            GeneratorOutputState(
                key = key,
                label = generatorLabels[key] ?: key,
                status = if (meta.done) GenRunStatus.DONE else GenRunStatus.QUEUED,
            )
        }
        return JobItemState(
            id = meta.id,
            prompt = meta.prompt,
            user = meta.user.ifBlank { meta.originalUser },
            createdAtUnixMs = meta.createdAtUnixMs,
            gens = meta.gens,
            hasImage = meta.hasImage,
            inputCount = meta.inputCount,
            done = meta.done,
            canHide = meta.canHide,
            split = meta.split,
            rewrite = meta.rewrite,
            describeViz = meta.describeViz,
            outputs = initialOutputs,
        )
    }

    fun applyEvent(
        job: JobItemState,
        event: JsonObject,
        generatorLabels: Map<String, String>,
    ): JobItemState {
        val type = event.str("type")
        return when (type) {
            "accepted" -> {
                val shape = event.str("shape").ifBlank { job.shape }
                val detail = event.str("detail").ifBlank { job.detail }
                job.copy(shape = shape, detail = detail)
            }
            "job-queued", "job-start" -> job.copy(done = false)
            "gen-queued" -> {
                val gen = event.str("gen")
                if (gen.isEmpty()) job else updateOutput(job, gen, generatorLabels) {
                    if (it.status == GenRunStatus.DONE && !it.provisional) it
                    else it.copy(status = GenRunStatus.QUEUED)
                }
            }
            "gen-start" -> {
                val gen = event.str("gen")
                if (gen.isEmpty()) job else updateOutput(job, gen, generatorLabels) {
                    if (it.status == GenRunStatus.DONE && !it.provisional) it
                    else it.copy(status = GenRunStatus.RUNNING)
                }
            }
            "gen-partial" -> {
                val gen = event.str("gen")
                val url = event.str("url")
                val tick = event.int("partialIndex") ?: (job.outputs[gen]?.partialTick ?: 0) + 1
                if (gen.isEmpty() || url.isEmpty()) job else updateOutput(job, gen, generatorLabels) {
                    if (it.status == GenRunStatus.DONE && !it.provisional) it
                    else it.copy(status = GenRunStatus.RUNNING, partialUrl = url, partialTick = tick)
                }
            }
            "gen-result" -> {
                val gen = event.str("gen")
                if (gen.isEmpty()) return job
                val ok = event.bool("ok") == true
                val provisional = event.bool("provisional") == true
                val label = event.str("label").ifBlank { generatorLabels[gen] ?: gen }
                val images = event.strList("images")
                val thumbs = event.strList("thumbs")
                val mediaType = event.str("mediaType")
                val resultKind = event.str("resultKind").ifBlank { "image" }
                val size = event.str("size")
                val elapsedMs = event.long("ms") ?: 0L
                val cost = event.dbl("cost") ?: 0.0
                val error = event.str("error")
                val errorHint = event.str("errorHint")
                val errorHintUrl = event.str("errorHintUrl")
                val texts = parseDescribeTexts(event["texts"] as? JsonArray)
                updateOutput(job, gen, generatorLabels) {
                    it.copy(
                        label = label,
                        status = when {
                            provisional -> GenRunStatus.RUNNING
                            ok -> GenRunStatus.DONE
                            else -> GenRunStatus.ERROR
                        },
                        images = if (images.isNotEmpty()) images else it.images,
                        thumbs = if (thumbs.isNotEmpty()) thumbs else it.thumbs,
                        partialUrl = if (!provisional && ok) null else it.partialUrl,
                        mediaType = mediaType.ifBlank { it.mediaType },
                        resultKind = resultKind,
                        texts = if (texts.isNotEmpty()) texts else it.texts,
                        size = size.ifBlank { it.size },
                        elapsedMs = elapsedMs,
                        costUsd = cost,
                        error = if (ok) "" else error,
                        errorHint = if (ok) "" else errorHint,
                        errorHintUrl = if (ok) "" else errorHintUrl,
                        provisional = provisional,
                    )
                }
            }
            "grid" -> {
                val url = event.str("url")
                if (url.isNotEmpty()) job.copy(gridUrl = url) else job
            }
            "job-done" -> job.copy(done = true)
            "job-deleted" -> job.copy(hidden = true)
            else -> job
        }
    }

    fun applyVisibility(
        jobs: Map<String, JobItemState>,
        hiddenPromptIds: List<String>,
        hiddenImages: List<HiddenImageDto>,
    ): Map<String, JobItemState> {
        if (hiddenPromptIds.isEmpty() && hiddenImages.isEmpty()) return jobs
        val hiddenPrompts = hiddenPromptIds.toSet()
        val hiddenImagesByJob = hiddenImages.groupBy { it.jobId }
        val result = LinkedHashMap<String, JobItemState>(jobs.size)
        for ((id, job) in jobs) {
            if (id in hiddenPrompts) continue
            val hiddenImgs = hiddenImagesByJob[id]
            if (hiddenImgs.isNullOrEmpty()) {
                result[id] = job
            } else {
                val updatedOutputs = job.outputs.mapValues { (gen, out) ->
                    val hiddenIdx = hiddenImgs.filter { it.generator == gen }.map { it.imageIndex }.toSet()
                    if (hiddenIdx.isEmpty()) out
                    else out.copy(
                        images = out.images.mapIndexed { idx, u -> if (idx in hiddenIdx) "" else u },
                        thumbs = out.thumbs.mapIndexed { idx, u -> if (idx in hiddenIdx) "" else u },
                    )
                }
                result[id] = job.copy(outputs = updatedOutputs, gridUrl = null)
            }
        }
        return result
    }

    private fun updateOutput(
        job: JobItemState,
        gen: String,
        generatorLabels: Map<String, String>,
        transform: (GeneratorOutputState) -> GeneratorOutputState,
    ): JobItemState {
        val current = job.outputs[gen] ?: GeneratorOutputState(
            key = gen,
            label = generatorLabels[gen] ?: gen,
        )
        val updated = LinkedHashMap(job.outputs)
        updated[gen] = transform(current)
        val gens = if (gen in job.gens) job.gens else job.gens + gen
        return job.copy(gens = gens, outputs = updated)
    }

    private fun parseDescribeTexts(array: JsonArray?): List<DescribeTextResult> {
        if (array == null) return emptyList()
        return array.mapIndexedNotNull { idx, elem ->
            val obj = elem as? JsonObject ?: return@mapIndexedNotNull null
            val inputIdx = obj.int("inputIndex") ?: idx
            val text = obj.str("text").ifBlank { obj.str("description") }
            val raw = obj.str("rawText")
            if (text.isBlank() && raw.isBlank()) null
            else DescribeTextResult(inputIndex = inputIdx, text = text.ifBlank { raw }, rawText = raw)
        }
    }

    private fun JsonObject.str(key: String): String =
        (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: ""

    private fun JsonObject.bool(key: String): Boolean? =
        (this[key] as? JsonPrimitive)?.booleanOrNull

    private fun JsonObject.int(key: String): Int? =
        (this[key] as? JsonPrimitive)?.intOrNull

    private fun JsonObject.long(key: String): Long? =
        (this[key] as? JsonPrimitive)?.longOrNull

    private fun JsonObject.dbl(key: String): Double? =
        (this[key] as? JsonPrimitive)?.doubleOrNull

    private fun JsonObject.strList(key: String): List<String> {
        val arr = this[key] as? JsonArray ?: return emptyList()
        return arr.mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
    }
}

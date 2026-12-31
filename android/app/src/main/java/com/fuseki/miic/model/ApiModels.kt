package com.fuseki.miic.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

@Serializable
data class EnvironmentChoice(
    val id: String,
    val name: String,
    val url: String,
)

@Serializable
data class MicEnvironmentConfig(
    val id: String = "",
    val name: String = "",
    val environments: List<EnvironmentChoice> = emptyList(),
    val role: String = "normal",
    val legacyStorage: Boolean = false,
    val adminUrl: String? = null,
    val goalLoops: Boolean = true,
    val video: Boolean = true,
    val promptRewrite: Boolean = true,
    val vibecodersSharing: Boolean = true,
    val nightFilter: Boolean = true,
    val user: String = "",
    val identity: String = "",
)

@Serializable
data class SavedEnvironment(
    val id: String,
    val name: String,
    val baseUrl: String,
    val isCustom: Boolean = false,
)

@Serializable
data class ApiErrorPayload(
    val error: String = "",
    val code: String = "",
    val incompatibleGenerators: List<String> = emptyList(),
)

@Serializable
data class ConfigResponse(
    val generators: List<GeneratorConfig> = emptyList(),
    val standardGeneratorGroups: List<StandardGeneratorGroup> = emptyList(),
    val shapes: List<ShapeConfig> = emptyList(),
    val details: List<DetailConfig> = emptyList(),
    val videoGeneration: AvailabilityBlock? = null,
    val claudeAdvice: ClaudeAdviceConfig? = null,
    val promptRewrites: List<PromptRewriteModelConfig> = emptyList(),
    val promptCondense: PromptCondenseConfig? = null,
    val promptSplit: PromptSplitConfig? = null,
    val promptAssistantModels: List<PromptAssistantModelConfig> = emptyList(),
    val promptAssistantDefaults: PromptAssistantDefaults? = null,
    val generatorPreferences: GeneratorPreferencesDto? = null,
    val describe: DescribeConfig? = null,
    val studioFeedback: StudioFeedbackConfig? = null,
    val rewriteVisual: RewriteVisualConfig? = null,
    val defaults: ComposerDefaultsConfig? = null,
    val clientInstanceId: String = "",
    val build: BuildInfoConfig? = null,
    val auth: AuthConfig? = null,
    val vibecoders: AvailabilityBlock? = null,
    val shareLinks: AvailabilityBlock? = null,
    val promptArchive: AdminSubpageConfig? = null,
    val studio: StudioConfig? = null,
)

@Serializable
data class GeneratorConfig(
    val key: String,
    val label: String,
    val detail: String = "",
    val standardGroupIds: List<String> = emptyList(),
    val available: Boolean = false,
    val availabilityProblem: String? = null,
    val imageCapable: Boolean = false,
    val imageAspectOverride: Boolean = true,
    val sketchCapable: Boolean = false,
    val kind: String = "image",
    val requiresImage: Boolean = false,
    val maxPromptChars: Int? = null,
    val maxImagePromptChars: Int? = null,
    val maxPromptUtf8Bytes: Int? = null,
    val maxInputImages: Int? = null,
    val defaultOn: Boolean = false,
)

@Serializable
data class StandardGeneratorGroup(
    val id: String,
    val name: String,
)

@Serializable
data class ShapeConfig(
    val key: String,
    val label: String,
    val inputLabel: String = "",
    val text: String = "",
    val ratio: String = "",
)

@Serializable
data class DetailConfig(
    val key: String,
    val label: String,
)

@Serializable
data class AvailabilityBlock(
    val available: Boolean = false,
    val availabilityProblem: String? = null,
)

@Serializable
data class PresetOption(
    val id: String,
    val name: String,
    val text: String,
)

@Serializable
data class ClaudeAdviceConfig(
    val available: Boolean = false,
    val availabilityProblem: String? = null,
    val key: String = "",
    val model: String = "",
    val label: String = "",
    val rewritePresets: List<PresetOption> = emptyList(),
)

@Serializable
data class PromptRewriteModelConfig(
    val key: String,
    val model: String,
    val label: String,
    val available: Boolean = false,
    val availabilityProblem: String? = null,
)

@Serializable
data class PromptCondenseConfig(
    val key: String = "",
    val model: String = "",
    val label: String = "",
    val available: Boolean = false,
    val availabilityProblem: String? = null,
    val minCondensedPromptChars: Int = 200,
)

@Serializable
data class PromptSplitConfig(
    val available: Boolean = false,
    val availabilityProblem: String? = null,
    val key: String = "",
    val model: String = "",
    val label: String = "",
    val defaultInstruction: String = "",
    val presets: List<PresetOption> = emptyList(),
)

@Serializable
data class PromptAssistantModelConfig(
    val key: String,
    val model: String,
    val label: String,
    val provider: String = "",
    val detail: String = "",
    val available: Boolean = false,
    val availabilityProblem: String? = null,
)

@Serializable
data class PromptAssistantDefaults(
    val advice: String = "",
    val fleshOutPrimary: String = "",
    val fleshOutSecondary: String = "",
    val condense: String = "",
    val split: String = "",
    val characterWriter: String = "",
)

@Serializable
data class GeneratorPreferencesDto(
    val showImageSection: Boolean = true,
    val showDescribeSection: Boolean = true,
    val defaultView: String = "sota",
    val hiddenGeneratorKeys: List<String> = emptyList(),
    val defaultSelectedKeys: List<String> = emptyList(),
    val presets: List<GeneratorPresetDto> = emptyList(),
    val endpointConfigurations: List<EndpointConfigurationDto> = emptyList(),
    val updatedAtUnixMs: Long = 0L,
)

@Serializable
data class GeneratorPresetDto(
    val id: String,
    val name: String,
    val generatorKeys: List<String> = emptyList(),
)

@Serializable
data class EndpointConfigurationDto(
    val key: String = "",
    val extraText: String = "",
    val notes: String = "",
)

@Serializable
data class DescribeConfig(
    val defaultInstruction: String = "",
    val presets: List<PresetOption> = emptyList(),
)

@Serializable
data class StudioFeedbackConfig(
    val defaultCritiquePrompt: String = "",
    val defaultBlindImagesPrompt: String = "",
    val defaultRevisionPrompt: String = "",
)

@Serializable
data class RewriteVisualConfig(
    val defaultRounds: Int = 2,
    val defaultDraftGenerator: String = "",
    val defaultDraftDetail: String = "standard",
    val defaultDraftQuality: String = "medium",
    val defaultNaiveViewerPrompt: String = "",
)

@Serializable
data class ComposerDefaultsConfig(
    val shape: String = "auto",
    val detail: String = "high",
    val quality: String = "high",
    val moderation: String = "low",
    val n: Int = 1,
)

@Serializable
data class BuildInfoConfig(
    val commit: String = "",
    val commitDate: String = "",
    val builtAtUtc: String = "",
    val commitUrl: String? = null,
)

@Serializable
data class AuthProfileConfig(
    val publicId: String = "",
    val displayName: String = "",
)

@Serializable
data class AuthConfig(
    val enabled: Boolean = false,
    val localVisibilityManagement: Boolean = false,
    val user: String = "",
    val canManagePeople: Boolean = false,
    val role: String = "normal",
    val profile: AuthProfileConfig? = null,
)

@Serializable
data class AdminSubpageConfig(
    val available: Boolean = false,
    val pageUrl: String = "",
)

@Serializable
data class StudioConfig(
    val available: Boolean = false,
    val pageUrl: String = "",
    val unreadCount: Int = 0,
)

// ---------- Jobs, Events, Archive, Favorites, Inputs ----------

@Serializable
data class JobSplitMetadata(
    val groupId: String = "",
    val exchangeId: String = "",
    val index: Int = 0,
    val total: Int = 0,
    val title: String = "",
    val model: String = "",
    val modelLabel: String = "",
    val reason: String = "",
)

@Serializable
data class JobRewriteMetadata(
    val exchangeId: String = "",
    val model: String = "",
    val modelLabel: String = "",
    val sourcePrompt: String = "",
    val instruction: String = "",
    val groupId: String = "",
    val groupIndex: Int = 0,
    val groupCount: Int = 0,
    val isVisualTest: Boolean = false,
)

@Serializable
data class JobDescribeVizMetadata(
    val sourceJobId: String = "",
    val sourceGenerator: String = "",
    val sourceInputIndex: Int = 0,
    val layoutMode: String = "",
    val groupId: String = "",
    val groupIndex: Int = 0,
    val groupCount: Int = 0,
)

@Serializable
data class JobMetadataDto(
    val id: String,
    val prompt: String = "",
    val user: String = "",
    val originalUser: String = "",
    val ownerId: String = "",
    val gens: List<String> = emptyList(),
    val hasImage: Boolean = false,
    val inputCount: Int = 0,
    val done: Boolean = false,
    val sourceJobId: String? = null,
    val sourceGenerator: String? = null,
    val sourceIndex: Int? = null,
    val split: JobSplitMetadata? = null,
    val rewrite: JobRewriteMetadata? = null,
    val describeViz: JobDescribeVizMetadata? = null,
    val canHide: Boolean = false,
    val createdAtUnixMs: Long = 0L,
)

@Serializable
data class HiddenImageDto(
    val jobId: String = "",
    val generator: String = "",
    val imageIndex: Int = -1,
)

@Serializable
data class VisibilityPayloadDto(
    val version: String = "",
    val unchanged: Boolean = false,
    val prompts: List<String> = emptyList(),
    val images: List<HiddenImageDto> = emptyList(),
)

@Serializable
data class PollEnvelopeDto(
    val jobId: String = "",
    val kind: String = "",
    val job: JobMetadataDto? = null,
    val event: JsonObject? = null,
)

@Serializable
data class EventsPollResponse(
    val cursor: Int = 0,
    val visibility: VisibilityPayloadDto? = null,
    val envelopes: List<PollEnvelopeDto> = emptyList(),
)

@Serializable
data class ArchiveDaySummary(
    val day: String,
    val label: String,
    val count: Int,
)

@Serializable
data class ArchiveDaysResponse(
    val days: List<ArchiveDaySummary> = emptyList(),
)

@Serializable
data class ArchivedJobBundleDto(
    val job: JobMetadataDto,
    val events: List<JsonObject> = emptyList(),
)

@Serializable
data class ArchiveDayJobsResponse(
    val jobs: List<ArchivedJobBundleDto> = emptyList(),
)

@Serializable
data class FavoriteImageItemDto(
    val jobId: String,
    val generator: String,
    val imageIndex: Int,
    val generatorImageCount: Int = 1,
    val prompt: String = "",
    val createdBy: String = "",
    val ownerId: String = "",
    val jobCreatedAtUnixMs: Long = 0L,
    val hasInputImage: Boolean = false,
    val imageUrl: String = "",
    val thumbUrl: String = "",
    val size: String = "",
    val canHide: Boolean = false,
    val users: List<String> = emptyList(),
)

@Serializable
data class FavoritePromptItemDto(
    val jobId: String,
    val prompt: String = "",
    val createdBy: String = "",
    val ownerId: String = "",
    val jobCreatedAtUnixMs: Long = 0L,
    val hasInputImage: Boolean = false,
    val canHide: Boolean = false,
    val users: List<String> = emptyList(),
)

@Serializable
data class FavoritesResponse(
    val version: String = "",
    val unchanged: Boolean = false,
    val favorites: List<FavoriteImageItemDto> = emptyList(),
    val promptFavorites: List<FavoritePromptItemDto> = emptyList(),
)

@Serializable
data class InputLibraryImageDto(
    val jobId: String,
    val index: Int,
    val url: String,
    val width: Int = 0,
    val height: Int = 0,
    val prompt: String = "",
    val createdAtUnixMs: Long = 0L,
)

@Serializable
data class InputImagesResponse(
    val images: List<InputLibraryImageDto> = emptyList(),
)

@Serializable
data class SubjectTagDto(
    val id: String,
    val name: String,
    val kind: String = "character",
    val visibility: String = "private",
    val isOwner: Boolean = true,
    val canEdit: Boolean = true,
    val ownerDisplay: String = "",
    val description: String = "",
    val updatedAtUnixMs: Long = 0L,
    val hasImage: Boolean = false,
    val imageUrl: String = "",
    val imageWidth: Int = 0,
    val imageHeight: Int = 0,
)

@Serializable
data class SubjectsResponse(
    val subjects: List<SubjectTagDto> = emptyList(),
)

// ---------- Stage-1 Prompt Exchanges ----------

@Serializable
data class PromptExchangeStartResponse(
    val exchangeId: String = "",
    val status: String = "pending",
    val modelKey: String = "",
    val model: String = "",
    val modelLabel: String = "",
    val replacement: String = "",
    val createdAtUnixMs: Long = 0L,
)

@Serializable
data class PromptExchangeStatusResponse(
    val exchangeId: String = "",
    val status: String = "pending",
    val purpose: String = "",
    val model: String = "",
    val modelKey: String = "",
    val modelLabel: String = "",
    val sourcePrompt: String = "",
    val instruction: String = "",
    val resultPrompt: String = "",
    val replacement: String = "",
    val error: String = "",
    val cancelled: Boolean = false,
    val errorHint: String = "",
    val errorHintUrl: String = "",
)

@Serializable
data class SplitPartDto(
    val title: String = "",
    val prompt: String = "",
)

@Serializable
data class PromptSplitStatusResponse(
    val exchangeId: String = "",
    val status: String = "pending",
    val model: String = "",
    val modelKey: String = "",
    val modelLabel: String = "",
    val sourcePrompt: String = "",
    val instruction: String = "",
    val styleNote: String = "",
    val error: String = "",
    val cancelled: Boolean = false,
    val imageCount: Int = 0,
    val reason: String = "",
    val suggestedShape: String? = null,
    val images: List<SplitPartDto> = emptyList(),
)

@Serializable
data class VisualRewriteRoundDto(
    val round: Int = 0,
    val stage: String = "",
    val draftImageUrl: String = "",
    val draftThumbUrl: String = "",
    val promptBefore: String = "",
    val comparison: String = "",
    val landed: String = "",
    val gaps: String = "",
    val hypothesis: String = "",
    val communicationOutcome: String = "",
)

@Serializable
data class VisualRewriteStatusResponse(
    val exchangeId: String = "",
    val status: String = "pending",
    val stage: String = "",
    val stageDetail: String = "",
    val model: String = "",
    val modelKey: String = "",
    val modelLabel: String = "",
    val sourcePrompt: String = "",
    val instruction: String = "",
    val resultPrompt: String = "",
    val replacement: String = "",
    val rounds: List<VisualRewriteRoundDto> = emptyList(),
    val error: String = "",
    val cancelled: Boolean = false,
)

// ---------- Vibecoders Discord Share ----------

@Serializable
data class VibecodersShareStatusItem(
    val kind: String = "",
    val state: String = "",
    val jobId: String = "",
    val generator: String = "",
    val imageIndex: Int = -1,
)

@Serializable
data class VibecodersStatusResponse(
    val available: Boolean = false,
    val version: String = "",
    val unchanged: Boolean = false,
    val items: List<VibecodersShareStatusItem> = emptyList(),
)

@Serializable
data class VibecodersPrepareResponse(
    val token: String = "",
    val jobId: String = "",
    val generator: String = "",
    val imageIndex: Int = 0,
    val serverName: String = "",
    val channelName: String = "",
    val threadName: String = "",
    val disclosure: String = "",
    val publicUrl: String = "",
    val viewUrl: String = "",
    val caption: String = "",
    val mediaKind: String = "image",
    val mediaUrl: String = "",
    val inputCount: Int = 0,
    val outputCount: Int = 0,
    val hasContactSheet: Boolean = false,
)

// ---------- AI Art Studio ----------

@Serializable
data class StudioPageDto(
    val pageNum: Int = 1,
    val title: String = "",
    val imageUrl: String = "",
    val prompt: String = "",
    val width: Int? = null,
    val height: Int? = null,
    val generator: String = "",
)

@Serializable
data class StudioReplyDto(
    val id: Long = 0L,
    val creationId: String = "",
    val createdAtUtc: String = "",
    val body: String = "",
    val consumedAtUtc: String? = null,
    val consumedByCreationId: String? = null,
)

@Serializable
data class StudioIdeaDto(
    val id: Long = 0L,
    val createdAtUtc: String = "",
    val body: String = "",
    val status: String = "queued",
    val consumedAtUtc: String? = null,
    val consumedByCreationId: String? = null,
)

@Serializable
data class StudioCreationDto(
    val id: String,
    val createdAtUtc: String = "",
    val title: String = "",
    val kind: String = "single",
    val styleLabel: String = "",
    val authorModel: String = "",
    val imageModels: List<String> = emptyList(),
    val splitWriterModel: String = "",
    val studioNote: String = "",
    val sourcePrompt: String = "",
    val pages: List<StudioPageDto> = emptyList(),
    val estimatedCostUsd: Double = 0.0,
    val localJobIds: List<String> = emptyList(),
    val seenAtUtc: String? = null,
    val rating: String = "",
    val ratingUpdatedAtUtc: String? = null,
    val replies: List<StudioReplyDto> = emptyList(),
    val details: JsonObject? = null,
    val status: String = "published",
    val errorMessage: String = "",
)

@Serializable
data class StudioCreationsResponse(
    val creations: List<StudioCreationDto> = emptyList(),
    val unreadCount: Int = 0,
    val totalCount: Int = 0,
    val lovedCount: Int = 0,
    val ideas: List<StudioIdeaDto> = emptyList(),
)

@Serializable
data class StudioCreationDetailResponse(
    val creation: StudioCreationDto,
)

@Serializable
data class StudioSeenResponse(
    val ok: Boolean = false,
    val id: String = "",
    val seenAtUtc: String? = null,
    val unreadCount: Int = 0,
)

@Serializable
data class StudioRatingResponse(
    val ok: Boolean = false,
    val id: String = "",
    val rating: String = "",
    val ratingUpdatedAtUtc: String? = null,
    val unreadCount: Int = 0,
)

@Serializable
data class StudioReplyResponse(
    val ok: Boolean = false,
    val reply: StudioReplyDto? = null,
    val unreadCount: Int = 0,
)

@Serializable
data class StudioIdeaCreateResponse(
    val ok: Boolean = false,
    val idea: StudioIdeaDto? = null,
)

@Serializable
data class StudioRegenPagePrompt(
    val title: String,
    val prompt: String,
)

@Serializable
data class StudioRegenerateRequestDto(
    val prompt: String? = null,
    val generator: String,
    val shape: String,
    val sourcePageNum: Int? = null,
    val detail: String,
    val mode: String = "base",
    val sourceImagePageIndex: Int? = null,
    val pagePrompts: List<StudioRegenPagePrompt>? = null,
    val splitWriter: String? = null,
    val splitInstruction: String? = null,
    val styleNote: String? = null,
)

@Serializable
data class StudioRegenStatusResponse(
    val ok: Boolean = false,
    val status: String = "running",
    val mode: String = "",
    val jobId: String = "",
    val creationId: String = "",
    val stage: String = "",
    val stageDetail: String = "",
    val pagesDone: Int = 0,
    val pagesTotal: Int = 0,
    val code: String = "",
    val error: String = "",
    val regeneratedCreationId: String = "",
    val regeneratedCreation: StudioCreationDto? = null,
    val creation: StudioCreationDto? = null,
)

@Serializable
data class StudioFeedbackRequestDto(
    val reviewerModels: List<String>,
    val authorModel: String,
    val inputMode: String = "images_only",
    val focusInstruction: String = "",
    val rerender: Boolean = false,
    val generator: String? = null,
    val shape: String? = null,
    val detail: String? = null,
    val splitWriter: String? = null,
)

@Serializable
data class StudioFeedbackStatusResponse(
    val ok: Boolean = false,
    val status: String = "running",
    val feedbackJobId: String = "",
    val creationId: String = "",
    val stage: String = "",
    val stageDetail: String = "",
    val error: String = "",
    val code: String = "",
    val revisedCreationId: String = "",
    val creation: StudioCreationDto? = null,
)

@Serializable
data class SubmitJobResponse(
    val id: String = "",
    val jobs: List<SubmitSplitJobRef> = emptyList(),
    val user: String = "",
)

@Serializable
data class SubmitSplitJobRef(
    val id: String = "",
    val split: JobSplitMetadata? = null,
)

// Helper for reading arbitrary JsonElement as string safely
fun JsonElement?.asTextOrEmpty(): String = try {
    if (this == null) "" else (this as? kotlinx.serialization.json.JsonPrimitive)?.content ?: ""
} catch (_: Exception) {
    ""
}

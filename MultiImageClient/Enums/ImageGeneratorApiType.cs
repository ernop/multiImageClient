using System;

namespace MultiImageClient
{
    public enum ImageGeneratorApiType
    {
        Midjourney = 1,
        // RETIRED: OpenAI shut down dall-e-3 on 2026-05-12 (model_not_found).
        // Kept only so old saved JSON logs still deserialize.
        Dalle3 = 2,
        Ideogram = 3,
        BFLv11 = 4,
        Recraft = 5,
        GptImage1 = 6,
        BFLv11Ultra = 7,
        GoogleNanoBanana = 8,
        GoogleImagen4 = 9,
        IdeogramV3 = 10,
        GptImage1Mini = 11,
        GptImage2 = 12,

        // FLUX.2 family (current BFL generation, launched 2025). Megapixel-priced.
        BFLFlux2Pro = 13,
        BFLFlux2Max = 14,
        BFLFlux2Flex = 15,
        BFLFlux2Klein4b = 16,
        BFLFlux2Klein9b = 17,

        // FLUX.1 Kontext — text + image editing
        BFLFluxKontextPro = 18,
        BFLFluxKontextMax = 19,

        // Recraft V4 (drop-in upgrade over V3)
        RecraftV4 = 20,
        RecraftV4Pro = 21,

        // xAI Grok Imagine. Stable enum values preserve stored identities:
        //   GrokImagine     -> grok-imagine-image        (legacy 1.0)
        //   GrokImaginePro  -> grok-imagine-image-2.0    (current model)
        GrokImagine = 22,
        GrokImaginePro = 23,

        // xAI Grok Imagine VIDEO (grok-imagine-video). Asynchronous: start +
        // poll. Produces mp4, not png — the generator saves the clip itself
        // and returns a rendered "video card" for the combined grid.
        GrokImagineVideo = 24,

        // Ideogram 4.0 (released 2026-06-03): multipart /generate for text
        // prompts and /remix for one attached image. Current v4 rejects FLASH.
        IdeogramV4 = 25,

        // Recraft V4.1 family (2026). API model strings recraftv4_1 / recraftv4_1_pro.
        RecraftV41 = 26,
        RecraftV41Pro = 27,

        // Google Gemini 3 Pro Image ("Nano Banana Pro") — professional tier,
        // advanced reasoning, up to 4K. The flash tier (GoogleNanoBanana)
        // maps to gemini-nano-banana-2.1 ("Nano Banana 2.1") since 2026-10-30.
        GoogleNanoBananaPro = 28,

        // BFL flux-2-pro-preview: where BFL lands the latest [pro]
        // improvements first. Same API contract as flux-2-pro.
        BFLFlux2ProPreview = 29,

        // Local ComfyUI workflow: FLUX.2 Klein 4B with an uncensored/ablated
        // Qwen3-4B text encoder. This is local/open-weight, not BFL's API.
        LocalFlux2Klein = 30,

        // xAI Grok Imagine image editing: POST /v1/images/edits with one or
        // more source images plus edit instructions.
        GrokImagineEdit = 31,

        // Local ComfyUI workflow: Alibaba/Tongyi-MAI Z-Image or Z-Image-Turbo.
        // This is local/open-weight and uses the same ComfyUI queue/history path.
        LocalZImage = 32,

        // Consumer grok.com session endpoints (browser cookies, not api.x.ai).
        GrokWebImagine = 33,
        GrokWebImaginePro = 34,
        GrokWebImagineVideo = 35,
        GrokWebImagineEdit = 36,

        // OpenAI gpt-image-2 image editing: POST /v1/images/edits with one or
        // more source images plus edit instructions. Do NOT send
        // input_fidelity (rejected on this model, confirmed 2026-07-06).
        GptImage2Edit = 37,

        // Consumer meta.ai session endpoint (browser cookies, not an official
        // Muse Image API — none exists yet). Reverse-engineered persisted-query
        // GraphQL, best-effort. See MetaWebClient.
        MetaWebImagine = 38,

        // Remaining public BFL model endpoints. Appended to preserve numeric
        // identities in existing generation archives.
        BFLFlux2Klein9bPreview = 39,
        BFLFluxPro = 40,
        BFLFluxDev = 41,

        // Additional Recraft V4.1 model IDs. Appended to preserve numeric
        // identities in existing generation archives.
        RecraftV41Utility = 42,
        RecraftV41Vector = 43,

        // Krea's own Krea 2 foundation image model. These are direct
        // api.krea.ai endpoints, not third-party models aggregated by Krea.
        Krea2MediumTurbo = 44,
        Krea2Medium = 45,
        Krea2Large = 46,

        // grok-web "chat door" image path: the uploaded image is sent as a
        // normal app-chat conversation message and a chat model (grok-3) reads
        // it, expands the instruction, and orchestrates imagine-image-edit.
        // Distinct from GrokWebImagineEdit (direct imagine-image-edit modelName).
        GrokWebImagineChat = 47,

        // OpenAI GPT-Image-2.5 (released 2026-09-08). Two models on the same
        // Images API: gpt-image-2.5-sunburst (most capable, editing
        // precision) and gpt-image-2.5-flare (fast everyday generation).
        // Both support /generations and /edits, streaming partials, the
        // gpt-image-2 size envelope, moderation auto/low, and the new
        // quality tiers xhigh and max.
        GptImage25Sunburst = 48,
        GptImage25Flare = 49,
        GptImage25SunburstEdit = 50,
        GptImage25FlareEdit = 51,

        // Ideogram 4.5 (released 2026-09-30): v2 Generate for text prompts and
        // Precise Edit for attached images. Distinct from IdeogramV4.
        IdeogramV45 = 52,

        // OpenAI GPT-Image-2.6 (released 2026-11-04): same Images API contract
        // as 2.5 with quality tiers up to max and multi-input /edits.
        GptImage26Sunburst = 53,
        GptImage26Flare = 54,
        GptImage26SunburstEdit = 55,
        GptImage26FlareEdit = 56,

        // Ideogram 4.6 (released 2026-11-19): v2 Generate (up to 4K) and
        // Precise Edit.
        IdeogramV46 = 57,

        // Black Forest Labs FLUX 3 family (released 2026-10): native multimodal
        // text-to-image and multi-reference editing with 1k/2k/4k/match_input.
        BFLFlux3 = 58,
        BFLFlux3Klein = 59,

        // Recraft V4.1 Flash V2 (released 2026-11): fast low-cost 1K text-to-image.
        RecraftV41FlashV2 = 60,

        // Google Gemini Nano Banana 3 (GA 2026-12-08): gemini-nano-banana-3,
        // 1K/2K/4K/8K, native alpha transparency, up to 14 reference images,
        // and configurable thinking levels (MINIMAL/MEDIUM/HIGH).
        GoogleNanoBanana3 = 61,

        WorkflowMock = 1000,
    }
}

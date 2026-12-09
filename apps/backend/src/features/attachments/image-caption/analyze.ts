import type { AI, ConfigResolver } from "@threahq/agent-runtime"
import type { ImageCaptionConfig } from "../../../lib/ai/config-resolver"
import { COMPONENT_PATHS } from "../../../lib/ai/config-resolver"
import { detectImageMediaType, imageAnalysisSchema, type ImageAnalysisOutput } from "./config"

export interface AnalyzeImageDeps {
  ai: AI
  configResolver: ConfigResolver
}

export interface AnalyzeImageContext {
  workspaceId: string
  attachmentId?: string
  filename?: string
}

export async function analyzeImage(
  deps: AnalyzeImageDeps,
  imageBuffer: Buffer,
  mimeType: string,
  context: AnalyzeImageContext
): Promise<ImageAnalysisOutput> {
  const config = await deps.configResolver.resolve<ImageCaptionConfig>(COMPONENT_PATHS.ATTACHMENT_IMAGE_CAPTION)

  const mediaType = mimeType.startsWith("image/") ? mimeType : detectImageMediaType(imageBuffer)
  if (!mediaType) {
    throw new Error(`Unrecognised image bytes for mime type ${mimeType}`)
  }

  const { value } = await deps.ai.generateObject({
    model: config.modelId,
    schema: imageAnalysisSchema,
    temperature: config.temperature,
    maxTokens: config.maxTokens,
    messages: [
      { role: "system", content: config.systemPrompt },
      {
        role: "user",
        content: [
          { type: "text", text: config.userPrompt },
          { type: "image", image: imageBuffer.toString("base64"), mimeType: mediaType },
        ],
      },
    ],
    telemetry: {
      functionId: "image-caption",
      metadata: {
        ...(context.attachmentId ? { attachment_id: context.attachmentId } : {}),
        workspace_id: context.workspaceId,
        ...(context.filename ? { filename: context.filename } : {}),
        mime_type: mimeType,
      },
    },
    context: { workspaceId: context.workspaceId },
  })

  return value
}

export function flattenExtractedText(analysis: ImageAnalysisOutput): string | null {
  const parts: string[] = []
  if (analysis.extractedText?.headings?.length) {
    parts.push(...analysis.extractedText.headings)
  }
  if (analysis.extractedText?.labels?.length) {
    parts.push(...analysis.extractedText.labels)
  }
  if (analysis.extractedText?.body) {
    parts.push(analysis.extractedText.body)
  }
  return parts.length > 0 ? parts.join("\n") : null
}

import { readFileSync } from "fs"
import { join } from "path"
import type { EvalSuite, EvalContext } from "../../framework/types"
import {
  analyzeImage,
  flattenExtractedText,
  IMAGE_CAPTION_MODEL_ID,
  IMAGE_CAPTION_TEMPERATURE,
} from "../../../src/features/attachments"
import { imageCaptionCases } from "./cases"
import type { ImageCaptionInput, ImageCaptionOutput, ImageCaptionExpected } from "./types"
import {
  contentTypeEvaluator,
  textCoverageEvaluator,
  summaryDetailEvaluator,
  structuredDataEvaluator,
  noInventionEvaluator,
  transcriptionCoverageEvaluator,
} from "./evaluators"

const FIXTURE_DIR = join(import.meta.dir, "fixtures")

async function runImageCaptionTask(input: ImageCaptionInput, ctx: EvalContext): Promise<ImageCaptionOutput> {
  const imageBuffer = readFileSync(join(FIXTURE_DIR, input.fixture))

  try {
    const analysis = await analyzeImage({ ai: ctx.ai, configResolver: ctx.configResolver }, imageBuffer, "image/png", {
      workspaceId: ctx.workspaceId,
      filename: input.fixture,
    })
    return { input, analysis, flatText: flattenExtractedText(analysis) }
  } catch (error) {
    return {
      input,
      analysis: null,
      flatText: null,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

export const imageCaptionSuite: EvalSuite<ImageCaptionInput, ImageCaptionOutput, ImageCaptionExpected> = {
  name: "image-caption",
  description: "Tests how much of an image survives into its caption and transcription",

  cases: imageCaptionCases,

  task: runImageCaptionTask,

  evaluators: [
    contentTypeEvaluator,
    textCoverageEvaluator,
    summaryDetailEvaluator,
    structuredDataEvaluator,
    noInventionEvaluator,
  ],

  runEvaluators: [transcriptionCoverageEvaluator],

  defaultPermutations: [
    {
      model: IMAGE_CAPTION_MODEL_ID,
      temperature: IMAGE_CAPTION_TEMPERATURE,
    },
  ],
}

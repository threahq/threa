import type { ComponentConfig } from "@threahq/agent-runtime"
import {
  BOUNDARY_EXTRACTION_MODEL_ID,
  BOUNDARY_EXTRACTION_SYSTEM_PROMPT,
  BOUNDARY_EXTRACTION_TEMPERATURE,
} from "./conversations/boundary-extraction/config"
import { EMBEDDING_MODEL_ID } from "./memos/embedding-config"
import { MEMO_CLASSIFIER_MODEL_ID, MEMO_MEMORIZER_MODEL_ID, MEMO_TEMPERATURES } from "./memos/config"

export const MEMORY_COMPONENT_PATHS = {
  BOUNDARY_EXTRACTION: "boundary-extraction",
  MEMO_CLASSIFIER: "memo:classifier",
  MEMO_MEMORIZER: "memo:memorizer",
  EMBEDDING: "embedding",
} as const

export const MEMORY_COMPONENT_DEFAULTS: ReadonlyMap<string, Partial<ComponentConfig>> = new Map<
  string,
  Partial<ComponentConfig>
>([
  [
    MEMORY_COMPONENT_PATHS.BOUNDARY_EXTRACTION,
    {
      modelId: BOUNDARY_EXTRACTION_MODEL_ID,
      temperature: BOUNDARY_EXTRACTION_TEMPERATURE,
      systemPrompt: BOUNDARY_EXTRACTION_SYSTEM_PROMPT,
    },
  ],
  [
    MEMORY_COMPONENT_PATHS.MEMO_CLASSIFIER,
    { modelId: MEMO_CLASSIFIER_MODEL_ID, temperature: MEMO_TEMPERATURES.classification },
  ],
  [
    MEMORY_COMPONENT_PATHS.MEMO_MEMORIZER,
    { modelId: MEMO_MEMORIZER_MODEL_ID, temperature: MEMO_TEMPERATURES.memorization },
  ],
  [MEMORY_COMPONENT_PATHS.EMBEDDING, { modelId: EMBEDDING_MODEL_ID }],
])

import type { ComponentConfig } from "@threahq/agent-runtime"
import {
  BOUNDARY_EXTRACTION_MODEL_ID,
  BOUNDARY_EXTRACTION_SYSTEM_PROMPT,
  BOUNDARY_EXTRACTION_TEMPERATURE,
} from "./conversations/boundary-extraction/config"
import { DECISIONS_MODEL_ID } from "./decisions-model"
import { EMBEDDING_MODEL_ID } from "./memos/embedding-config"
import {
  MEMO_CLASSIFIER_MODEL_ID,
  MEMO_MEMORIZER_MODEL_ID,
  MEMO_RERANKER_MODEL_ID,
  MEMO_TEMPERATURES,
} from "./memos/config"
import { SEARCH_EXPANSION_MODEL_ID, SEARCH_REFINE_MODEL_ID } from "./search/config"

export const MEMORY_COMPONENT_PATHS = {
  BOUNDARY_EXTRACTION: "boundary-extraction",
  MEMO_CLASSIFIER: "memo:classifier",
  MEMO_MEMORIZER: "memo:memorizer",
  MEMO_RERANKER: "memo:reranker",
  SEARCH_EXPANSION: "search:expansion",
  SEARCH_REFINE: "search:refine",
  EMBEDDING: "embedding",
  DECISIONS: "decisions",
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
  [MEMORY_COMPONENT_PATHS.MEMO_RERANKER, { modelId: MEMO_RERANKER_MODEL_ID }],
  [MEMORY_COMPONENT_PATHS.SEARCH_EXPANSION, { modelId: SEARCH_EXPANSION_MODEL_ID }],
  [MEMORY_COMPONENT_PATHS.SEARCH_REFINE, { modelId: SEARCH_REFINE_MODEL_ID }],
  [MEMORY_COMPONENT_PATHS.EMBEDDING, { modelId: EMBEDDING_MODEL_ID }],
  [MEMORY_COMPONENT_PATHS.DECISIONS, { modelId: DECISIONS_MODEL_ID }],
])

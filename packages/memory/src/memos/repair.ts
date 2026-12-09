import { createJsonRepair, type SemanticFieldMapping } from "@threahq/agent-runtime"

const MEMO_SEMANTIC_FIELD_MAPPINGS: Record<string, SemanticFieldMapping> = {
  classification: {
    field: "isKnowledgeWorthy",
    transform: (v) => typeof v === "string" && !v.toLowerCase().includes("not"),
  },
  preserve: { field: "isKnowledgeWorthy" },
  isKnowledgeWorthPreserving: { field: "isKnowledgeWorthy" },
  reason: { field: "reasoning" },
  recommendation: { field: "_recommendation" },
}

function addMemoDefaults(obj: Record<string, unknown>): Record<string, unknown> {
  if ("knowledgeType" in obj && typeof obj.knowledgeType === "string") {
    obj.knowledgeType = obj.knowledgeType.toLowerCase()
  }

  if ("isGem" in obj && obj.isGem === false) {
    if (!("knowledgeType" in obj)) {
      obj.knowledgeType = null
    }
  }

  if ("isGem" in obj && !("reasoning" in obj)) {
    obj.reasoning = null
  }

  if (!("confidence" in obj)) {
    obj.confidence = 0.5
  }

  if ("isKnowledgeWorthy" in obj) {
    if (!("shouldReviseExisting" in obj)) {
      obj.shouldReviseExisting = false
    }
    if (!("revisionReason" in obj)) {
      obj.revisionReason = null
    }
    if (obj.isKnowledgeWorthy === false && !("knowledgeType" in obj)) {
      obj.knowledgeType = null
    }
  }

  return obj
}

export const memoRepair = createJsonRepair({
  fieldMappings: MEMO_SEMANTIC_FIELD_MAPPINGS,
  addDefaults: addMemoDefaults,
})

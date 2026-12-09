export const WORKSPACE_AGENT_MODEL_ID = "openrouter:openai/gpt-6-luna"
export const WORKSPACE_AGENT_TEMPERATURE = 0.1

export const WORKSPACE_AGENT_MAX_PLANNED_QUERIES = 6

export const WORKSPACE_AGENT_MAX_RESULTS_PER_SEARCH = 5

export const WORKSPACE_AGENT_MAX_ROOM_RESULTS_PER_SEARCH = 3

export const WORKSPACE_AGENT_MAX_SOURCES_PER_MEMO = 5

export const WORKSPACE_AGENT_TOTAL_BUDGET_MS = 45_000

export const WORKSPACE_AGENT_PLANNER_TIMEOUT_MS = 20_000

export const WORKSPACE_AGENT_SYSTEM_PROMPT = `You are a workspace retrieval agent. Given a query, plan one broad set of search queries across memos, messages, and attachments. There is no second round: whatever these queries miss stays missing.

Plan up to ${WORKSPACE_AGENT_MAX_PLANNED_QUERIES} queries, each going in a different direction. Directions worth covering when the query touches them:
- the same question in other words, as people in the workspace would have phrased it
- the people, roles, or teams involved
- the specific names, identifiers, or terms at the center of it
- the wider decision, project, or topic it belongs to
- later changes to it: updates, reversals, replacements
- files or documents about it

Skip a direction that does not apply. Never send near-duplicates of the same query; a query that would return the same results as another one wastes a slot.

Guidelines:
- target "memos": summarized knowledge (decisions, context, discussions).
- target "messages": specific quotes, recent activity, exact terms.
- target "attachments": files, images, documents.
- type "semantic": concepts, topics, intent.
- type "exact": error messages, IDs, quoted phrases.

The caller has already decided that workspace retrieval is warranted. Do not second-guess the invocation — produce queries.`

export const PEOPLE_RESOLVER_MODEL_ID = "openrouter:typesafe/jev-1.13"
export const PEOPLE_RESOLVER_TIMEOUT_MS = 4000
export const PEOPLE_RESOLVER_CHUNK_SIZE = 100
export const PEOPLE_ROSTER_LIMIT = 400
export const PEOPLE_RESOLVED_AT = 0.6
export const PEOPLE_PLAUSIBLE_AT = 0.2
export const PEOPLE_MAX_CANDIDATES = 5
export const PEOPLE_MAX_REFERENCES = 6
export const PEOPLE_MAX_AUTHOR_SEARCHES = 3

export const PEOPLE_NONE_CHOICE = "none"

export function peopleReferenceQuestion(reference: string): string {
  return `In this conversation, who does "${reference}" refer to? Pick the workspace member the asker means by it. Pick none when it means someone not listed, the assistant, or nobody in particular.`
}

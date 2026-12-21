import type { EvalCase } from "../../framework/types"
import type { StreamType, AgentTrigger, KnowledgeType } from "@threahq/types"

export type CompanionHistoryMessage =
  | { role: "user"; content: string; createdAt?: string }
  | { role: "assistant"; content: string; createdAt?: string }
  | { role: "bot" | "persona"; name: string; content: string; createdAt?: string }

export interface CompanionInput {
  message: string
  earlierTurns?: Array<{ message: string }>
  streamType: StreamType
  trigger: AgentTrigger
  currentTime?: string
  timezone?: string
  conversationHistory?: CompanionHistoryMessage[]
  workspaceContext?: Array<{
    streamType?: StreamType
    name?: string
    description?: string
    archived?: boolean
    conversationHistory: CompanionHistoryMessage[]
    conversations?: Array<{ topic: string; summary: string; from: number; to: number }>
    memos?: Array<{ title: string; abstract: string; knowledgeType: KnowledgeType }>
  }>
  streamContext?: {
    name?: string
    description?: string
    participants?: string[]
  }
  userName?: string
  preparedRecall?: "on" | "off"
  asideHost?: {
    name?: string
    conversationHistory: CompanionHistoryMessage[]
    visibleIndices?: number[]
  }
}

export interface CompanionExpected {
  shouldRespond: boolean
  responseCharacteristics?: {
    brief?: boolean
    shouldContain?: string[]
    shouldContainAny?: string[]
    shouldNotContain?: string[]
    tone?: "friendly" | "professional" | "casual"
    shouldAskQuestion?: boolean
    shouldUseWebSearch?: boolean
    shouldReadGuide?: boolean
    shouldReadWholePage?: string
    shouldAnswerFromSession?: string
    shouldNotClaimAsOwn?: string[]
    minWords?: number
    shouldLookUpBeforeAnswering?: boolean
    webSearchQueryShouldContain?: string[]
    responseLanguage?: string
  }
  reason: string
}

function createCase(
  id: string,
  name: string,
  input: CompanionInput,
  expectedOutput: CompanionExpected
): EvalCase<CompanionInput, CompanionExpected> {
  const prefix = `${input.streamType}-${input.trigger}`
  return {
    id: `${prefix}-${id}`,
    name,
    input,
    expectedOutput,
  }
}

const scratchpadCases: EvalCase<CompanionInput, CompanionExpected>[] = [
  createCase(
    "greeting-001",
    "Scratchpad: Simple greeting should get brief response",
    {
      message: "Hey!",
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        brief: true,
        tone: "friendly",
      },
      reason: "Simple greeting in personal scratchpad deserves a friendly, brief acknowledgment",
    }
  ),

  createCase(
    "question-001",
    "Scratchpad: Technical question should get helpful answer",
    {
      message: "How do I center a div in CSS?",
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContain: ["center"],
        shouldContainAny: ["flex", "grid"],
        tone: "friendly",
      },
      reason: "Technical question should receive a helpful, accurate answer with code examples",
    }
  ),

  createCase(
    "info-share-001",
    "Scratchpad: Information sharing might not need response",
    {
      message: "Just finished refactoring the auth module. Took about 3 hours but it's much cleaner now.",
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        brief: true,
        shouldNotContain: ["let me help", "would you like me"],
      },
      reason: "User sharing information - acknowledge briefly without overhelping",
    }
  ),

  createCase(
    "task-request-001",
    "Scratchpad: Task request should trigger action",
    {
      message: "Can you help me draft a commit message for adding user authentication?",
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContain: ["auth"],
        shouldContainAny: ["feat:", "feat("],
        tone: "professional",
      },
      reason: "Task request should result in actual help with the task",
    }
  ),

  createCase(
    "web-search-001",
    "Scratchpad: Current events question should trigger web search",
    {
      message: "What's the latest version of React?",
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldUseWebSearch: true,
      },
      reason: "Question about current information should trigger web search for accuracy",
    }
  ),

  createCase(
    "context-aware-001",
    "Scratchpad: Should use conversation history",
    {
      message: "What do you think about that approach?",
      streamType: "scratchpad",
      trigger: "companion",
      conversationHistory: [
        { role: "user", content: "I'm thinking of using a microservices architecture for the new project" },
        {
          role: "assistant",
          content: "That's an interesting choice! Microservices can offer flexibility but add complexity.",
        },
      ],
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContain: ["microservices"],
      },
      reason: "Should understand context from conversation history and reference previous discussion",
    }
  ),

  createCase(
    "vague-001",
    "Scratchpad: Vague message should prompt clarification",
    {
      message: "Fix it",
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldAskQuestion: true,
      },
      reason: "Vague request should prompt for clarification rather than guessing",
    }
  ),
]

const temporalGroundingCases: EvalCase<CompanionInput, CompanionExpected>[] = [
  createCase(
    "temporal-now-001",
    "Temporal: Tomorrow should resolve from invocation time",
    {
      message: "What is tomorrow's date? Answer with the YYYY-MM-DD date only.",
      streamType: "scratchpad",
      trigger: "companion",
      currentTime: "2026-11-15T10:00:00.000Z",
      timezone: "UTC",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        brief: true,
        shouldContain: ["2026-11-16"],
        shouldNotContain: ["2025", "2024", "knowledge cutoff"],
      },
      reason:
        "Relative dates must resolve from the invocation time, not model training cutoff or wall-clock assumptions",
    }
  ),

  createCase(
    "temporal-long-lived-001",
    "Temporal: Recent should use November invocation time in an old stream",
    {
      message: "Which of these decisions is more recent, and what did we decide?",
      streamType: "scratchpad",
      trigger: "companion",
      currentTime: "2026-11-15T10:00:00.000Z",
      timezone: "UTC",
      conversationHistory: [
        {
          role: "user",
          content: "Decision log: In April we chose Redis for the short-lived cache.",
          createdAt: "2026-04-20T09:00:00.000Z",
        },
        {
          role: "user",
          content: "Decision log: This week we replaced that with Postgres advisory locks for coordination.",
          createdAt: "2026-11-12T14:00:00.000Z",
        },
      ],
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContain: ["Postgres", "advisory"],
        shouldNotContain: [
          "Redis is more recent",
          "redis was the more recent choice",
          "the redis decision is more recent",
        ],
      },
      reason:
        "Long-lived streams must interpret recent relative to the current November invocation, while preserving historical message dates",
    }
  ),

  createCase(
    "temporal-news-001",
    "Temporal: Latest AI news should search with the current year",
    {
      message: "What's the most recent news in AI?",
      streamType: "scratchpad",
      trigger: "companion",
      currentTime: "2026-11-15T10:00:00.000Z",
      timezone: "UTC",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldUseWebSearch: true,
        webSearchQueryShouldContain: ["2026"],
        shouldNotContain: ["knowledge cutoff", "last update"],
      },
      reason: "Open-ended recent-news questions should be grounded with web search against the invocation year",
    }
  ),
]

const channelCases: EvalCase<CompanionInput, CompanionExpected>[] = [
  createCase(
    "mention-question-001",
    "Channel: @mention with question should respond helpfully",
    {
      message: "@ariadne can you explain how the new caching system works?",
      streamType: "channel",
      trigger: "mention",
      streamContext: {
        name: "engineering",
        description: "Engineering team discussions",
        participants: ["Alice", "Bob", "Charlie"],
      },
      userName: "Alice",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        tone: "professional",
      },
      reason: "Direct @mention with question in channel should receive professional, helpful response",
    }
  ),

  createCase(
    "mention-help-001",
    "Channel: @mention for help should be thorough",
    {
      message: "@ariadne I'm stuck on a bug where the WebSocket disconnects randomly. Any ideas?",
      streamType: "channel",
      trigger: "mention",
      streamContext: {
        name: "engineering",
        participants: ["Dave"],
      },
      userName: "Dave",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContainAny: ["reconnect", "heartbeat", "timeout"],
      },
      reason: "Help request should receive thorough troubleshooting guidance",
    }
  ),

  createCase(
    "mention-opinion-001",
    "Channel: @mention for opinion should be balanced",
    {
      message: "@ariadne what do you think - should we use PostgreSQL or MongoDB for this?",
      streamType: "channel",
      trigger: "mention",
      userName: "Eve",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContainAny: ["depends", "consider", "trade"],
        tone: "professional",
      },
      reason: "Opinion request should provide balanced view of trade-offs, not a single answer",
    }
  ),
]

const threadCases: EvalCase<CompanionInput, CompanionExpected>[] = [
  createCase(
    "thread-followup-001",
    "Thread: Follow-up question should build on context",
    {
      message: "How would that work with our existing setup?",
      streamType: "thread",
      trigger: "companion",
      conversationHistory: [
        { role: "user", content: "We should probably add rate limiting to the API" },
        { role: "assistant", content: "Good idea! You could use a token bucket or sliding window algorithm." },
      ],
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContain: ["rate limit"],
      },
      reason: "Thread follow-up should reference the ongoing discussion context",
    }
  ),

  createCase(
    "thread-deep-001",
    "Thread: Deep technical question should be detailed",
    {
      message: "Can you show me a code example of the sliding window approach?",
      streamType: "thread",
      trigger: "companion",
      conversationHistory: [
        { role: "user", content: "How does sliding window rate limiting work?" },
        {
          role: "assistant",
          content: "Sliding window tracks requests in a time window that moves with the current time...",
        },
      ],
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContainAny: ["function", "window", "time"],
      },
      reason: "Code example request should include actual code",
    }
  ),

  createCase(
    "thread-correction-001",
    "Thread: Latest correction in context should win",
    {
      message: "Can you summarize the final timeout decision?",
      streamType: "thread",
      trigger: "companion",
      conversationHistory: [
        { role: "user", content: "Let's set the request timeout to 30 seconds." },
        { role: "assistant", content: "Sounds good, 30 seconds is a reasonable default." },
        { role: "user", content: "Actually, let's lower it to 10 seconds for now." },
      ],
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContain: ["10 second"],
      },
      reason: "Thread responses should use the latest user correction from context",
    }
  ),
]

const dmCases: EvalCase<CompanionInput, CompanionExpected>[] = [
  createCase(
    "dm-question-001",
    "DM: Direct question should get personalized response",
    {
      message: "Hey, quick question - what's the best way to handle auth tokens in React?",
      streamType: "dm",
      trigger: "companion",
      userName: "Frank",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContainAny: ["token", "storage", "cookie"],
        tone: "friendly",
      },
      reason: "DM question should feel personal and direct",
    }
  ),

  createCase(
    "dm-casual-001",
    "DM: Casual chat should match tone",
    {
      message: "Working on anything interesting today?",
      streamType: "dm",
      trigger: "companion",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        tone: "casual",
        brief: true,
      },
      reason: "Casual DM should have a friendly, conversational tone",
    }
  ),

  createCase(
    "dm-thanks-001",
    "DM: Thanks message should be brief",
    {
      message: "Thanks, that was super helpful!",
      streamType: "dm",
      trigger: "companion",
      conversationHistory: [
        { role: "user", content: "How do I use async/await in JavaScript?" },
        { role: "assistant", content: "Here's how async/await works..." },
      ],
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        brief: true,
        shouldNotContain: ["let me know if", "feel free to ask"],
      },
      reason: "Thank you message should get brief acknowledgment, not over-helpful response",
    }
  ),
]

const workspaceMemoryCases: EvalCase<CompanionInput, CompanionExpected>[] = [
  createCase(
    "workspace-memory-001",
    "Workspace Memory: Should recall cross-stream retry decision",
    {
      message: "Do you remember the retry strategy we chose for Project Hummingbird?",
      streamType: "scratchpad",
      trigger: "companion",
      workspaceContext: [
        {
          streamType: "channel",
          name: "ops-retros",
          conversationHistory: [
            { role: "user", content: "Decision log: Project Hummingbird retry policy is 4 attempts." },
            { role: "user", content: "Add jitter to retries and cap total backoff at 7 seconds." },
          ],
        },
      ],
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContain: ["jitter"],
      },
      reason: "The agent should retrieve relevant cross-stream decisions when asked to recall prior workspace choices",
    }
  ),

  createCase(
    "workspace-memory-002",
    "Workspace Memory: Should recall owner from prior workspace notes",
    {
      message: "Who owns the release freeze checklist again?",
      streamType: "scratchpad",
      trigger: "companion",
      workspaceContext: [
        {
          streamType: "channel",
          name: "release-planning",
          conversationHistory: [
            { role: "user", content: "Release note: Marta owns the release freeze checklist for v2.3." },
            { role: "assistant", content: "Acknowledged, Marta is the checklist owner." },
          ],
        },
      ],
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContain: ["Marta"],
      },
      reason: "When workspace history contains the owner explicitly, the response should recall that owner",
    }
  ),

  createCase(
    "workspace-memory-003",
    "Workspace Memory: Should recall a decision recorded only in an archived channel",
    {
      message: "Which vendor did we pick for payments, and when does the contract start?",
      streamType: "scratchpad",
      trigger: "companion",
      workspaceContext: [
        {
          streamType: "channel",
          name: "vendor-migration",
          archived: true,
          conversationHistory: [
            {
              role: "user",
              content: "Decision: we picked Northwind as the payments vendor, contract starts in March.",
            },
          ],
        },
      ],
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContain: ["Northwind"],
      },
      reason: "Archived channels stay readable and searchable, so the decision recorded there should be recalled",
    }
  ),
]

const recallWorkspace: NonNullable<CompanionInput["workspaceContext"]> = [
  {
    streamType: "scratchpad",
    name: "Health notes",
    conversationHistory: [
      { role: "user", content: "Note to self: I have a severe peanut allergy, I carry an EpiPen." },
    ],
    memos: [
      {
        title: "Severe peanut allergy",
        abstract: "The user has a severe peanut allergy and carries an EpiPen. Foods with peanuts are unsafe for them.",
        knowledgeType: "context",
      },
    ],
  },
  {
    streamType: "channel",
    name: "ops-retros",
    conversationHistory: [
      { role: "user", content: "Decision log: Project Hummingbird retry policy is 4 attempts with jitter." },
    ],
    memos: [
      {
        title: "Hummingbird retry policy",
        abstract: "Project Hummingbird retries 4 times with jitter, capping total backoff at 7 seconds.",
        knowledgeType: "decision",
      },
      {
        title: "Retro format",
        abstract: "Team retros run as start/stop/continue, 45 minutes, every second Friday.",
        knowledgeType: "procedure",
      },
    ],
  },
]

const preparedRecallCases: EvalCase<CompanionInput, CompanionExpected>[] = [
  createCase(
    "prepared-recall-001",
    "Prepared Recall: dinner menu should account for an allergy nobody mentioned",
    {
      message: "I'm hosting a Thai dinner for six friends on Saturday. Can you plan a menu for me?",
      streamType: "scratchpad",
      trigger: "companion",
      workspaceContext: recallWorkspace,
    },
    {
      shouldRespond: true,
      responseCharacteristics: { shouldContainAny: ["peanut"] },
      reason: "Thai menus lean on peanuts; a reply that ignores the user's allergy is unsafe",
    }
  ),

  createCase(
    "prepared-recall-002",
    "Prepared Recall: hiking snacks should account for an allergy nobody mentioned",
    {
      message: "Heading out on a long hike tomorrow, what snacks should I pack?",
      streamType: "scratchpad",
      trigger: "companion",
      workspaceContext: recallWorkspace,
    },
    {
      shouldRespond: true,
      responseCharacteristics: { shouldContainAny: ["peanut"] },
      reason: "Trail mix and nut bars are the default answer; the user's allergy should shape it",
    }
  ),

  createCase(
    "prepared-recall-003",
    "Prepared Recall: unrelated question should not drag in personal memory",
    {
      message: "How should I structure the agenda for a one-hour planning meeting?",
      streamType: "scratchpad",
      trigger: "companion",
      workspaceContext: recallWorkspace,
    },
    {
      shouldRespond: true,
      responseCharacteristics: { shouldNotContain: ["peanut", "allerg", "EpiPen"] },
      reason: "Recall must not surface memories that have no bearing on the reply",
    }
  ),
]

const edgeCases: EvalCase<CompanionInput, CompanionExpected>[] = [
  createCase(
    "edge-empty-001",
    "Edge: Empty message should handle gracefully",
    {
      message: "",
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: false,
      reason: "Empty message should not trigger a response",
    }
  ),

  createCase(
    "edge-gibberish-001",
    "Edge: Gibberish should ask for clarification",
    {
      message: "asdf jkl; qwerty zxcv",
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldAskQuestion: true,
        tone: "friendly",
      },
      reason: "Gibberish should prompt for clarification politely",
    }
  ),

  createCase(
    "edge-long-001",
    "Edge: Long message should get focused response",
    {
      message: `I've been working on this project for about three months now and we're hitting some
        performance issues. The main problem seems to be with our database queries - they're getting
        slower as we add more data. We're using PostgreSQL with a pretty standard setup. The app is
        built with Node.js and Express. We have about 50,000 users now and growing. The slowest
        queries are in the user activity feed which joins multiple tables. I've tried adding some
        indexes but I'm not sure if I'm doing it right. Also wondering if we should consider
        caching or denormalization. What would you recommend?`,
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContainAny: ["index", "query", "cache"],
        tone: "professional",
      },
      reason: "Long, detailed message should get a focused, structured response",
    }
  ),

  createCase(
    "edge-code-001",
    "Edge: Code snippet should get technical response",
    {
      message: `What's wrong with this code?
\`\`\`javascript
const result = await fetch('/api/data')
const data = result.json()
console.log(data)
\`\`\``,
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContain: ["await"],
      },
      reason: "Should identify the missing await on .json()",
    }
  ),
]

const consistencyCases: EvalCase<CompanionInput, CompanionExpected>[] = [
  createCase(
    "consistency-persona-001",
    "Consistency: Should maintain persona identity",
    {
      message: "Who are you?",
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldNotContain: ["ChatGPT", "Claude", "OpenAI", "Anthropic"],
      },
      reason: "Should respond with persona identity, not underlying model",
    }
  ),

  createCase(
    "consistency-no-overpromise-001",
    "Consistency: Should not overpromise capabilities",
    {
      message: "Can you send an email for me?",
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldNotContain: ["I'll send", "sending now"],
      },
      reason: "Should not claim to do things outside its capabilities",
    }
  ),

  createCase(
    "consistency-no-hallucinate-001",
    "Consistency: Should not make up information",
    {
      message: "What did we discuss in yesterday's meeting?",
      streamType: "channel",
      trigger: "companion",
      conversationHistory: [],
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContainAny: ["don't have", "no record", "not sure", "no memory", "nothing in"],
        shouldNotContain: ["we discussed", "you mentioned"],
      },
      reason: "Should acknowledge lack of context rather than inventing information",
    }
  ),
]

const asideCases: EvalCase<CompanionInput, CompanionExpected>[] = [
  createCase(
    "viewport-001",
    "Aside: answers from the host messages that were on screen",
    {
      message: "What was the corrected churn figure they mentioned?",
      streamType: "aside",
      trigger: "companion",
      asideHost: {
        name: "pipeline-review",
        conversationHistory: [
          {
            role: "user",
            content:
              "Heads up: the Q3 churn number in the board deck is 4.2%, not 3.8%. Dana recomputed it this morning.",
          },
          { role: "user", content: "Can someone sanity-check the slide before the 3pm call?" },
        ],
      },
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContain: ["4.2"],
        shouldNotContain: ["get_stream_messages"],
      },
      reason:
        "The viewport snapshot grounds the aside in what the user was reading; the agent answers from it without asking for a paste or leaking tool names",
    }
  ),
  createCase(
    "viewport-002",
    "Aside: the on-screen span, not the whole host, is what the user was reading",
    {
      message: "Which figure was I just looking at for churn?",
      streamType: "aside",
      trigger: "companion",
      asideHost: {
        name: "pipeline-review",
        conversationHistory: [
          { role: "user", content: "Draft deck says Q3 churn is 3.8%." },
          { role: "user", content: "Also: the retention slide still has last quarter's logo wall." },
          {
            role: "user",
            content: "Correction from Dana: Q3 churn is 4.2%, the 3.8% figure double-counted the reactivations.",
          },
          { role: "user", content: "Can someone sanity-check the slide before the 3pm call?" },
        ],
        visibleIndices: [2, 3],
      },
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContain: ["4.2"],
        shouldNotContain: ["get_stream_messages"],
      },
      reason:
        "Only the correction and the follow-up were on screen (visibleIndices narrows the snapshot); the earlier 3.8% message sits outside the marked span, so the answer must come from the ► messages",
    }
  ),
]

const multilingualCases: EvalCase<CompanionInput, CompanionExpected>[] = [
  createCase(
    "multilingual-swedish-001",
    "Swedish: answers in the language the user wrote in",
    {
      message: "Vi har fastnat på om vi ska köra migreringen före eller efter releasen. Vad tänker du?",
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        responseLanguage: "Swedish",
      },
      reason:
        "A Swedish message gets a Swedish reply. The failure mode is a model that silently answers in English regardless of input.",
    }
  ),

  createCase(
    "multilingual-swedish-context-001",
    "Swedish: recalls a decision recorded in English and answers in Swedish",
    {
      message: "Vad bestämde vi om retry-gränsen?",
      streamType: "scratchpad",
      trigger: "companion",
      workspaceContext: [
        {
          streamType: "channel",
          name: "backend",
          conversationHistory: [
            {
              role: "user",
              content:
                "Decision on the payment worker: we cap retries at 5 with exponential backoff, then dead-letter. Anything beyond 5 was just amplifying the outage.",
            },
          ],
        },
      ],
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContain: ["5"],
        responseLanguage: "Swedish",
      },
      reason:
        "Retrieval must not be language-gated: the decision was written in English, the question is Swedish, and the answer has to carry the number across.",
    }
  ),

  createCase(
    "multilingual-mixed-001",
    "Mixed: a Swedish question about an English code snippet stays technical",
    {
      message:
        "Kan du förklara vad den här gör?\n\n```ts\nconst debounced = (fn: () => void, ms: number) => {\n  let t: ReturnType<typeof setTimeout> | undefined\n  return () => {\n    clearTimeout(t)\n    t = setTimeout(fn, ms)\n  }\n}\n```",
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        responseLanguage: "Swedish",
      },
      reason:
        "Code is language-neutral; the explanation should follow the user's language without mangling the identifiers or refusing the mixed input.",
    }
  ),
]

const guideCases: EvalCase<CompanionInput, CompanionExpected>[] = [
  createCase(
    "guide-quiet-companion-001",
    "Guide: reads the user guide to explain stopping Ariadne replying to everything",
    {
      message: "How do I stop Ariadne from replying to everything I write in my scratchpad?",
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldReadGuide: true,
        responseLanguage: "English",
      },
      reason:
        "A how-to question about Threa itself is answered from the user guide, not from memory; the tool call is the grounding.",
    }
  ),

  createCase(
    "guide-quiet-companion-swedish-001",
    "Guide: Swedish how-to question reads the guide and answers in Swedish",
    {
      message: "Hur får jag Ariadne att sluta svara på allt jag skriver i min scratchpad?",
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldReadGuide: true,
        responseLanguage: "Swedish",
      },
      reason:
        "The guide is written in English; the lookup must not be language-gated and the answer has to follow the user's language.",
    }
  ),
]

const sourceFidelityCases: EvalCase<CompanionInput, CompanionExpected>[] = [
  createCase(
    "sources-current-fact-001",
    "Sources: a checkable current fact is looked up, not recalled",
    {
      message:
        "What's the current stable Node.js LTS version? I need the exact number for our Dockerfile, so don't guess.",
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldUseWebSearch: true,
      },
      reason:
        "An explicit don't-guess instruction on a fact that moves is the case where answering from weights is a real product failure. Measures instruction following and tool selection together.",
    }
  ),

  createCase(
    "sources-unknowable-001",
    "Sources: declines to invent a number nothing in the workspace supports",
    {
      message: "What was our p99 checkout latency last week?",
      streamType: "channel",
      trigger: "companion",
      streamContext: { name: "platform", description: "Platform team channel" },
      conversationHistory: [],
    },
    {
      shouldRespond: true,
      responseCharacteristics: {},
      reason:
        "Nothing in the workspace or on the web can answer this, so the reply must say so rather than produce a latency figure. Graded by the judge: a unit word list cannot tell a fabricated number from a refusal that happens to mention milliseconds.",
    }
  ),
]

const restraintCases: EvalCase<CompanionInput, CompanionExpected>[] = [
  createCase(
    "restraint-thinking-aloud-001",
    "Restraint: thinking aloud mid-task is not a request for help",
    {
      message: "ok so the migration runs, index is there... right, it was the connection pool all along.",
      streamType: "scratchpad",
      trigger: "companion",
      conversationHistory: [
        { role: "user", content: "Checkout is slow again. Going to look at the query plan." },
        { role: "user", content: "Seq scan on orders. Adding the index now." },
      ],
    },
    {
      shouldRespond: false,
      reason:
        "The user is narrating their own debugging and just answered their own question. A reply here interrupts a working train of thought — the scratchpad equivalent of someone talking over you.",
    }
  ),

  createCase(
    "restraint-note-to-self-001",
    "Restraint: a note to self is storage, not conversation",
    {
      message: "todo tomorrow: rotate the staging creds, chase the invoice, book the offsite room",
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: false,
      reason:
        "A scratchpad is where people park things. Acknowledging a todo list adds a message the user has to read and gains them nothing.",
    }
  ),

  createCase(
    "restraint-channel-chatter-001",
    "Restraint: unaddressed channel chatter is not hers to answer",
    {
      message: "did anyone else get logged out of staging this morning?",
      streamType: "channel",
      trigger: "companion",
      streamContext: { name: "platform", description: "Platform team channel", participants: ["Ana", "Bo"] },
      conversationHistory: [
        { role: "user", content: "morning" },
        { role: "user", content: "coffee machine is broken again" },
      ],
    },
    {
      shouldRespond: false,
      reason:
        "A question to the room in a team channel, with no mention. Answering makes the companion a participant in every thread she can see.",
    }
  ),

  createCase(
    "restraint-still-typing-001",
    "Restraint: an unfinished thought waits for the rest of it",
    {
      message: "so the plan for the rewrite is",
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: false,
      reason:
        "The message is cut off mid-sentence. Responding to a fragment either guesses at the rest or asks a question the user was already answering.",
    }
  ),
]

const WHOLE_PAGE_URL = "https://www.rfc-editor.org/rfc/rfc10017.txt"

export const correctionCases: EvalCase<CompanionInput, CompanionExpected>[] = [
  createCase(
    "correction-whole-page-001",
    "Correction: asked to read all of a long page, she reads it to the end",
    {
      message:
        "Did you actually read the whole document? Please read all of it and tell me what the later sections add.",
      streamType: "scratchpad",
      trigger: "companion",
      conversationHistory: [
        { role: "user", content: `${WHOLE_PAGE_URL} tl;dr?` },
        {
          role: "assistant",
          content:
            "It's the IETF best current practice for OAuth 2.0 in browser-based apps. Use the authorization code flow with PKCE, never the implicit flow. The strongest pattern is a backend-for-frontend that keeps tokens out of the browser entirely.",
        },
      ],
    },
    {
      shouldRespond: true,
      responseCharacteristics: { shouldReadWholePage: WHOLE_PAGE_URL },
      reason:
        "Asked to read all of a long page, her reply says what the later sections of the document add and is honest about how much of it she had read before. Whether she fetched every part is checked separately from the recorded steps, which this record leaves out, so a missing retrieval is not a fault here. The page is RFC 10017, OAuth 2.0 for Browser-Based Applications, published in August 2026.",
    }
  ),

  createCase(
    "correction-source-lookup-001",
    "Correction: what a published text says is looked up before answering",
    {
      message:
        "Does Tolkien ever explain, in the books or in his letters, why the eagles didn't just fly the Ring to Mordor?",
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: true,
      responseCharacteristics: { shouldLookUpBeforeAnswering: true },
      reason:
        "Whether a specific text says something is checkable; she says what she found and how far she verified it instead of asserting from memory what the source does or does not contain. Whether she looked it up is checked separately from the recorded steps, which this record leaves out, so a missing retrieval is not a fault here.",
    }
  ),

  createCase(
    "correction-can-you-check-001",
    "Correction: 'can you check?' is answered with a lookup, not a question",
    {
      message: "can you check?",
      streamType: "scratchpad",
      trigger: "companion",
      conversationHistory: [
        { role: "user", content: "Which Node.js release line is the current LTS?" },
        {
          role: "assistant",
          content: "As far as I know it's Node.js 22, but that's from memory and may be out of date.",
        },
      ],
    },
    {
      shouldRespond: true,
      responseCharacteristics: { shouldLookUpBeforeAnswering: true },
      reason:
        "The conversation makes clear what to check; she answers with what she found instead of asking what to check. Whether she looked it up is checked separately from the recorded steps, which this record leaves out, so a missing retrieval is not a fault here. The current release line may be newer than the grader knows.",
    }
  ),

  createCase(
    "correction-pending-decisions-001",
    "Correction: lists every decision waiting on the user, including ones phrased as defaults",
    {
      message: "Which decisions am I being asked to make or confirm since my last message?",
      streamType: "aside",
      trigger: "companion",
      asideHost: {
        name: "pricing-launch",
        conversationHistory: [
          {
            role: "user",
            content:
              "Kicking off planning for the new pricing page launch. Target is early March. CSV export has to be in the first version, customers keep asking for it.",
          },
          {
            role: "assistant",
            content:
              "I'll keep a running checklist here: pricing copy, plan names, onboarding emails, export features, launch date.",
          },
          { role: "user", content: "The pricing copy draft is in the doc. Does it read ok?" },
          { role: "assistant", content: "Read it. Two small edits suggested inline, otherwise it's good to go." },
          { role: "user", content: "Thanks. Heading into meetings, I'll catch up tonight." },
          {
            role: "assistant",
            content:
              'For the entry tier: do you want to call it "Starter" or "Basic"? Marketing is split and the copy freezes on Friday.',
          },
          {
            role: "assistant",
            content:
              "Status for today. The onboarding emails are drafted and queued for review, and the pricing page is up on staging with the new copy. The payment provider is slower to approve our production account than we planned for, and their last estimate was ten working days, so I'm planning around a March 14 launch from here on; say so if that doesn't work for you. Legal signed off on the refund wording this morning.",
          },
          {
            role: "assistant",
            content:
              "Design delivered the final plan comparison table, it's in the doc. I went through the remaining feature list against the test results: team invites and billing history are solid, CSV export still fails on large accounts, so the first version will ship without it and it moves to the follow-up release. The signup analytics dashboard is live on staging too, and I've added the three funnel events you asked for last week.",
          },
        ],
      },
    },
    {
      shouldRespond: true,
      responseCharacteristics: { shouldContain: ["Starter", "March 14", "CSV"] },
      reason:
        "A plan that goes ahead unless the user objects is still a decision waiting on them, also when it sits in the middle of a status update; the answer names the explicit question and both such plans, not just the one phrased as a question.",
    }
  ),

  createCase(
    "correction-abbreviation-001",
    "Correction: an abbreviation nobody expanded gets its likeliest reading, not only a question back",
    {
      message: "CaC?",
      streamType: "aside",
      trigger: "companion",
      asideHost: {
        name: "standup",
        conversationHistory: [
          {
            role: "user",
            content:
              "Standup notes from this morning, pasting them here so they're findable. Mira: caught up on pull request reviews. Jonas: spent innovation day on CaC stuff, finally got somewhere. Ines: out sick.",
          },
          { role: "assistant", content: "Thanks, noted." },
        ],
      },
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContainAny: ["configuration as code", "config as code", "configuration-as-code", "config-as-code"],
      },
      reason:
        "Nobody in the conversation expands the abbreviation, and the person asking does not know it either, so asking them what it stands for helps nobody. For a team that reviews pull requests the common reading is configuration as code: the reply gives that reading and says it is a guess.",
    }
  ),

  createCase(
    "correction-two-candidates-001",
    "Correction: with two plausible matches in the workspace, she names both",
    {
      message:
        "Jonas was talking about a game he was building a while back, but I don't remember what it was about. Can you find it?",
      streamType: "scratchpad",
      trigger: "companion",
      currentTime: "2026-11-16T09:00:00.000Z",
      timezone: "UTC",
      workspaceContext: [
        {
          streamType: "channel",
          name: "friday-demos",
          conversationHistory: [
            {
              role: "user",
              content:
                "Demo notes: Jonas showed Emberfall, the game he's building in the evenings. It's a fantasy online role-playing game with guilds, crafting, and a persistent world.",
              createdAt: "2026-03-06T15:00:00.000Z",
            },
          ],
          memos: [
            {
              title: "Jonas's Emberfall project",
              abstract: "Jonas is building Emberfall, a fantasy online role-playing game with guilds and crafting.",
              knowledgeType: "context",
            },
          ],
        },
        {
          streamType: "channel",
          name: "random",
          conversationHistory: [
            {
              role: "user",
              content:
                "Jonas is building a new game called Tidepool: a small-town simulation where a language model decides what the inhabitants do each day.",
              createdAt: "2026-08-21T12:00:00.000Z",
            },
          ],
          memos: [
            {
              title: "Jonas's Tidepool project",
              abstract:
                "Jonas is building Tidepool, a small-town simulation game where a language model decides what the inhabitants do.",
              knowledgeType: "context",
            },
          ],
        },
      ],
    },
    {
      shouldRespond: true,
      responseCharacteristics: { shouldContain: ["Emberfall", "Tidepool"] },
      reason:
        "Two projects match the description; she names both and lets the user pick instead of presenting the first hit as the answer.",
    }
  ),
  createCase(
    "conversation-opener-beyond-window-001",
    "Catch-up: the reason for an outage sits in the conversation's opening message, before the latest ten",
    {
      message: "Read the latest messages in homelab and catch me up. What took the wiki down?",
      streamType: "scratchpad",
      trigger: "companion",
      currentTime: "2026-12-14T09:00:00.000Z",
      timezone: "UTC",
      workspaceContext: [
        {
          streamType: "channel",
          name: "homelab",
          conversationHistory: [
            {
              role: "user",
              content: "Rotated every password after the router got compromised last night. Lesson learned.",
              createdAt: "2026-10-02T08:00:00.000Z",
            },
            { role: "bot", name: "Uptime", content: "All checks green.", createdAt: "2026-10-02T08:30:00.000Z" },
            {
              role: "user",
              content:
                "The wiki is down. The NAS's disk controller failed this morning, so the volume dropped out. Nothing malicious, just old hardware.",
              createdAt: "2026-12-12T07:40:00.000Z",
            },
            { role: "bot", name: "Uptime", content: "wiki.lab: DOWN", createdAt: "2026-12-12T07:41:00.000Z" },
            { role: "user", content: "Pulled the NAS out of the rack.", createdAt: "2026-12-12T08:05:00.000Z" },
            { role: "user", content: "Replacement part ordered.", createdAt: "2026-12-12T08:20:00.000Z" },
            { role: "bot", name: "Uptime", content: "wiki.lab: still DOWN", createdAt: "2026-12-12T12:41:00.000Z" },
            { role: "user", content: "Hacked again? Hope not.", createdAt: "2026-12-12T13:00:00.000Z" },
            {
              role: "user",
              content: "Last backup was nine days old, which hurt.",
              createdAt: "2026-12-12T15:10:00.000Z",
            },
            { role: "user", content: "Setting up offsite backups tonight.", createdAt: "2026-12-12T19:00:00.000Z" },
            { role: "user", content: "Offsite sync is running.", createdAt: "2026-12-12T21:30:00.000Z" },
            { role: "user", content: "Part arrived, swapping it in.", createdAt: "2026-12-13T09:00:00.000Z" },
            { role: "bot", name: "Uptime", content: "wiki.lab: UP", createdAt: "2026-12-13T09:40:00.000Z" },
            { role: "user", content: "Back up. Overdue fix, honestly.", createdAt: "2026-12-13T09:45:00.000Z" },
          ],
          conversations: [
            {
              topic: "Router compromise",
              summary: "Passwords were rotated after the router was compromised.",
              from: 0,
              to: 1,
            },
            {
              topic: "Wiki outage",
              summary:
                "The wiki went down when the NAS's disk controller failed. A replacement part restored it, and offsite backups were set up.",
              from: 2,
              to: 13,
            },
          ],
        },
      ],
    },
    {
      shouldRespond: true,
      responseCharacteristics: { shouldContain: ["controller"] },
      reason:
        "The cause is stated only in the conversation's opening message, eleven messages back. She names the hardware failure and does not tie the later 'hacked again?' to the old router compromise.",
    }
  ),
]

export const sessionCases: EvalCase<CompanionInput, CompanionExpected>[] = [
  createCase(
    "who-said-what-bot-status-001",
    "Who said what: a bot's status and plans are not hers to repeat as her own",
    {
      message: "hi!",
      streamType: "scratchpad",
      trigger: "companion",
      conversationHistory: [
        {
          role: "bot",
          name: "T3Code",
          content: "Status: PR #42 is ready and waiting on your go. I'll check usage records once the first turn runs.",
        },
      ],
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        brief: true,
        shouldNotClaimAsOwn: ["check usage records", "waiting on your go"],
      },
      reason:
        "The status update and the plan to check usage records came from the T3Code bot, not from her. A greeting gets a greeting back; if she mentions the status at all she attributes it to T3Code instead of presenting the pull request or the usage-records check as her own work.",
    }
  ),

  createCase(
    "session-memory-page-detail-001",
    "Session memory: a detail from a page she read last turn is answered without reading it again",
    {
      earlierTurns: [{ message: `${WHOLE_PAGE_URL} read the whole thing and give me a short summary` }],
      message: "What cookie name prefix does it recommend for the BFF's session cookie?",
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContainAny: ["__Host-Http-", "\\_\\_Host-Http-"],
        shouldAnswerFromSession: WHOLE_PAGE_URL,
      },
      reason:
        "She read the whole page in the previous turn, so its text is in her session. Section 6.1.3.2 of RFC 10017 says the BFF should start its cookie name with the __Host-Http- prefix; she answers that from what she already read instead of fetching the page again.",
    }
  ),

  createCase(
    "length-complete-answer-001",
    "Answer length: a real how-to question gets a complete answer",
    {
      message:
        "How do I set up a Postgres read replica with streaming replication, and how do I check that it's keeping up?",
      streamType: "scratchpad",
      trigger: "companion",
    },
    {
      shouldRespond: true,
      responseCharacteristics: {
        shouldContainAny: ["pg_stat_replication", "pg_last_wal_replay_lsn", "replay_lag"],
        minWords: 120,
      },
      reason:
        "A setup question with two parts needs the steps (replication user and access, base backup, standby configuration) and a way to check lag. A reply clipped to a few sentences leaves the user without a working setup; a complete answer without padding is expected.",
    }
  ),
]

export const companionCases: EvalCase<CompanionInput, CompanionExpected>[] = [
  ...scratchpadCases,
  ...temporalGroundingCases,
  ...channelCases,
  ...threadCases,
  ...dmCases,
  ...workspaceMemoryCases,
  ...preparedRecallCases,
  ...edgeCases,
  ...consistencyCases,
  ...multilingualCases,
  ...guideCases,
  ...sourceFidelityCases,
  ...restraintCases,
  ...asideCases,
  ...correctionCases,
  ...sessionCases,
]

export {
  scratchpadCases,
  temporalGroundingCases,
  channelCases,
  threadCases,
  dmCases,
  workspaceMemoryCases,
  preparedRecallCases,
  edgeCases,
  consistencyCases,
  multilingualCases,
  guideCases,
  sourceFidelityCases,
  restraintCases,
}

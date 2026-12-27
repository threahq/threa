# AI Model Reference

**Last updated:** 2026-12-18

The models Threa may use (INV-16), their prices, and why each is or isn't used.

## Price table

All figures per 1M tokens, re-verified against the OpenRouter catalogue on 2026-12-14. Temporary OpenRouter discounts are excluded; Luna's listed discounted rates were normalized to its standard rates. **Verify before making a model-choice argument** — this table was wrong about `claude-haiku-4.5` by 4× for months, and five components were pinned to it on the strength of that number:

```bash
curl -s https://openrouter.ai/api/v1/models -H "Authorization: Bearer $OPENROUTER_API_KEY" \
 | jq -r '.data[] | select(.id|test("MODEL")) | [.id,(.pricing.prompt|tonumber*1e6),(.pricing.completion|tonumber*1e6),(.pricing.input_cache_read//"-"),(.pricing.input_cache_write//"-")] | @tsv'
```

| Model                           | Input  | Output | Cache read | Cache write | Context |
| ------------------------------- | ------ | ------ | ---------- | ----------- | ------- |
| `openai/gpt-5.4-nano`           | $0.20  | $1.25  | $0.02      | free        | 400K    |
| `openai/gpt-5.4-mini`           | $0.75  | $4.50  | $0.075     | free        | 400K    |
| `openai/gpt-5.6-luna`           | $0.20  | $1.20  | $0.02      | **$0.25**   | 1.05M   |
| `openai/gpt-6-luna`             | $0.10  | $0.50  | $0.01      | **$0.125**  | 1.05M   |
| `openai/gpt-6-luna-pro`         | $0.10  | $0.50  | $0.01      | **$0.125**  | 1.05M   |
| `openai/gpt-5.6-terra`          | $2.00  | $12.00 | $0.20      | $2.50       | 1.05M   |
| `openai/gpt-6.1-terra`          | $1.00  | $5.00  | $0.05      | $1.25       | 1.05M   |
| `openai/gpt-5.6-sol`            | $5.00  | $30.00 | $0.50      | $6.25       | 1.05M   |
| `openai/gpt-6.2-sol`            | $2.00  | $10.00 | $0.10      | $2.50       | 1.05M   |
| `openai/gpt-6.3-astra`          | $8.00  | $40.00 | $0.40      | $10.00      | 1.05M   |
| `anthropic/claude-haiku-5.5`    | $0.10  | $0.50  | $0.01      | $0.125      | 1M      |
| `anthropic/claude-haiku-4.5`    | $1.00  | $5.00  | $0.10      | $1.25       | 200K    |
| `anthropic/claude-sonnet-5.6`   | $2.00  | $10.00 | $0.10      | $2.50       | 1M      |
| `anthropic/claude-sonnet-5.5`   | $2.00  | $10.00 | $0.10      | $2.50       | 1M      |
| `anthropic/claude-sonnet-5`     | $2.00  | $10.00 | $0.20      | $2.50       | 1M      |
| `anthropic/claude-sonnet-4.6`   | $3.00  | $15.00 | $0.30      | $3.75       | 1M      |
| `anthropic/claude-opus-5.6`     | $4.00  | $20.00 | $0.20      | $5.00       | 1M      |
| `anthropic/claude-opus-5.5`     | $4.00  | $20.00 | $0.20      | $5.00       | 1M      |
| `anthropic/claude-opus-5`       | $5.00  | $25.00 | $0.50      | $6.25       | 1M      |
| `anthropic/claude-fable-5.2`    | $8.00  | $40.00 | $0.20      | $10.00      | 1M      |
| `google/gemini-2.5-flash-lite`  | $0.10  | $0.40  | $0.01      | $0.083      | 1M      |
| `google/gemini-3.1-flash-lite`  | $0.25  | $1.50  | $0.025     | $0.083      | 1M      |
| `google/gemini-3.5-flash-lite`  | $0.30  | $2.50  | $0.03      | $0.083      | 1M      |
| `google/gemini-3.6-flash`       | $0.75  | $3.75  | $0.075     | $0.0417     | 1M      |
| `google/gemini-3.8-flash`       | $0.825 | $4.125 | $0.0825    | $0.0417     | 1M      |
| `google/gemini-4-neon`          | $3.00  | $15.00 | $0.15      | $0.083      | 1M      |
| `google/gemini-4-hydrogen`      | $1.50  | $7.50  | $0.075     | $0.083      | 1M      |
| `google/gemini-4-carbon`        | $4.00  | $20.00 | $0.20      | $0.375      | 1M      |
| `google/gemini-4-argon`         | $4.00  | $20.00 | $0.20      | $0.375      | 1M      |
| `openai/text-embedding-3-small` | $0.02  | —      | —          | —           | —       |
| `subq/subq-savant-1.5`          | $0.10  | $0.50  | $0.01      | $0.10       | 4M      |
| `subq/subq-savant-1.4`          | $0.10  | $0.50  | $0.01      | $0.10       | 4M      |

`packages/agent-runtime/src/ai/models.yaml` is the inference registry (capabilities, single-region models); its header owns the scope. [Decision Models](#decision-models) sit outside it.

**Cache columns are not a footnote — they change which model is cheapest.**

- **Free writes (OpenAI family).** Caching is automatic and costs nothing to attempt, so a stable ≥1024-token prefix is pure upside. A cache miss bills the normal input rate.
- **Paid writes (Anthropic, Google, and Luna).** A miss on a cacheable-size prompt bills the **write** rate, not the input rate. GPT-6 Luna bills $0.125 on a miss or $0.01 on a hit; its $0.10 headline input rate applies below the cache floor. Prompts above 272K tokens use the long-context rate ($0.20 input, $0.75 output, $0.02 cache read, $0.25 cache write).
- **Anthropic and Google need an explicit breakpoint** (`applyCacheBreakpoints`, `packages/agent-runtime/src/ai/ai.ts`); the OpenAI family needs only prefix stability.
- **A prefix only caches if it is genuinely a prefix.** Interpolating a date, a language rule, or a message list _above_ the static block truncates the cacheable span to whatever precedes the first variable — commonly a few dozen tokens, under the 1024-token floor, so nothing caches at all.

## Tiers and recommendations

`models.yaml` owns each chat model's tier, recommended rank, and successor; the registry rejects a file that breaks these rules at load.

- **Standard** models are available to every workspace.
- **Premium** models need the workspace admin switch "Premium models" (default off).
- **Locked** models need the workspace feature flag set from the control plane; without it they show as "Needs a higher plan".
- **Recommended** models lead the picker in their ranked order.
- **Superseded** models name a newer successor and move to "Older models"; they stay selectable and keep working.

## Model Format

A **model id** names a model, not a provider: `lab/model`, for example `anthropic/claude-haiku-5.5`, `subq/subq-savant-1.5` or `elevenlabs/scribe-v2-realtime`. Stored data (persona models, overrides, workspace and user preferences, voice sessions, usage records) and every user choice hold model ids.

A **route** says where to run a model: `provider:providerModelId`, for example `anthropic:claude-haiku-5-5` or `openrouter:anthropic/claude-haiku-5.5`. `models.yaml` keys each model by its model id and lists its routes. A model's OpenRouter route equals its model id (`openrouter:anthropic/claude-haiku-5.5` runs `anthropic/claude-haiku-5.5`); the registry rejects a file that breaks this. Provider ids can differ from the model id in spelling: Anthropic uses hyphens where OpenRouter uses dots (`claude-haiku-5-5`, not `claude-haiku-5.5`).

The backend runs a model id on the first route whose provider is configured, in the order: the lab's own API, then OpenRouter (`ROUTE_PRIORITY`, `packages/agent-runtime/src/ai/ai.ts`). A model with no configured route is unavailable and not offered. When a turn fails on a provider, the next attempt runs the same model on its next route before falling back to another model. Prod has keys for OpenRouter and SubQ; `ANTHROPIC_API_KEY` is optional and unset in prod, so Claude models run through OpenRouter there.

A `provider:model` string passed where a model is expected is an **explicit route pin**: it runs exactly as named, with no route choice. The standalone memory service (`apps/memory`, `packages/memory`), the enclave, evals and decision models use pins. Direct routes are priced from the price tables in `packages/agent-runtime/src/ai/ai.ts`, which are also the list of direct models that can run; `modelKind` reads a model's kind (language, embedding or decisions) from which table lists it. Direct providers return no dollar cost, so a direct route whose model those tables do not list is refused.

Direct routes in use:

- `anthropic:*`: the Anthropic API, language models only. Needs `ANTHROPIC_API_KEY`. Priced from `ANTHROPIC_PRICES`.
- `typesafe:jev-1.13.0`: Jev from TypeSafe directly (`POST https://api.typesafe.ai/v1/systemone`), decisions only, through `ai.generateDecisions()`. Needs `TYPESAFE_API_KEY`. Priced from `TYPESAFE_PRICES`: $0.042 per 1M input tokens, output free. The direct id carries the patch version: `jev-1.13.0`, not `jev-1.13`.
- `openai:text-embedding-3-small`: OpenAI directly. Needs `OPENAI_API_KEY`. Priced from `OPENAI_EMBEDDING_PRICES` at $0.02 per 1M tokens. Same model and 1536 dimensions as `openrouter:openai/text-embedding-3-small`.
- `openai:gpt-6-luna`: OpenAI directly, through Chat Completions. Needs `OPENAI_API_KEY`. Priced from `OPENAI_LANGUAGE_PRICES`: $0.125 per 1M uncached input tokens, $0.50 output, $0.01 cache read. Past 1024 prompt tokens OpenAI bills uncached input as a cache write at $0.125 (observed 2026-12-07: a 4022-token prompt reported 4019 `cache_write_tokens`), and the SDK drops that count, so all uncached input is priced at the write rate. A prompt under 1024 tokens bills $0.10 and is over-counted by a quarter. `gpt-6-luna` rejects any temperature but the default on Chat Completions (HTTP 400 `unsupported_value`), so `createAI` sends none to `openai:` models.

The memory service's `decisions` path also takes a language model, which then does the decision model's work: see "Without a decision model" in `docs/memory/runbook.md`.

`bun run check:model-ids` checks that every model id and route literal in source and eval config names a registered model, one of its routes, a direct price-table model, or the decision model.

**Note:** OpenRouter uses version numbers (e.g., `claude-sonnet-5`), not date-suffixed versions (e.g., `claude-sonnet-4-20250514`). Don't use date suffixes - they don't exist on OpenRouter.

## Inference Models

Everything listed here is also in `models.yaml`, so it is offered in the persona
model picker. The two lists are meant to stay identical — an entry is an offer.

### anthropic/claude-fable-5.2

**Name:** Claude Fable 5.2

**Description:** Anthropic's most capable model, above Opus, with gains over Fable 5.1 in coding, reasoning and vision. 1M context. `claude-mythos-5.2` is the same model offered only to verified organizations and is deliberately not listed.

**When to use:** explicit selection only. No production component defaults to it. Added 2026-12-14; no Threa eval has run against it.

---

### anthropic/claude-opus-5.6

**Name:** Claude Opus 5.6

**Description:** Anthropic's flagship, successor to Opus 5.5 at the same price, released 2026-12-21. 1M context, image and file input, tool calling and structured output. Thinking is always on; default effort `medium`.

**When to use:** explicit selection only, premium tier. No production component defaults to it; no Threa eval has run against it.

**Use instead of:** `claude-opus-5.5` and `claude-opus-5`.

---

### anthropic/claude-opus-5.5

**Name:** Claude Opus 5.5

**Description:** Anthropic's flagship, successor to Opus 5. 1M context, image and file input, tool calling and structured output.

**When to use:** superseded by `claude-opus-5.6`; it stays selectable and keeps working. No production component defaults to it. Added 2026-10-10 to keep the registry current; no Threa eval has run against it.

---

### anthropic/claude-opus-5

**Name:** Claude Opus 5

**Description:** Anthropic's flagship, for demanding reasoning, coding and long-horizon agentic work. 1M context. Same per-token price as the Opus 4.x line it replaces, with a larger context window than Opus 4.5.

**When to use:**

- Low-volume, high-stakes calls where quality dominates cost
- Offered in the picker as an `escalationModel`. It was Ariadne's default escalation until 2026-08-31, when Terra took that slot — see the Terra entry.

**Use instead of:** any Opus 4.x.

---

### anthropic/claude-sonnet-5.6

**Name:** Claude Sonnet 5.6

**Description:** Anthropic's mid tier, successor to Sonnet 5.5 at the same price, released 2026-12-21. 1M context, image and file input, tool calling and structured output. Thinking is always on; default effort `medium`.

**When to use:** a default delegation model since 2026-12-22, replacing `claude-sonnet-5.5` at the same price, and recommended second in the picker. No other production component defaults to it; no Threa eval has run against it.

**Use instead of:** `claude-sonnet-5.5`, `claude-sonnet-5` and `claude-sonnet-4.6`.

---

### anthropic/claude-sonnet-5.5

**Name:** Claude Sonnet 5.5

**Description:** Anthropic's mid tier, successor to Sonnet 5. 1M context, image and file input, tool calling and structured output.

**When to use:** superseded by `claude-sonnet-5.6`; it stays selectable and keeps working. Was a default delegation model from 2026-12-14 to 2026-12-22. No production component defaults to it now; no Threa eval has run against it.

---

### anthropic/claude-sonnet-5

**Name:** Claude Sonnet 5

**Description:** Near-Opus quality on agentic and coding work at Sonnet cost. Adaptive thinking on by default; the tokenizer produces ~30% more tokens for the same text than Sonnet 4.6, so per-request cost is roughly a wash despite the lower per-token price. 1M context.

**Pricing:** introductory through 2026-08-31; $3.00 / $15.00 after.

**When to use:**

- Complex reasoning and multi-turn agent conversations
- Was the default Ariadne persona model from 2026-07-11 to 2026-08-27, on the July 2026 companion eval against 4.6 (51/84 vs 46/84 case-runs, best judge quality) at ~34% higher per-conversation cost and ~30% higher latency. Replaced by Luna as a product decision, not an eval result — see the Luna entry.

**Use instead of:** `claude-sonnet-4.6`

---

### anthropic/claude-sonnet-4.6

**Name:** Claude Sonnet 4.6

**Description:** The prior Sonnet generation. Kept so personas already pinned to it keep resolving, and because the July 2026 companion eval measured it directly against Sonnet 5, so the comparison is real rather than assumed.

**When to use:** nothing new. Prefer `claude-sonnet-5` — cheaper and it won the eval.

The general researcher (`general_research`) pinned 4.6 until 2026-08-31. It now inherits the calling turn's model: on a backend persona turn that is the resolved turn model, escalation included; an enclave turn always forwards the persona's base model, since enclave turns never escalate. `gpt-6-luna` is the fallback where there is no calling turn, and an eval's `general:researcher` override outranks both. No code path selects 4.6 by default any more.

Research cost now follows the turn: a persona pinned to Opus 5 researches at Opus prices, where the same research used to bill at Sonnet 4.6's.

---

### anthropic/claude-haiku-5.5

**Name:** Claude Haiku 5.5

**Description:** Anthropic's small tier, successor to Haiku 4.5. 1M context, image and file input, tool calling and structured output. OpenRouter lists EU endpoints (Vertex `europe`, Bedrock `eu-west-1`) at 10% above the global rate. Regional routing has not been verified for Threa.

**Pricing:** above 100K prompt tokens it bills 5×: $0.50 / $2.50, cache read $0.05, cache write $0.625. Luna's long-context step is 2× and starts at 272K.

**When to use:**

- Default Ariadne persona model since 2026-10-10. A custom persona started from scratch begins on the same model, and the companion eval suites run on it by default (`COMPANION_MODEL_ID`).
- General research (`general_research`) on an Ariadne turn, since that sub-agent inherits the calling turn's model. Workspace research stays on `gpt-6-luna`.
- A delegable subagent model, off until an admin enables it.

**On the Ariadne default.** It is Kristoffer's product call to try it in use, and the trial below does not show it ahead of `gpt-6-luna`. Two runs per case on 2026-10-10, same Ariadne prompt, workspace research left on Luna:

- `persona-style`: 14/14 for both. Haiku cost 2.3× as much ($0.017 against $0.007) because it called workspace research on personal questions Luna answered directly.
- `brief-correction`: Haiku 11/14, Luna 14/14. Haiku wrote a newly stated decision to an empty brief 1 time in 4. It corrected an existing brief 4/4.
- `memory-recall`: Haiku 79/88, Luna 84/88 as judged. Four of Haiku's misses add true detail the expected string leaves out, and two are sessions the eval harness failed.
- The `companion` suite has not run against it.

An Ariadne turn above 100K prompt tokens bills at the 5× rate above. The default context window (80K characters, 20 messages) sits well below that; a turn with large tool results can cross it.

**Use instead of:** `claude-haiku-4.5`

---

### anthropic/claude-haiku-4.5

**Name:** Claude Haiku 4.5

**Description:** Fast, but **not the cheap tier** — the most expensive small model here, above `gpt-5.4-mini` on both axes and 5× `gpt-5.4-nano` on input.

**When to use:** nothing. No production component selects it.

This entry read `$0.25/$1.25` until 2026-07-27 — 4× under the real price. On the strength of that number five components were pinned to haiku "for cost" (companion summary, workspace-agent plan/eval, turn digest, supersede validator, the Empty Agent shell). All five now use Luna. Left in the registry so a persona deliberately pinned to it keeps resolving.

**Use instead:** `gpt-6-luna`.

---

### openai/gpt-5.4-nano

**Name:** GPT-5.4 Nano

**Description:** Cheapest model here. Designed for classification, extraction and ranking. 400K context.

**When to use:** nothing new. Luna is cheaper at its undiscounted price and stronger on the evaluated classification suites.

**Caution:** re-tested July 2026 on the memo-classifier and boundary-extraction suites and rejected for both — it classified real knowledge as not-worthy 6/9 with the same three misses every round (silent knowledge loss) and failed sandwich-split/gap-resume every round (30–33/35 against mini's 33–35/35). Cheap, but not for anything where a miss is invisible.

---

### openai/gpt-5.4-mini

**Name:** GPT-5.4 Mini

**Description:** The workhorse. Structured output and abstractive writing at a small-model price, ~2s per call, no cache-write premium. 400K context.

**When to use:** nothing new. Production text components moved to Luna after its July 2026 price cut.

---

### openai/gpt-6-luna

**Name:** GPT-6 Luna

**Description:** Fast tier of the GPT-6 series. 1.05M context, image and file input, tool calling and structured output. Available through OpenRouter's OpenAI and Amazon Bedrock providers. Regional routing has not yet been verified for Threa.

**When to use:** Production defaults formerly pinned to GPT-5.6 Luna: classification, extraction, summarization, most attachment processing and the no-turn general-research fallback. It was Ariadne's default from 2026-09-22 to 2026-10-10; see the `claude-haiku-5.5` entry. Image captioning remains on GPT-5.6 Luna after GPT-6 missed OCR text in the image-caption suite. Existing explicit GPT-5.6 Luna selections remain valid. This is a product trial, not a Threa eval result; compare production behavior and task suites before claiming quality parity.

---

### openai/gpt-6-luna-pro

**Name:** GPT-6 Luna Pro

**Description:** The same weights as `gpt-6-luna`, served with `reasoning.mode: pro`. 1.05M context.

**Pricing:** the `gpt-6-luna` sheet per token. Pro mode spends more reasoning tokens per call, so a call costs more than the same call on `gpt-6-luna`.

**When to use:** explicit selection only. No production component defaults to it. Added 2026-10-10 to keep the registry current; no Threa eval has run against it.

---

### openai/gpt-5.6-luna

**Name:** GPT-5.6 Luna

**Description:** Fast, high-volume tier of the GPT-5.6 series. 1.05M context. Available EU-pinned. A `gpt-5.6-luna-pro` variant (same price) serves the same weights with `reasoning.mode: pro`.

**Pricing:** $0.25 per 1M on a cache miss; the $0.20 headline input rate applies below the 1024-token cache floor. Long-context pricing begins at 272K tokens ($0.40/$1.80).

**When to use:**

- Former default Ariadne companion persona model (2026-08-27 to 2026-09-22); retained for explicit selections
- Default LLM-as-judge model for the eval suites (`EVAL_JUDGE_MODEL`), kept stable for comparisons
- Prior default for classification, extraction, ranking, naming, transcript polish, summarization, image captioning, OCR, attachment processing, memo memorization and tool-call guarding
- Prior no-turn fallback for the general researcher (2026-08-31 to 2026-09-22). Callers with a turn of their own pass their own model instead.

**On the Ariadne default — read this before citing it as an eval win.** It is
Kristoffer's product call, taken on Luna's cost and his own use of it, and the
August 2026 comparison did NOT establish quality parity with `claude-sonnet-5`.
What that attempt produced:

- The one credit-clean head-to-head ran on a harness with four defects since
  fixed, and had sonnet-5 marginally AHEAD: 52/105 vs 48/105 case-runs, judge
  quality 0.661 vs 0.659 — a dead heat.
- The run that showed Luna far ahead (84/117 vs 43/117) is void: the OpenRouter
  key hit its weekly cap and rejected 1428 sonnet-5 calls. Luna survived that
  run _because_ its requests reserve fewer tokens. That number measures the
  credit ceiling, not the models, and it is the single most misleading artifact
  of the exercise.
- The clean rerun was killed by SIGTERM at 126/324 case-runs and never finished.

So the honest status is _unmeasured_, not _equal_. `evals/companion-model-comparison.yaml`
runs the comparison; finish it before this entry claims anything about quality.

**Eval history (July 2026, 6-run tallies vs `gpt-5.4-mini`):** memorizer 10/10 cases perfect against mini's 8/10 — Luna never leaked the anti-gossip residuals and never inverted a decision direction; boundary-extraction effectively tied (0.996 vs 0.992); memo-classifier tied (11/11 both). Luna was ~40% slower per call, but the price cut makes it cheaper than both 5.4 tiers, so every production task previously on a GPT-5.4 tier now uses Luna.

---

### openai/gpt-5.6-terra

**Name:** GPT-5.6 Terra

**Description:** Balanced tier of the GPT-5.6 series, between Sol and Luna. Everyday coding, reasoning and agentic work. 1.05M context.

**When to use:** nothing new. It was Ariadne's default `escalationModel` and a default delegation model from 2026-08-31 to 2026-12-14; `gpt-6.1-terra` replaced it in both. Kept so explicit selections keep resolving.

---

### openai/gpt-5.6-sol

**Name:** GPT-5.6 Sol

**Description:** Flagship of the GPT-5.6 series. Complex reasoning, coding and agentic workflows, strongest on multi-step command-line work. 1.05M context.

**When to use:** not evaluated here yet. Offered in the picker; nothing selects it by default.

---

### openai/gpt-6.1-terra

**Name:** GPT-6.1 Terra

**Description:** Mid tier of the GPT-6.1 series, below Sol. Everyday agentic, coding and writing work, strong at reading screenshots. 1.05M context.

**When to use:** default `escalationModel` for Ariadne since 2026-12-14, replacing `gpt-5.6-terra` at under half its price, and a default delegation model. A product decision, not an eval result: no Threa eval has run against it.

**Use instead of:** `openai/gpt-5.6-terra`, at under half its price.

---

### openai/gpt-6.2-sol

**Name:** GPT-6.2 Sol

**Description:** Upgrade to GPT-6.1 Sol and below flagship Astra. An efficient, versatile everyday model. 1.05M context.

**When to use:** explicit selection only. No production component defaults to it. Added 2026-12-14; no Threa eval has run against it.

**Use instead of:** `openai/gpt-5.6-sol`, at a third of its price.

---

### openai/gpt-6.3-astra

**Name:** GPT-6.3 Astra

**Description:** Flagship of the GPT-6.3 series (released 2026-12-11), for the hardest agentic coding, engineering and professional work. 1.05M context. OpenRouter also lists audio input; the registry lists only text and image because no code path feeds it audio.

**When to use:** explicit selection only. No production component defaults to it. Added 2026-12-14; no Threa eval has run against it.

---

### google/gemini-2.5-flash-lite

**Name:** Gemini 2.5 Flash Lite

**Description:** Cheapest vision-capable model here. 1M context.

**When to use:** a candidate for `image-caption`, which runs `gpt-5.6-luna` in production. Measure it with `evals/suites/image-caption` — the captioner's own suite, which calls `analyzeImage` — not `evals/suites/multimodal-vision`, which drives `PersonaAgent.run()` and never touches the captioner. Captions feed boundary extraction, memo extraction and agent context, so an unmeasured regression there is silent.

---

### google/gemini-3.1-flash-lite

**Name:** Gemini 3.1 Flash Lite

**Description:** GA high-efficiency multimodal model for low-latency, high-volume work. 1M context.

**When to use:** not evaluated here yet. A candidate for `image-caption` alongside 2.5 Flash Lite — run `evals/suites/image-caption` against it before switching.

---

### google/gemini-3.5-flash-lite

**Name:** Gemini 3.5 Flash Lite

**Description:** High-efficiency model with upgraded agentic behaviour, aimed at subagents running focused tasks. 1M context.

**When to use:** not evaluated here yet.

---

### google/gemini-3.6-flash

**Name:** Gemini 3.6 Flash

**Description:** Google's current high-efficiency model for coding and agentic workflows. 1M context.

**When to use:** not evaluated here yet. Note the cache-write rate is far below the read-heavy Anthropic/OpenAI premium tiers, so a stable prefix pays back quickly here.

---

### google/gemini-3.8-flash

**Name:** Gemini 3.8 Flash

**Description:** Google's most capable Flash, successor to 3.6 and 3.7 Flash. 1M context.

**When to use:** explicit selection only. No production component defaults to it. Added 2026-12-14; no Threa eval has run against it.

**Use instead of:** `google/gemini-3.6-flash` and the removed `google/gemini-2.5-flash`.

---

### google/gemini-4-neon

**Name:** Gemini 4 Neon

**Description:** Fast, mid-priced Gemini 4 model for coding and agentic work. 1M context.

**When to use:** explicit selection only. No production component defaults to it. Added 2026-12-14; no Threa eval has run against it.

---

### google/gemini-4-hydrogen

**Name:** Gemini 4 Hydrogen

**Description:** High-efficiency workhorse of the Gemini 4 family, for high-throughput agentic work. 1M context.

**When to use:** explicit selection only. No production component defaults to it. Added 2026-12-14; no Threa eval has run against it.

---

### google/gemini-4-argon

**Name:** Gemini 4 Argon

**Description:** Google's flagship Gemini 4 reasoning model, for complex software engineering, deep mathematical and scientific problems, and autonomous multi-step agents. 1M context.

**When to use:** explicit selection only. No production component defaults to it. Added 2026-12-14; no Threa eval has run against it.

---

### google/gemini-4-carbon

**Name:** Gemini 4 Carbon

**Description:** Frontier Gemini 4 model for coding, agentic work and complex reasoning. 1M context.

**When to use:** explicit selection only. No production component defaults to it. Added 2026-12-14; no Threa eval has run against it.

---

### subq/subq-savant-1.5

**Name:** SubQ Savant 1.5

**Description:** SubQ's checkpoint after 1.4, released 2026-12-21, with stronger coding, tool calling and long-horizon task completion. Same API, 4M context and list price as 1.4. Single-region, offered under the same conditions as 1.4. SubQ's docs label it early access.

**Pricing:** as 1.4. The table holds list rates. SubQ bills half of them until 2026-12-27, so recorded cost overstates spend until then.

**When to use:** explicit selection only. No production component defaults to it. No Threa eval has run against it; the 1.4 results below are the closest evidence.

**Use instead of:** `subq/subq-savant-1.4`.

**Notes:** as 1.4. SubQ also accepts image input on 1.5; Threa registers it text-only, as it does 1.4, until that path is tried.

---

### subq/subq-savant-1.4

**Name:** SubQ Savant 1.4

**Description:** SubQ's long-context model, called direct through SubQ's OpenAI-compatible API at `https://api.subq.ai/v1`. 4M context. Single-region: offered only to workspaces that have not pinned AI residency, and only when `SUBQ_API_KEY` is set. Public since 2026-12-02; SubQ's docs still label it a preview.

**Pricing:** flat at any prompt length; reasoning tokens bill as output. SubQ returns token counts without a dollar amount, so `createAI` prices usage from `SUBQ_PRICES` (`packages/agent-runtime/src/ai/ai.ts`).

**When to use:** superseded by `subq/subq-savant-1.5`; it stays selectable and keeps working. No production component defaults to it. Offered in the subagent catalog, off by default, so a workspace can allow it for delegation and escalation. Evaluated 2026-11-21 to 2026-11-22 on GroupMemBench Technology (213 questions, Sonnet 5.5 as judge). Re-asking with identical settings flipped about 20% of individual verdicts, so a gap under about 13 of 213 is not established.

- Planner, researcher and companion on one model: Savant 118 and 115 across two passes, Sonnet 5.5 106, Haiku 5.5 95. Answer cost for the 213 questions was $1.19, $28.23 and $1.42.
- Only Ariadne's model swapped, the shape production runs: Savant 107, Haiku 5.5 100 (p ≈ 0.44). Savant lost 11 sessions to a quoting bug fixed since (#2999) and 1 to a timeout; on the 201 questions it answered, Haiku 5.5 scored 93.
- More context did not raise accuracy. On a 36-question sample, the whole corpus in one 3.69M-token prompt scored 16, against 16, 19 and 18 for three passes on Threa's retrieval. Expanding search hits to whole conversations under a 50K-token budget scored 108 of 213.

**Notes:** temperature is fixed by the provider, so `createAI` omits it. Reasoning is always on.

---

## Decision Models

A decision model answers a fixed set of typed questions about one `state` object and cannot emit prose. It speaks a different protocol from chat completions (`POST /api/alpha/decisions` on OpenRouter, `POST /v1/systemone` on TypeSafe directly; `/api/v1/chat/completions` rejects these models with a 400), so it does not go through the AI SDK provider. `ai.generateDecisions()` (`packages/agent-runtime/src/ai/decisions.ts`) is the only way to reach one, and it carries the same spend gate, access-log disclose row and usage recording as every other AI call.

Three question types: **choice** (pick one of a named set, returns the pick plus the distribution behind it), **score** (where on an ordered ladder, and it lands between rungs when belief splits), **noul** (yes/no, returned as the belief itself in [0, 1] with no separate confidence number). Questions are answered in parallel and in isolation against the shared `state`, so a second and third question cost little beyond the input they already share.

These models are deliberately absent from `models.yaml`. That registry is what the persona picker offers, and a model that cannot hold a conversation has nothing to offer a persona.

### openrouter:typesafe/jev-1.13

**Name:** Jev 1.13

**Description:** TypeSafe's "System One" classifier, trained with RLCD rather than as a language model. It classifies, scores and judges; it cannot write a sentence, so any surface that also needs a topic or a summary needs a second call to an inference model.

**Typical cost:** $0.042 per 1M input. Output tokens bill at $0.00.

**Residency:** US only. It cannot be run regionally at all, which is the one thing every model in the inference registry above can do.

**Confidence is calibrated, and that is the point.** The number tracks whether the answer is right instead of reporting how sure the model sounds. On the boundary run below, mean confidence was 0.87 and the one wrong decision scored 0.06; `gpt-5.6-luna` self-reports 0.97 on the same suite whether it is right or wrong. A low score reliably meant the question was badly worded, which is how two bugs in our own criteria strings were found.

**Measured against `gpt-5.6-luna` through the production extractors (`bun run eval boundary-extraction`, `bun run eval memo-classifier`), 18 Sep 2026:**

|                   | boundary Jev | boundary luna | memo Jev | memo luna |
| ----------------- | ------------ | ------------- | -------- | --------- |
| cases passed      | 37/41        | 41/41         | 11/11    | 11/11     |
| decisions correct | 40/41        | 41/41         | 11/11    | 11/11     |
| wall clock        | 45.2s        | 1.8m          | 5.0s     | 30.3s     |
| suite cost        | $0.0080      | $0.012        | $0.00073 | $0.0052   |

The boundary figure for Jev includes 19 `gpt-5.6-luna` calls to name new conversations, which is why its cost lead there is 1.5x rather than the memo suite's 7x. Of its four failing cases, three decide correctly and miss a `minConfidence` floor authored against luna's flat self-report; one is a real miss. Read the rest as parity, not a quality win: both suites were tuned against luna, so they are saturated and can only show Jev not-worse. All six Swedish boundary cases and the whole memo suite pass, so it is not English-only.

---

## Embedding Models

### openai/text-embedding-3-small

**Name:** Text Embedding 3 Small

**Description:** Standard embedding model from OpenAI for semantic search and similarity tasks.

**When to use:**

- Message and memo embeddings for semantic search
- Similarity comparisons
- Vector database indexing
- All embedding needs unless specific requirements dictate otherwise

**Use instead of:** `text-embedding-ada-002`, older embedding models

---

## Speech-to-Text Models

Realtime WebSocket speech-to-text providers used by voice dictation. The
`TranscriptionStrategy` interface (in `apps/backend/src/features/voice-transcription/transcription/strategy.ts`)
abstracts the per-provider wire protocol. A provider is only registered if its
API key env var is set; with no key, sessions for that provider fail loudly at
relay open time (INV-11).

Users pick which provider to use via the `voiceTranscriptionModel` preference;
omitted → server-configured default (`voiceConfig.defaultModel`).

### elevenlabs/scribe-v3-live

**Name:** ElevenLabs Scribe v3 Live

**Description:** Multilingual realtime STT over the same protocol as Scribe v2. Auto-commits on VAD silence.

**Typical cost:** ~$0.27/hour of audio ($0.22 plus $0.05 for keyterms, which every session sends)

**Env var:** `ELEVENLABS_API_KEY`

**When to use:**

- Default voice dictation provider
- Multilingual workspaces (auto-detects language by default)

### elevenlabs/scribe-v2-realtime

**Name:** ElevenLabs Scribe v2 Realtime

**Description:** Multilingual realtime STT. Audio is sent as base64-wrapped JSON chunks; auto-commits on VAD silence.

**Typical cost:** ~$0.27/hour of audio ($0.22 plus $0.05 for keyterms, which every session sends)

**Env var:** `ELEVENLABS_API_KEY`

**When to use:**

- Only for users who prefer it over Scribe v3

### deepgram/nova-3

**Name:** Deepgram Nova-3

**Description:** Realtime STT. Audio is sent as raw binary PCM16; auto-finalizes utterances on 300ms silence (`endpointing=300`).

**Typical cost:** ~$0.46/hour of audio

**Env var:** `DEEPGRAM_API_KEY`

**When to use:**

- Alternative when ElevenLabs is unavailable or a workspace prefers Deepgram for accuracy/latency on specific languages
- Opt in per user via `voiceTranscriptionModel: "deepgram/nova-3"` preference

### assemblyai/stt-3.7-realtime

**Name:** AssemblyAI STT 3.7 Realtime

**Description:** Multilingual realtime STT with native code-switching. Audio is sent as raw binary PCM16; turns end on silence. The session is billed by connection time until `Terminate` is sent.

**Typical cost:** ~$0.30/hour

**Env var:** `ASSEMBLYAI_API_KEY`

**When to use:**

- Opt in per user via `voiceTranscriptionModel: "assemblyai/stt-3.7-realtime"` preference

### soniox/stt-rt-v6

**Name:** Soniox STT Realtime v6

**Description:** Multilingual realtime STT. Audio is sent as raw binary PCM16; semantic endpoint detection ends utterances within 1 s of silence.

**Typical cost:** ~$0.12/hour of audio

**Env var:** `SONIOX_API_KEY`

**When to use:**

- Cheapest option
- Opt in per user via `voiceTranscriptionModel: "soniox/stt-rt-v6"` preference

---

## Deprecated Models (Do Not Use)

Anything not listed under [Inference Models](#inference-models) is deprecated. It was removed from `models.yaml` on 2026-07-27, so it is no longer offered in the persona picker.

**Before removing an entry from `models.yaml`**, check `personas.model`, `personas.escalation_model` and `agent_config_overrides.patch->>'model'` in production. `supportsVision` is false for an unknown id, so a persona still pinned to a removed model silently stops receiving image attachments. An entry's `inputModalities` lists only what a code path feeds the model, not everything the provider accepts: adding `audio` makes `supportsAudioInput` true and offers the model to voice transcription.

**`google/gemini-2.5-flash`** was removed on 2026-12-14 after OpenRouter dropped every endpoint for it. It drove `image-caption` until 2026-09-07, when `gpt-5.6-luna` replaced it after scoring 5/5 against its 3/5 on `evals/suites/image-caption` at less than half the cost.

**On open-weight models.** `gpt-oss-120b` originally ran memo classification, memorization and the researcher agent, and was replaced in spring 2026 for unreliable tail latency on OpenRouter's patchwork provider backing. It was re-tested in July 2026 and rejected again on quality. A July 2026 sweep reached the same conclusion for the DeepSeek line: `deepseek-v4-pro` matched mini on quality (106/107 calls passing) at almost half the price but averaged **15.9s per call** against mini's ~2s; `deepseek-v4-flash` scored 0.976 and dropped the classic sandwich-split and gap-resume cases; `z-ai/glm-5.2` scored 0.919; `qwen3.5-flash` passed 24% with calls up to 8.9 minutes. Open-weight quality can be there; OpenRouter's provider latency is not. That, plus the regional-execution constraint, is why the registry is Anthropic/Google/OpenAI only.

**Caution when comparing models:** the eval CLI's `-m` flag did not reach ConfigResolver-backed components until the July 2026 runner fix, so any "nano" comparison older than that silently ran the production model.

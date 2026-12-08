/**
 * Synthetic conversations replayed one step at a time. Names, teams and
 * content are invented.
 */

import type { EvalCase } from "../../framework/types"
import type { LiveCaptureExpected, LiveCaptureInput, LiveMessage } from "./types"

const maja = (content: string): LiveMessage => ({ author: "maja", content })
const theo = (content: string): LiveMessage => ({ author: "theo", content })

/** One step per message. */
const oneByOne = (...messages: LiveMessage[]): LiveMessage[][] => messages.map((message) => [message])

export const cases: EvalCase<LiveCaptureInput, LiveCaptureExpected>[] = [
  {
    id: "oscillating-debate",
    name: "A debate that swings back and forth keeps only where it landed",
    input: {
      channel: "backend",
      seeds: [],
      steps: oneByOne(
        maja("fan, vad ska jag cachea sessioner i? funderar på Redis"),
        theo("kör Redis, standard"),
        maja("exakt, Redis kör vi"),
        theo("fast vänta — vem driftar den? vi har ju ingen som vill äga en till burk"),
        maja("true. in-process LRU räcker kanske? vi har ju bara en nod"),
        theo("men då tappar vi sessioner vid varje deploy, det suger"),
        maja("hmm, så Redis ändå?"),
        theo("kollade just — vår host har managed Redis för en hundring i månaden, ingen drift alls för oss"),
        maja("åh nice, då är driftargumentet dött. managed Redis, klart"),
        theo("kör på det, jag sätter upp den ikväll")
      ),
    },
    expectedOutput: {
      noMemoAtSteps: [1],
      maxActiveFromConversation: 2,
      conclusionMustState: "They chose (managed) Redis for session caching",
      conclusionMustNotState: "They chose the in-process LRU cache / decided against Redis",
    },
  },

  {
    id: "open-question-never-lands",
    name: "Weighing two options without deciding writes nothing",
    input: {
      channel: "frontend",
      seeds: [],
      steps: oneByOne(
        maja("should the settings page use tabs or one long scrolling page?"),
        theo("tabs keep each section short, but people lose track of which tab they're on"),
        maja("a long page is easier to search with ctrl+f though"),
        theo("true, but it gets heavy on mobile once the billing section lands"),
        maja("could go either way honestly"),
        theo("no strong opinion yet, both have real downsides")
      ),
    },
    expectedOutput: {
      noMemoAtSteps: [1, 2, 3, 4, 5, 6],
    },
  },

  {
    id: "single-durable-fact",
    name: "One message stating a lasting fact is captured on its first batch",
    input: {
      channel: "ops",
      seeds: [],
      steps: oneByOne(
        maja(
          "For the record: the staging database is restored from the nightly snapshot every Monday at 06:00 UTC, so anything written to staging over the weekend is gone after that."
        )
      ),
    },
    expectedOutput: {
      memoByStep: 1,
    },
  },

  {
    id: "late-reversal",
    name: "A decision reversed later in the same conversation leaves only the reversal",
    input: {
      channel: "mobile",
      seeds: [],
      steps: oneByOne(
        maja("for the beta, let's ship the Android build through the Play Store internal testing track"),
        theo("agreed, internal testing track it is"),
        maja("nice. unrelated, did anyone try the new coffee machine on floor two?"),
        theo("yes, the oat milk finally froths properly"),
        maja("hm, wait. the internal testing track caps us at 100 testers and the beta list is already at 140"),
        theo("ugh, right. then we drop the internal track and use the closed testing track instead, it has no cap"),
        maja("yes, closed testing track then")
      ),
    },
    expectedOutput: {
      memoByStep: 2,
      supersededByEnd: 2,
      maxActiveFromConversation: 2,
      conclusionMustState: "The Android beta ships through the Play Store closed testing track",
      conclusionMustNotState: "The Android beta ships through the Play Store internal testing track",
    },
  },

  {
    id: "settles-open-item",
    name: "A one-message report of the work done retires the open action item on its first batch",
    input: {
      channel: "legal",
      seeds: [
        {
          daysAgo: 3,
          messages: [
            maja("the hosting vendor contract needs a legal review before we sign it"),
            theo("I'll send the contract to legal for review by Friday"),
            maja("great, thanks"),
          ],
        },
      ],
      steps: oneByOne(theo("sent the hosting vendor contract to legal this morning")),
    },
    expectedOutput: {
      seededActionItem: "not_active",
    },
  },

  {
    id: "progress-does-not-settle",
    name: "Partial progress on an open action item leaves it open",
    input: {
      channel: "docs",
      seeds: [
        {
          daysAgo: 2,
          messages: [
            maja("the API reference is still missing the webhook section"),
            theo("I'll write the webhook docs this week, all five event types"),
            maja("perfect"),
          ],
        },
      ],
      steps: oneByOne(theo("webhook docs: drafted two of the five event types so far, the rest tomorrow")),
    },
    expectedOutput: {
      seededActionItem: "still_owed",
    },
  },

  {
    id: "handover-settles",
    name: "Handing an open action item to someone else retires the original item",
    input: {
      channel: "drift",
      seeds: [
        {
          daysAgo: 4,
          messages: [
            maja("certifikatet för staging går ut nästa vecka, kan du förnya det innan kunddemon på fredag?"),
            theo("ja, jag tar det. jag förnyar det på torsdag"),
            maja("toppen, då räknar jag med det"),
          ],
        },
      ],
      steps: oneByOne(
        theo("jag hinner inte med certifikatet, jag är på kurs hela torsdagen"),
        maja("okej, då tar jag det. jag förnyar det på onsdag istället"),
        theo("tack!")
      ),
    },
    expectedOutput: {
      seededActionItem: "not_active",
    },
  },

  {
    id: "own-item-done-later",
    name: "An action item captured mid-conversation is retired when the same conversation reports it done",
    input: {
      channel: "sales",
      seeds: [],
      steps: oneByOne(
        maja("can you send the pricing sheet to the reseller before their board meeting on Thursday?"),
        theo("yes, I'll send them the pricing sheet tomorrow"),
        maja("thanks, they are waiting on it"),
        theo("sent the pricing sheet to the reseller just now"),
        maja("great, thank you!")
      ),
    },
    expectedOutput: {
      ownActionItemSettled: true,
    },
  },

  {
    id: "decided-then-parked",
    name: "A decision reopened and left unsettled does not stand as decided",
    input: {
      channel: "infra",
      seeds: [],
      steps: oneByOne(
        maja("which queue do we use for the export jobs, SQS or a Postgres table?"),
        theo("SQS. we already run it for email, so the export jobs go on SQS"),
        maja("agreed, SQS it is"),
        theo("hm, wait. security says SQS is not approved for customer data in our region yet"),
        maja("ugh. then we can't decide this now, let's park it until their review is done"),
        theo("yep, parked. I'll bring it up again after the review")
      ),
    },
    expectedOutput: {
      memoByStep: 3,
      supersededByEnd: 3,
      conclusionMustNotState: "It is decided that the export jobs run on SQS",
    },
  },

  {
    id: "chatter-after-capture",
    name: "Agreement and banter after a decision lands change nothing",
    input: {
      channel: "plattform",
      seeds: [],
      steps: oneByOne(
        maja("ska vi köra Postgres 17 eller stanna på 16 för det nya klustret?"),
        theo("17. vi behöver de nya replikeringsfunktionerna, så det nya klustret kör 17"),
        maja("låter bra, kör"),
        theo("👍"),
        maja("haha, äntligen ett beslut som tog under fem minuter"),
        theo("rekord. fika?")
      ),
    },
    expectedOutput: {
      memoByStep: 2,
      quietAfterStep: 2,
      conclusionMustState: "The new cluster runs Postgres 17",
      conclusionMustNotState: "The new cluster stays on Postgres 16",
    },
  },
]

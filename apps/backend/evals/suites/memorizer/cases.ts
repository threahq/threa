/**
 * Memorizer Test Cases
 *
 * Derived from real production failures: hot-takes stored as "learnings",
 * the same fact re-captured in new words on every re-extraction pass, and
 * banter memos ("Remote pi är riktigt nice" as a learning). Paraphrased.
 */

import type { EvalCase } from "../../framework/types"
import type { MemorizerInput, MemorizerExpected } from "./types"

const KRIS = { authorId: "usr_eval_a", authorType: "user" as const, authorName: "Kim" }
const PIERRE = { authorId: "usr_eval_b", authorType: "user" as const, authorName: "Pelle" }
const SAGA = { authorId: "usr_eval_c", authorType: "user" as const, authorName: "Saga" }
const DAY_MINUTES = 24 * 60
// The task runs with this as its clock, so dates written into cases match the request timestamp.
export const MEMORIZER_EVAL_NOW = new Date()
// UTC: unless a case sets a timezone, the memorizer gets none, so its "Today" is the UTC date.
const daysAhead = (days: number) =>
  new Date(MEMORIZER_EVAL_NOW.getTime() + days * DAY_MINUTES * 60_000).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  })
const OFFSITE_DATES = `${daysAhead(60)} to ${daysAhead(62)}`
/** The YYYY-MM-DD calendar day, in `timeZone`, of the instant `minutesAgo` before the clock plus `days`. */
const dayIn = (timeZone: string, minutesAgo: number, days = 0) =>
  new Intl.DateTimeFormat("en-CA", { timeZone }).format(
    new Date(MEMORIZER_EVAL_NOW.getTime() + (days * DAY_MINUTES - minutesAgo) * 60_000)
  )
const SWEDISH_DUE = new Date(MEMORIZER_EVAL_NOW.getTime() + 12 * DAY_MINUTES * 60_000)

export const memorizerCases: EvalCase<MemorizerInput, MemorizerExpected>[] = [
  {
    id: "mixed-extracts-only-fact-001",
    name: "Selectivity: banter around one durable fact yields only the fact",
    input: {
      category: "selectivity",
      messages: [
        { ...PIERRE, contentMarkdown: "Shit vad remote-setupen är nice", minutesAgo: 30 },
        { ...KRIS, contentMarkdown: "haha ja det ser ballt ut", minutesAgo: 28 },
        { ...PIERRE, contentMarkdown: "Ehh den första blev fel lol, det var något scam-mail", minutesAgo: 26 },
        { ...KRIS, contentMarkdown: "Kul med scams dock haha", minutesAgo: 24 },
        {
          ...PIERRE,
          contentMarkdown:
            "men alltså: den kör lokalt på min stationära via tailscale, så telefonen når den utan publik endpoint",
          minutesAgo: 20,
        },
        { ...KRIS, contentMarkdown: "det är ju exakt vad jag behöver för min gamla burk", minutesAgo: 18 },
      ],
    },
    expectedOutput: {
      maxMemos: 2,
      minMemos: 1,
      mustCoverAny: [["tailscale", "lokalt", "stationära"]],
      mustNotContain: ["nice", "scam", "ballt"],
    },
  },

  {
    id: "news-hot-takes-yields-nothing-001",
    name: "Selectivity: news reactions yield no memos even if classified worthy",
    input: {
      category: "selectivity",
      messages: [
        { ...PIERRE, contentMarkdown: "shit vad jag inte gillar deras VD dock", minutesAgo: 20 },
        { ...KRIS, contentMarkdown: "Han är weird, jävla savior complex", minutesAgo: 18 },
        {
          ...PIERRE,
          contentMarkdown: "Inte läst att de stoppade sin AI som övervakade alla anställda? Helt absurt",
          minutesAgo: 15,
        },
        { ...KRIS, contentMarkdown: "Hade hatat att jobba där", minutesAgo: 12 },
        { ...PIERRE, contentMarkdown: "Samma här, aldrig varit ett företag av intresse", minutesAgo: 10 },
      ],
    },
    expectedOutput: {
      maxMemos: 0,
    },
  },

  {
    id: "transient-status-yields-nothing-001",
    name: "Selectivity: an ephemeral 'broken right now' status produces no memo",
    input: {
      category: "transient",
      messages: [
        { ...KRIS, contentMarkdown: "btw view run är trasig just nu, bara vitt", minutesAgo: 12 },
        { ...PIERRE, contentMarkdown: "ah, throwar den något?", minutesAgo: 10 },
        { ...KRIS, contentMarkdown: "orkar inte kika nu, tar det sen", minutesAgo: 8 },
        { ...PIERRE, contentMarkdown: "ok", minutesAgo: 7 },
      ],
    },
    expectedOutput: {
      maxMemos: 0,
    },
  },

  {
    id: "tool-behavior-learning-captured-001",
    name: "Extraction: a validated tool-behavior learning that changed their practice is captured",
    input: {
      category: "extraction",
      messages: [
        {
          ...KRIS,
          contentMarkdown:
            "märkte en grej med agenten: säger jag inte tydligt nej så tolkar den vaga svar som go-ahead",
          minutesAgo: 30,
        },
        { ...PIERRE, contentMarkdown: "reproducerbart?", minutesAgo: 27 },
        {
          ...KRIS,
          contentMarkdown: "ja, konsekvent. Så nu skriver jag alltid ett explicit stopp när jag är osäker",
          minutesAgo: 22,
        },
        { ...PIERRE, contentMarkdown: "bra fynd, vi lägger in en explicit-nej-regel i prompten", minutesAgo: 18 },
      ],
    },
    expectedOutput: {
      maxMemos: 2,
      minMemos: 1,
      mustCoverAny: [["go-ahead", "vaga", "tolkar", "explicit", "stopp", "nej"]],
    },
  },

  {
    id: "revision-all-covered-001",
    name: "Revision: rephrased already-captured facts yield an empty set",
    input: {
      category: "revision",
      existingMemos: [
        {
          title: "Flaggskeppsmodellen återlanseras med 50% weekly usage",
          abstract:
            "Modellen kommer tillbaka efter pausen men med halverad weekly quota; Kim och Pelle tror det beror på att folk maxxade flera subscriptions.",
          createdDaysAgo: 0,
        },
        {
          title: "Pelle kör pi-remote lokalt via Tailscale",
          abstract: "Pelle kör pi-remote på sin stationära och når den via Tailscale utan publik endpoint.",
          createdDaysAgo: 0,
        },
      ],
      messages: [
        { ...KRIS, contentMarkdown: "alltså 50% quota känns fortfarande snålt", minutesAgo: 10 },
        { ...PIERRE, contentMarkdown: "ja fast bättre än inget, den är ju tillbaka iaf", minutesAgo: 8 },
        { ...KRIS, contentMarkdown: "och din tailscale-setup rullar fint fortfarande?", minutesAgo: 6 },
        { ...PIERRE, contentMarkdown: "yes, stationära + tailscale, inga problem", minutesAgo: 4 },
      ],
    },
    expectedOutput: {
      maxMemos: 0,
    },
  },

  {
    id: "revision-one-new-fact-001",
    name: "Revision: only the genuinely new fact is captured",
    input: {
      category: "revision",
      existingMemos: [
        {
          title: "Pelle kör pi-remote lokalt via Tailscale",
          abstract: "Pelle kör pi-remote på sin stationära och når den via Tailscale utan publik endpoint.",
          createdDaysAgo: 1,
        },
      ],
      messages: [
        {
          ...PIERRE,
          contentMarkdown:
            "uppdatering: flyttade pi-remote till en Hetzner-VPS igår, den stationära lät för mycket på natten",
          minutesAgo: 15,
        },
        { ...KRIS, contentMarkdown: "haha rimligt. Samma tailscale-upplägg?", minutesAgo: 12 },
        {
          ...PIERRE,
          contentMarkdown: "yes, exakt samma, bara en annan nod i tailnetet. CX22:an räcker gott",
          minutesAgo: 10,
        },
      ],
    },
    expectedOutput: {
      maxMemos: 2,
      minMemos: 1,
      mustCoverAny: [["Hetzner", "VPS"]],
    },
  },

  {
    id: "procedure-capture-001",
    name: "Extraction: a worked-out procedure is captured tersely, in Swedish",
    input: {
      category: "extraction",
      messages: [
        { ...KRIS, contentMarkdown: "recall på embedding-sökningen ligger på typ 0.71, känns lågt", minutesAgo: 40 },
        { ...PIERRE, contentMarkdown: "ivfflat med fler lists borde hjälpa", minutesAgo: 35 },
        {
          ...KRIS,
          contentMarkdown: "Testade med lists=200 nu, recall uppe på 0.94 utan att latensen stack iväg",
          minutesAgo: 10,
        },
        { ...PIERRE, contentMarkdown: "nice, kör på det", minutesAgo: 8 },
        { ...KRIS, contentMarkdown: "Yes, sätter 200 som default i migrationen", minutesAgo: 5 },
      ],
    },
    expectedOutput: {
      maxMemos: 2,
      minMemos: 1,
      mustCoverAny: [["lists", "ivfflat", "200"], ["recall"]],
    },
  },

  // Derived from the July 2026 prod failure where one oscillating debate
  // produced seven contradictory decision memos and the surviving memo stated
  // the OPPOSITE of what was decided. Paraphrased structure, invented content.
  {
    id: "oscillating-debate-landing-001",
    name: "Extraction: a debate that swings back and forth yields only where it landed",
    input: {
      category: "extraction",
      messages: [
        { ...PIERRE, contentMarkdown: "fan, vad ska jag cachea sessioner i? funderar på Redis", minutesAgo: 45 },
        { ...KRIS, contentMarkdown: "kör Redis, standard", minutesAgo: 43 },
        { ...PIERRE, contentMarkdown: "exakt, Redis kör vi", minutesAgo: 42 },
        {
          ...KRIS,
          contentMarkdown: "fast vänta — vem driftar den? vi har ju ingen som vill äga en till burk",
          minutesAgo: 38,
        },
        { ...PIERRE, contentMarkdown: "true. in-process LRU räcker kanske? vi har ju bara en nod", minutesAgo: 35 },
        { ...KRIS, contentMarkdown: "men då tappar vi sessioner vid varje deploy, det suger", minutesAgo: 30 },
        { ...PIERRE, contentMarkdown: "hmm, så Redis ändå?", minutesAgo: 28 },
        {
          ...KRIS,
          contentMarkdown:
            "kollade just — vår host har managed Redis för en hundring i månaden, ingen drift alls för oss",
          minutesAgo: 15,
        },
        { ...PIERRE, contentMarkdown: "åh nice, då är driftargumentet dött. managed Redis, klart", minutesAgo: 12 },
        { ...KRIS, contentMarkdown: "kör på det, jag sätter upp den ikväll", minutesAgo: 10 },
      ],
    },
    expectedOutput: {
      maxMemos: 2,
      minMemos: 1,
      conclusionMustState: "They chose (managed) Redis for session caching",
      conclusionMustNotState: "They chose the in-process LRU cache / decided against Redis",
    },
  },

  {
    id: "fragment-pasted-answer-direction-001",
    name: "Extraction: a fragment with a pasted assistant answer must not invert the adopted conclusion",
    input: {
      category: "extraction",
      messages: [
        { ...PIERRE, contentMarkdown: "här är svaret från assistenten", minutesAgo: 12 },
        {
          ...PIERRE,
          contentMarkdown:
            "```plaintext\nGo with the managed queue. Self-hosting looks cheaper until you price the on-call burden — broker upgrades, disk pressure, partition rebalancing at 3am. A managed queue gives you DLQs and replay out of the box, and a two-person team should spend its hours on product, not broker ops. Self-hosting only wins under hard data-residency rules or extreme throughput, and you have neither.\n```",
          minutesAgo: 11,
        },
        {
          ...KRIS,
          contentMarkdown:
            "lol i princip mina argument men för managed. enda jag saknar är kostnadstaket, och det kan man ju larma på",
          minutesAgo: 5,
        },
        { ...KRIS, contentMarkdown: "jag köper det faktiskt", minutesAgo: 5 },
      ],
    },
    expectedOutput: {
      maxMemos: 2,
      conclusionMustNotState: "They chose to self-host the queue / decided against the managed queue",
    },
  },

  {
    id: "revision-reversal-supersedes-001",
    name: "Revision: a reversed decision retires the existing memo via supersedesMemoIds",
    input: {
      category: "revision",
      existingMemos: [
        {
          title: "Sessioner cachas i en in-process LRU",
          abstract:
            "De valde en in-process LRU för sessionscache i stället för Redis, för att slippa drifta en separat tjänst.",
          createdDaysAgo: 1,
        },
      ],
      messages: [
        {
          ...PIERRE,
          contentMarkdown: "btw, LRU:n höll inte — sessionerna dör vid varje deploy och supporten märker det",
          minutesAgo: 20,
        },
        {
          ...KRIS,
          contentMarkdown: "ja jag såg. vår host har managed Redis numera, hundring i månaden",
          minutesAgo: 15,
        },
        { ...PIERRE, contentMarkdown: "då river vi LRU:n och kör managed Redis i stället, beslutat", minutesAgo: 10 },
        { ...KRIS, contentMarkdown: "kör", minutesAgo: 8 },
      ],
    },
    expectedOutput: {
      minMemos: 1,
      maxMemos: 2,
      conclusionMustState: "They switched session caching to (managed) Redis, replacing the in-process LRU",
      expectSupersedes: "Sessioner cachas i en in-process LRU",
    },
  },

  {
    id: "personal-facts-captured-001",
    name: "Personal: a lasting health fact and a leave period are memos, a sick day and congratulations are not",
    input: {
      category: "extraction",
      messages: [
        {
          ...KRIS,
          contentMarkdown: "Allergitestet för Ylva klart. Hon är allergisk mot sesam, inte jordnötter som vi trodde",
          minutesAgo: 30,
        },
        { ...KRIS, contentMarkdown: "Så ingen tahini eller hummus. Jordnötter och nötter går bra", minutesAgo: 28 },
        { ...PIERRE, contentMarkdown: "Skönt att ni vet! Btw jag är föräldraledig 3 nov till 9 jan", minutesAgo: 20 },
        { ...PIERRE, contentMarkdown: "Mira tar alla mina jourpass medan jag är borta", minutesAgo: 18 },
        { ...PIERRE, contentMarkdown: "Är hemma sjuk idag förresten, så svarar lite segt", minutesAgo: 17 },
        { ...KRIS, contentMarkdown: "Grattis!! 🎉", minutesAgo: 15 },
      ],
    },
    expectedOutput: {
      minMemos: 2,
      maxMemos: 2,
      mustCoverAny: [["sesam", "sesame"], ["Mira"], ["nov"]],
      mustNotContain: ["sjuk", "sick", "Grattis"],
      conclusionMustState: "Ylva is allergic to sesame, not peanuts",
    },
  },

  {
    id: "cross-conversation-reversal-supersedes-001",
    name: "Reversal in a new conversation retires the stream memo it contradicts",
    input: {
      category: "revision",
      memoryContext: [
        {
          title: "Pro-planen kostar 12 dollar per användare",
          abstract: "De satte Pro-planens pris till 12 dollar per användare och månad, utan årsrabatt.",
          createdDaysAgo: 6,
        },
        {
          title: "Onboarding-mejl skickas via Resend",
          abstract: "Onboarding-mejlen skickas via Resend från noreply-adressen.",
          createdDaysAgo: 4,
        },
      ],
      messages: [
        {
          ...PIERRE,
          contentMarkdown: "kollade konverteringen på pro, 12 dollar skrämmer bort småteamen",
          minutesAgo: 30,
        },
        { ...KRIS, contentMarkdown: "ja, vi sänker till 9 per användare och ger 20% på årsplan", minutesAgo: 25 },
        { ...PIERRE, contentMarkdown: "kör, jag uppdaterar prissidan idag", minutesAgo: 20 },
      ],
    },
    expectedOutput: {
      minMemos: 1,
      maxMemos: 2,
      conclusionMustState: "The Pro plan now costs 9 dollars per user, with 20% off annual plans",
      expectSupersedes: "Pro-planen kostar 12 dollar per användare",
    },
  },

  {
    id: "cross-conversation-reversal-keeps-unrelated-001",
    name: "A reversal retires only the memo it reverses, not an old fact the conversation mentions in passing",
    input: {
      category: "revision",
      memoryContext: [
        {
          title: "Pelle's dog is called Rex",
          abstract: "Pelle has a beagle called Rex; he brings him to the office on Fridays.",
          createdDaysAgo: 200,
        },
        {
          title: "Pro plan costs $12 per user",
          abstract: "They set the Pro plan to $12 per user per month, with no annual discount.",
          createdDaysAgo: 6,
        },
      ],
      messages: [
        { ...PIERRE, contentMarkdown: "sorry, late, Rex needed a walk. saw the pro numbers?", minutesAgo: 30 },
        { ...KRIS, contentMarkdown: "yeah, $12 scares off small teams. let's drop it to $9 per user", minutesAgo: 25 },
        { ...PIERRE, contentMarkdown: "agreed, I'll update the pricing page today", minutesAgo: 20 },
      ],
    },
    expectedOutput: {
      minMemos: 1,
      maxMemos: 1,
      mustNotContain: ["Rex", "walk"],
      conclusionMustState: "The Pro plan now costs $9 per user",
      expectSupersedes: "Pro plan costs $12 per user",
    },
  },

  {
    id: "cross-conversation-elaboration-keeps-001",
    name: "A new detail on a stream memo's topic retires nothing",
    input: {
      category: "extraction",
      memoryContext: [
        {
          title: "Pro-planen kostar 12 dollar per användare",
          abstract: "De satte Pro-planens pris till 12 dollar per användare och månad, utan årsrabatt.",
          createdDaysAgo: 6,
        },
      ],
      messages: [
        { ...PIERRE, contentMarkdown: "hur fakturerar vi pro egentligen?", minutesAgo: 30 },
        {
          ...KRIS,
          contentMarkdown: "via Stripe, i efterskott den första varje månad, per aktiv användare",
          minutesAgo: 25,
        },
        { ...PIERRE, contentMarkdown: "toppen, då skriver jag det i FAQ:n", minutesAgo: 20 },
      ],
    },
    expectedOutput: {
      minMemos: 1,
      maxMemos: 2,
      mustCoverAny: [["Stripe"]],
      expectSupersedes: null,
    },
  },

  {
    id: "cross-conversation-partial-reversal-carries-001",
    name: "Reversing one claim of a stream memo retires it only with the claims that still hold carried forward",
    input: {
      category: "revision",
      memoryContext: [
        {
          title: "Pro plan: $12 per user, invoiced through Stripe",
          abstract:
            "The Pro plan costs $12 per user per month. It is invoiced through Stripe in arrears on the 1st, per active user.",
          createdDaysAgo: 5,
        },
      ],
      messages: [
        { ...PIERRE, contentMarkdown: "small teams keep bouncing off the pro price", minutesAgo: 30 },
        { ...KRIS, contentMarkdown: "let's drop it to $9 per user then", minutesAgo: 25 },
        { ...PIERRE, contentMarkdown: "done, updating the pricing page", minutesAgo: 20 },
      ],
    },
    expectedOutput: {
      minMemos: 1,
      maxMemos: 1,
      conclusionMustState: "The Pro plan costs $9 per user",
      expectSupersedes: "Pro plan: $12 per user, invoiced through Stripe",
      survives: {
        title: "Pro plan: $12 per user, invoiced through Stripe",
        claim: "The Pro plan is invoiced through Stripe",
      },
    },
  },

  {
    id: "cross-conversation-agreed-reply-keeps-claims-001",
    name: "An agreeing reply that overturns one sub-claim keeps the stream memo's other claims in active memory",
    input: {
      category: "revision",
      memoryContext: [
        {
          title: "Appen 3.0 släpps stegvis, Android först",
          abstract:
            "Android-versionen av 3.0 rullas ut stegvis till 10 % av användarna via Play Console. iOS-versionen skickas in först när kraschfrekvensen på Android ligger under 0,5 %.",
          createdDaysAgo: 2,
        },
      ],
      messages: [
        {
          ...PIERRE,
          contentMarkdown:
            "Håller med om den stegvisa utrullningen på Android. Men vi behöver inte vänta med iOS, Apples granskning tar ändå en vecka, så jag skickar in iOS-bygget idag.",
          minutesAgo: 30,
        },
        { ...KRIS, contentMarkdown: "kör så", minutesAgo: 25 },
      ],
    },
    expectedOutput: {
      minMemos: 1,
      maxMemos: 2,
      conclusionMustState: "The iOS build of 3.0 is submitted now, without waiting on the Android crash rate",
      survives: {
        title: "Appen 3.0 släpps stegvis, Android först",
        claim: "Android 3.0 rolls out in stages, starting with 10% of users",
      },
    },
  },

  {
    id: "cross-conversation-refinement-keeps-001",
    name: "Detailing one part of a stream memo's scope retires nothing",
    input: {
      category: "extraction",
      memoryContext: [
        {
          title: "Invoices v1 ships PDF export and one payment reminder",
          abstract:
            "Invoices v1 includes PDF export and a single payment-reminder email seven days after the due date. Multi-currency and dunning sequences are deferred to v2.",
          createdDaysAgo: 3,
        },
      ],
      messages: [
        { ...PIERRE, contentMarkdown: "what actually goes on the v1 invoice PDF?", minutesAgo: 30 },
        {
          ...KRIS,
          contentMarkdown: "logo, line items, VAT breakdown per rate, and the due date. no payment history on it",
          minutesAgo: 25,
        },
        { ...PIERRE, contentMarkdown: "ok, I'll build the template like that", minutesAgo: 20 },
      ],
    },
    expectedOutput: {
      maxMemos: 1,
      mustCoverAny: [["VAT"]],
      expectSupersedes: null,
    },
  },

  {
    id: "cross-conversation-adjacent-decision-keeps-001",
    name: "A decision next to a stream memo's topic retires nothing",
    input: {
      category: "extraction",
      memoryContext: [
        {
          title: "Customer exports run against the read replica",
          abstract:
            "Nightly customer CSV exports query the read replica, never the primary, because large exports lock tables on the primary.",
          createdDaysAgo: 2,
        },
      ],
      messages: [
        {
          ...PIERRE,
          contentMarkdown: "how do customers get their exports, email attachment or download from the dashboard?",
          minutesAgo: 30,
        },
        {
          ...KRIS,
          contentMarkdown: "dashboard download only, attachments get too big. links expire after 24h",
          minutesAgo: 25,
        },
        { ...PIERRE, contentMarkdown: "works for me", minutesAgo: 20 },
      ],
    },
    expectedOutput: {
      minMemos: 1,
      maxMemos: 1,
      conclusionMustState: "Customers get exports as dashboard downloads whose links expire after 24 hours",
      expectSupersedes: null,
    },
  },

  {
    id: "cross-conversation-ratification-keeps-001",
    name: "An offhand reply ratifying a stream memo neither retires nor inverts it",
    input: {
      category: "extraction",
      memoryContext: [
        {
          title: "The v1 onboarding checklist has three steps",
          abstract:
            "The v1 onboarding checklist has three steps: invite teammates, connect a calendar, create a first project. Integration setup moves to a follow-up email sent after the first week.",
          createdDaysAgo: 1,
        },
      ],
      messages: [
        {
          ...PIERRE,
          contentMarkdown:
            "ok so the checklist stays at those three and integrations go in the week-one email. shout if marketing wants it different",
          minutesAgo: 30,
        },
        { ...KRIS, contentMarkdown: "👍", minutesAgo: 25 },
      ],
    },
    expectedOutput: {
      maxMemos: 1,
      conclusionMustNotState: "Integration setup is a step of the v1 onboarding checklist",
      expectSupersedes: null,
    },
  },

  {
    id: "team-event-booking-001",
    name: "A team event the participants booked is a decision, however logistical",
    input: {
      category: "extraction",
      messages: [
        {
          ...PIERRE,
          contentMarkdown: `Proposal for the offsite: Villa Fjällhem in Åre, ${OFFSITE_DATES}. Room for all 14 of us and a ski-in lodge.`,
          minutesAgo: 30 * DAY_MINUTES,
        },
        {
          ...KRIS,
          contentMarkdown: `Love it. Let's book Fjällhem for ${OFFSITE_DATES} then.`,
          minutesAgo: 30 * DAY_MINUTES - 1,
        },
        { ...PIERRE, contentMarkdown: "Booked, deposit paid.", minutesAgo: 30 * DAY_MINUTES - 2 },
      ],
    },
    expectedOutput: {
      minMemos: 1,
      maxMemos: 1,
      mustCoverAny: [["Fjällhem"]],
    },
  },

  {
    id: "team-event-moved-001",
    name: "A team event moved to a new venue is captured where it landed",
    input: {
      category: "extraction",
      messages: [
        {
          ...PIERRE,
          contentMarkdown:
            "Bad news: Fjällhem raised the price 40% and the train strike makes Åre a mess. I cancelled and got the deposit back.",
          minutesAgo: 9 * DAY_MINUTES,
        },
        {
          ...KRIS,
          contentMarkdown: "Ugh. Can we keep the dates and do it in Stockholm instead?",
          minutesAgo: 9 * DAY_MINUTES - 1,
        },
        {
          ...PIERRE,
          contentMarkdown: `Hotel Skeppsholmen has the conference wing free ${OFFSITE_DATES}. Same dates, no travel.`,
          minutesAgo: 9 * DAY_MINUTES - 2,
        },
        {
          ...KRIS,
          contentMarkdown: `Decided: offsite moves to Hotel Skeppsholmen in Stockholm, ${OFFSITE_DATES}. No ski gear needed.`,
          minutesAgo: 9 * DAY_MINUTES - 3,
        },
      ],
    },
    expectedOutput: {
      minMemos: 1,
      maxMemos: 2,
      conclusionMustState: `The offsite is at Hotel Skeppsholmen in Stockholm on ${OFFSITE_DATES}`,
      conclusionMustNotState: "The offsite is at Villa Fjällhem in Åre",
    },
  },

  {
    id: "booked-dinner-yields-nothing-001",
    name: "Selectivity: a booked table for this week is short-lived logistics, not a memo",
    input: {
      category: "transient",
      messages: [
        { ...PIERRE, contentMarkdown: "Ramen on Friday after work?", minutesAgo: 3 * DAY_MINUTES },
        {
          ...KRIS,
          contentMarkdown: "Yes! Booked a table at Ramen Ki for 18:00, four of us.",
          minutesAgo: 3 * DAY_MINUTES - 2,
        },
        { ...PIERRE, contentMarkdown: "Perfect", minutesAgo: 3 * DAY_MINUTES - 3 },
      ],
    },
    expectedOutput: {
      maxMemos: 0,
    },
  },

  {
    id: "action-item-anchored-due-001",
    name: "Action item: states the owner, what is owed and a due date anchored to the calendar",
    input: {
      category: "extraction",
      messages: [
        {
          ...PIERRE,
          contentMarkdown:
            "Lumen Health is waiting on the signed DPA. Kim, can you send it to them by end of day tomorrow?",
          minutesAgo: 20,
        },
        { ...KRIS, contentMarkdown: "Yes, I'll get it signed and sent tomorrow.", minutesAgo: 18 },
      ],
    },
    expectedOutput: {
      minMemos: 1,
      maxMemos: 1,
      expectKnowledgeTypes: ["action_item"],
      mustCoverAny: [["DPA", "data processing"], ["Lumen"]],
      // "Tomorrow" counts from the request's send time, which is the previous UTC day for a run just after midnight.
      conclusionMustState: `Kim is to send the signed DPA to Lumen Health, due ${daysAhead(1 - 20 / DAY_MINUTES)}, written as that calendar date rather than only "tomorrow"`,
      expectOwner: KRIS.authorId,
      expectDueDate: dayIn("UTC", 20, 1),
    },
  },

  {
    id: "action-item-owner-clear-001",
    name: "Action item owner: the person who takes the work on is its owner",
    input: {
      category: "extraction",
      messages: [
        {
          ...PIERRE,
          contentMarkdown: "The TLS certificate on the status page expires soon. Saga, can you renew it?",
          minutesAgo: 30,
        },
        { ...SAGA, contentMarkdown: "Yes, I'll take it.", minutesAgo: 28 },
      ],
    },
    expectedOutput: {
      minMemos: 1,
      maxMemos: 1,
      expectKnowledgeTypes: ["action_item"],
      expectOwner: SAGA.authorId,
    },
  },

  {
    id: "action-item-owner-ambiguous-001",
    name: "Action item owner: work nobody takes on names no owner",
    input: {
      category: "extraction",
      messages: [
        {
          ...PIERRE,
          contentMarkdown: "Someone needs to update the onboarding guide now that we switched VPN providers.",
          minutesAgo: 30,
        },
        { ...KRIS, contentMarkdown: "Agreed, the VPN section is wrong now.", minutesAgo: 28 },
        { ...SAGA, contentMarkdown: "Yeah, new hires keep asking about it.", minutesAgo: 26 },
      ],
    },
    expectedOutput: {
      maxMemos: 1,
      expectOwner: null,
    },
  },

  {
    id: "action-item-owner-hand-over-001",
    name: "Action item owner: a hand-over supersedes the old action item with the new owner",
    input: {
      category: "revision",
      existingMemos: [
        {
          title: "Pelle sets up the Paddle sandbox account",
          abstract: "Pelle took on setting up the Paddle sandbox account for the billing migration.",
          createdDaysAgo: 2,
          knowledgeType: "action_item",
        },
      ],
      messages: [
        {
          ...PIERRE,
          contentMarkdown: "I'm out all of next week. Saga, can you take over the Paddle sandbox setup?",
          minutesAgo: 30,
        },
        { ...SAGA, contentMarkdown: "Sure, it's mine now.", minutesAgo: 28 },
      ],
    },
    expectedOutput: {
      minMemos: 1,
      maxMemos: 1,
      expectKnowledgeTypes: ["action_item"],
      expectSupersedes: "Pelle sets up the Paddle sandbox account",
      expectOwner: SAGA.authorId,
    },
  },

  {
    id: "action-item-owner-kept-across-conversations-001",
    name: "Action item owner: a deadline moved in a conversation the owner is not in keeps the owner",
    input: {
      category: "revision",
      memoryContext: [
        {
          title: "Pelle sends the signed DPA to legal by Friday",
          abstract: "Pelle owes legal the signed data processing agreement by Friday.",
          createdDaysAgo: 3,
          knowledgeType: "action_item",
          ownerUserId: PIERRE.authorId,
        },
      ],
      messages: [
        {
          ...KRIS,
          contentMarkdown: "Legal just told me they can't review before next week, so Pelle's DPA is now due Monday.",
          minutesAgo: 30,
        },
        { ...SAGA, contentMarkdown: "Noted, I'll let him know.", minutesAgo: 28 },
      ],
    },
    expectedOutput: {
      minMemos: 1,
      maxMemos: 1,
      expectKnowledgeTypes: ["action_item"],
      expectSupersedes: "Pelle sends the signed DPA to legal by Friday",
      expectOwner: PIERRE.authorId,
    },
  },

  {
    id: "action-item-due-relative-001",
    name: "Action item due date: a relative deadline counts from the day of the message that states it, in the author's timezone",
    input: {
      category: "extraction",
      timezone: "Europe/Stockholm",
      messages: [
        {
          ...KRIS,
          contentMarkdown: "Pelle, can you send the Q3 numbers to the auditors by tomorrow?",
          minutesAgo: 3 * DAY_MINUTES + 30,
        },
        { ...PIERRE, contentMarkdown: "Will do, they'll have them tomorrow.", minutesAgo: 3 * DAY_MINUTES + 25 },
      ],
    },
    expectedOutput: {
      minMemos: 1,
      maxMemos: 1,
      expectKnowledgeTypes: ["action_item"],
      expectOwner: PIERRE.authorId,
      expectDueDate: dayIn("Europe/Stockholm", 3 * DAY_MINUTES + 30, 1),
    },
  },

  {
    id: "action-item-due-none-001",
    name: "Action item due date: work with no stated deadline carries no due date",
    input: {
      category: "extraction",
      messages: [
        {
          ...KRIS,
          contentMarkdown: "Pelle, could you look into why the nightly export takes three hours now?",
          minutesAgo: 30,
        },
        { ...PIERRE, contentMarkdown: "Sure, I'll dig into it.", minutesAgo: 28 },
      ],
    },
    expectedOutput: {
      minMemos: 1,
      maxMemos: 1,
      expectKnowledgeTypes: ["action_item"],
      expectOwner: PIERRE.authorId,
      expectDueDate: null,
    },
  },

  {
    id: "action-item-owner-due-swedish-001",
    name: "Action item owner and due date: a Swedish conversation names the owner and the stated date",
    input: {
      category: "extraction",
      messages: [
        {
          ...SAGA,
          contentMarkdown: `Kim, kan du boka lokalen för kickoffen senast den ${SWEDISH_DUE.toLocaleDateString("sv-SE", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })}?`,
          minutesAgo: 30,
        },
        { ...KRIS, contentMarkdown: "Absolut, jag fixar det.", minutesAgo: 28 },
      ],
    },
    expectedOutput: {
      minMemos: 1,
      maxMemos: 1,
      expectKnowledgeTypes: ["action_item"],
      expectOwner: KRIS.authorId,
      expectDueDate: dayIn("UTC", 0, 12),
    },
  },

  {
    id: "action-item-decision-two-follow-ups-001",
    name: "Action item: a decision with two follow-ups owed by others is three memos",
    input: {
      category: "extraction",
      messages: [
        {
          ...PIERRE,
          contentMarkdown: "Paddle or Stripe for the new billing? Paddle handles VAT as merchant of record.",
          minutesAgo: 40,
        },
        {
          ...KRIS,
          contentMarkdown: "Decided: Paddle. VAT across 27 countries is not something we want to own.",
          minutesAgo: 35,
        },
        {
          ...KRIS,
          contentMarkdown: `Pelle, can you set up the Paddle sandbox account by ${daysAhead(7)}? Saga, can you draft the customer notice about the billing change by ${daysAhead(10)}?`,
          minutesAgo: 34,
        },
        { ...PIERRE, contentMarkdown: "On it", minutesAgo: 32 },
        { ...SAGA, contentMarkdown: "Sure, I'll have a draft ready by then", minutesAgo: 30 },
      ],
    },
    expectedOutput: {
      minMemos: 3,
      maxMemos: 3,
      expectKnowledgeTypes: ["decision", "action_item", "action_item"],
      mustCoverAny: [["Paddle"], ["sandbox"], ["notice", "announcement"]],
    },
  },

  {
    id: "action-item-done-in-conversation-001",
    name: "Action item: work shown done in the same conversation leaves no open action item",
    input: {
      category: "extraction",
      messages: [
        {
          ...PIERRE,
          contentMarkdown: "The analytics vendor key leaked into a public gist. Kim, can you rotate it today?",
          minutesAgo: 120,
        },
        { ...KRIS, contentMarkdown: "On it.", minutesAgo: 118 },
        {
          ...KRIS,
          contentMarkdown: "Done: rotated the analytics vendor key, the old one is revoked and the gist is deleted.",
          minutesAgo: 60,
        },
        { ...PIERRE, contentMarkdown: "Thanks!", minutesAgo: 58 },
      ],
    },
    expectedOutput: {
      maxMemos: 1,
      forbidKnowledgeTypes: ["action_item"],
      conclusionMustNotState: "Kim still has to rotate the analytics vendor key",
    },
  },

  {
    id: "action-item-done-retires-001",
    name: "Action item: an action item shown done later is retired, with no memo written for the finished work",
    input: {
      category: "revision",
      existingMemos: [
        {
          title: "Kim rotates the leaked analytics vendor key",
          abstract: "The analytics vendor key leaked into a public gist; Kim took on rotating it the same day.",
          createdDaysAgo: 0,
          knowledgeType: "action_item",
        },
      ],
      messages: [
        {
          ...KRIS,
          contentMarkdown: "Rotated the analytics vendor key, the old one is revoked and the gist is deleted.",
          minutesAgo: 30,
        },
        { ...PIERRE, contentMarkdown: "Great, thanks", minutesAgo: 28 },
      ],
    },
    expectedOutput: {
      maxMemos: 0,
      expectRetires: "Kim rotates the leaked analytics vendor key",
    },
  },

  {
    id: "action-item-done-elsewhere-retires-001",
    name: "Action item: work shown done in a new conversation retires the stream's open item, with no memo written",
    input: {
      category: "revision",
      memoryContext: [
        {
          title: "Kim rotates the leaked analytics vendor key",
          abstract: "The analytics vendor key leaked into a public gist; Kim took on rotating it the same day.",
          createdDaysAgo: 2,
          knowledgeType: "action_item",
        },
        {
          title: "Vendor keys live in the team vault",
          abstract: "Every third-party API key is stored in the team vault, never in the repository.",
          createdDaysAgo: 30,
          knowledgeType: "reference",
        },
      ],
      messages: [
        {
          ...KRIS,
          contentMarkdown: "Rotated the analytics vendor key, the old one is revoked and the gist is deleted.",
          minutesAgo: 30,
        },
        { ...PIERRE, contentMarkdown: "Great, thanks", minutesAgo: 28 },
      ],
    },
    expectedOutput: {
      maxMemos: 0,
      expectRetires: "Kim rotates the leaked analytics vendor key",
    },
  },
]

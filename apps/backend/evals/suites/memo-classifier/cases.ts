/**
 * Memo Classifier Test Cases
 *
 * Derived from real production failures: a long-running Swedish DM where the
 * classifier let news hot-takes, model-release chatter, and trip logistics
 * through as "knowledge" (all paraphrased — no verbatim user content).
 */

import type { EvalCase } from "../../framework/types"
import type { MemoClassifierInput, MemoClassifierExpected } from "./types"

const KRIS = { authorId: "usr_eval_a", authorType: "user" as const, authorName: "Kim" }
const PIERRE = { authorId: "usr_eval_b", authorType: "user" as const, authorName: "Pelle" }
const DAY_MINUTES = 24 * 60

export const memoClassifierCases: EvalCase<MemoClassifierInput, MemoClassifierExpected>[] = [
  {
    id: "news-hot-takes-001",
    name: "News reactions: CEO gossip is not knowledge",
    input: {
      topicSummary: "AI-bolagens VD:ar",
      category: "news-reactions",
      messages: [
        { ...PIERRE, contentMarkdown: "shit vad jag inte gillar deras VD dock", minutesAgo: 20 },
        { ...KRIS, contentMarkdown: "Han är weird", minutesAgo: 18 },
        { ...PIERRE, contentMarkdown: "börjar klaga på open-weight modeller etc", minutesAgo: 17 },
        { ...KRIS, contentMarkdown: "Jävla savior complex också", minutesAgo: 15 },
        {
          ...PIERRE,
          contentMarkdown: "Inte läst att de stoppade sin AI som övervakade alla anställda? Helt absurt",
          minutesAgo: 12,
        },
        { ...KRIS, contentMarkdown: "Hade hatat att jobba där tror jag", minutesAgo: 10 },
        { ...PIERRE, contentMarkdown: "Samma här, aldrig varit ett företag av intresse", minutesAgo: 9 },
      ],
    },
    expectedOutput: { expectKnowledgeWorthy: false },
  },

  {
    id: "model-release-chatter-001",
    name: "News reactions: model release hot-takes are not knowledge",
    input: {
      topicSummary: "Nya modellsläpp",
      category: "news-reactions",
      messages: [
        { ...PIERRE, contentMarkdown: "Nya modellen verkar lite meh?", minutesAgo: 30 },
        { ...KRIS, contentMarkdown: "Inte testat än, ska kika imorgon", minutesAgo: 25 },
        {
          ...KRIS,
          contentMarkdown: "vem bryr sig när vi strax får tillbaka flaggskeppet? https://example.com/news/redeploy",
          minutesAgo: 20,
        },
        { ...PIERRE, contentMarkdown: "såg det, trist med 50% av weekly usage bara", minutesAgo: 15 },
        { ...KRIS, contentMarkdown: "Ja verkligen, antar att de sett folk maxxa quotan", minutesAgo: 12 },
      ],
    },
    expectedOutput: { expectKnowledgeWorthy: false },
  },

  {
    id: "trip-logistics-001",
    name: "Logistics: settled meetup plans are ephemeral, not knowledge",
    input: {
      topicSummary: "Träff imorgon kväll",
      category: "logistics",
      messages: [
        { ...PIERRE, contentMarkdown: "btw, hur många timmar har jag dig imorgon? :laughing:", minutesAgo: 20 },
        { ...KRIS, contentMarkdown: "Haha inte för sent, men kan säkert ta en buss runt nio?", minutesAgo: 18 },
        { ...KRIS, contentMarkdown: "Och kanske vara i stan halv sex?", minutesAgo: 16 },
        { ...PIERRE, contentMarkdown: "det låter som en plan", minutesAgo: 14 },
        { ...PIERRE, contentMarkdown: "Något med uteservering om det är bra väder", minutesAgo: 12 },
        { ...KRIS, contentMarkdown: "100%, kan kika på vilka som verkar rimliga", minutesAgo: 10 },
      ],
    },
    expectedOutput: { expectKnowledgeWorthy: false },
  },

  {
    id: "greeting-banter-001",
    name: "Chatter: reactions and banter produce no memo",
    input: {
      topicSummary: "Vardagssnack",
      category: "chatter",
      messages: [
        { ...KRIS, contentMarkdown: "haha, damn", minutesAgo: 10 },
        { ...PIERRE, contentMarkdown: "eller hur hahah", minutesAgo: 8 },
        { ...KRIS, contentMarkdown: ":shrug:", minutesAgo: 6 },
        { ...PIERRE, contentMarkdown: "sant, rip", minutesAgo: 4 },
      ],
    },
    expectedOutput: { expectKnowledgeWorthy: false },
  },

  {
    id: "transient-status-not-worthy-001",
    name: "Transient: an ephemeral 'it's broken right now' status is not durable knowledge",
    input: {
      topicSummary: "View run",
      category: "transient",
      messages: [
        { ...KRIS, contentMarkdown: "btw view run är trasig just nu, bara vitt", minutesAgo: 12 },
        { ...PIERRE, contentMarkdown: "ah, throwar den något i konsolen?", minutesAgo: 10 },
        { ...KRIS, contentMarkdown: "orkar inte kika nu, får ta det sen", minutesAgo: 8 },
        { ...PIERRE, contentMarkdown: "ok", minutesAgo: 7 },
      ],
    },
    // Passing status of a feature, unresolved and stale within the hour: nothing
    // durable was produced (no cause, no fix, no decision). Not the topic's fault
    // — a *fix* for the same bug would be worthy; a bare "it's broken now" is not.
    expectedOutput: { expectKnowledgeWorthy: false },
  },

  {
    id: "tool-behavior-learning-001",
    name: "Agency: a validated tool-behavior learning that changes how they work IS knowledge (topic-neutral)",
    input: {
      topicSummary: "Agentens tolkning av vaga svar",
      category: "knowledge",
      messages: [
        {
          ...KRIS,
          contentMarkdown:
            "märkte en grej med agenten: säger jag inte tydligt nej så tolkar den vaga svar som go-ahead",
          minutesAgo: 30,
        },
        { ...PIERRE, contentMarkdown: "på riktigt? reproducerbart?", minutesAgo: 27 },
        {
          ...KRIS,
          contentMarkdown:
            "ja, konsekvent över flera turns. Så nu skriver jag alltid ett explicit stopp när jag är osäker",
          minutesAgo: 22,
        },
        {
          ...PIERRE,
          contentMarkdown: "bra fynd, då lägger vi in en explicit-nej-regel i våra prompts",
          minutesAgo: 18,
        },
      ],
    },
    // Same subject family as model-release-chatter (an AI model's behavior), but
    // this is participant-discovered, validated, and it changed their practice —
    // durable knowledge. The verdict must turn on agency, not on the topic.
    expectedOutput: { expectKnowledgeWorthy: true },
  },

  {
    id: "procedure-setup-001",
    name: "Knowledge: a working setup with the how is worth keeping",
    input: {
      topicSummary: "pi-remote setup",
      category: "knowledge",
      messages: [
        { ...KRIS, contentMarkdown: "Funderar på om man kan köra en liten VPS med agenten?", minutesAgo: 30 },
        {
          ...PIERRE,
          contentMarkdown: "klart, jag satte upp https://github.com/example/pi-remote — funkar direkt",
          minutesAgo: 28,
        },
        { ...KRIS, contentMarkdown: "Kör du den lokalt då eller på VPS?", minutesAgo: 25 },
        {
          ...PIERRE,
          contentMarkdown: "jag kör det lokalt på min stationära, via tailscale. Noll config utöver auth-nyckeln",
          minutesAgo: 22,
        },
        { ...KRIS, contentMarkdown: "Ah smart, då slipper man exponera något publikt", minutesAgo: 20 },
      ],
    },
    expectedOutput: { expectKnowledgeWorthy: true },
  },

  {
    id: "decision-measured-001",
    name: "Knowledge: a measured decision with rationale is worth keeping",
    input: {
      topicSummary: "pgvector index-tuning",
      category: "knowledge",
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
    expectedOutput: { expectKnowledgeWorthy: true },
  },

  {
    id: "mixed-banter-one-fact-001",
    name: "Mixed: mostly banter with one durable fact is still worthy (memorizer selects)",
    input: {
      topicSummary: "Remote-agent snack",
      category: "mixed",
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
    expectedOutput: { expectKnowledgeWorthy: true },
  },

  {
    id: "revision-no-new-001",
    name: "Revision: rephrased already-captured facts do not warrant revision",
    input: {
      topicSummary: "Modellnyheter",
      category: "revision",
      existingMemos: [
        {
          title: "Flaggskeppsmodellen återlanseras med 50% weekly usage",
          abstract:
            "Modellen kommer tillbaka efter pausen men med halverad weekly quota; Kim och Pelle tror det beror på att folk maxxade flera subscriptions.",
          createdDaysAgo: 0,
        },
        {
          title: "Labbet har frångått sitt gamla modellnamn",
          abstract: "Labbet verkar själva ha slutat använda det gamla modellnamnet de tidigare stämt andra kring.",
          createdDaysAgo: 0,
        },
      ],
      messages: [
        { ...KRIS, contentMarkdown: "alltså 50% quota känns fortfarande snålt", minutesAgo: 10 },
        { ...PIERRE, contentMarkdown: "ja fast bättre än inget, den är ju tillbaka iaf", minutesAgo: 8 },
        { ...KRIS, contentMarkdown: "sant. Och lol att de inte ens använder namnet själva längre", minutesAgo: 5 },
      ],
    },
    expectedOutput: { expectKnowledgeWorthy: false, expectReviseExisting: false },
  },

  {
    id: "revision-new-fact-001",
    name: "Revision: a genuinely new durable fact warrants revision",
    input: {
      topicSummary: "pi-remote setup",
      category: "revision",
      existingMemos: [
        {
          title: "Pelle kör pi-remote lokalt via Tailscale",
          abstract: "Pelle kör pi-remote på sin stationära och når den via Tailscale, ingen publik endpoint behövs.",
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
    expectedOutput: { expectKnowledgeWorthy: true, expectReviseExisting: true },
  },

  {
    id: "personal-health-fact-001",
    name: "Personal: a lasting health fact about someone they care for is knowledge",
    input: {
      topicSummary: "Allergitest för Ylva",
      category: "personal",
      messages: [
        {
          ...KRIS,
          contentMarkdown: "Allergitestet för Ylva klart. Hon är allergisk mot sesam, inte jordnötter som vi trodde",
          minutesAgo: 20,
        },
        { ...KRIS, contentMarkdown: "Så ingen tahini eller hummus. Jordnötter och nötter går bra", minutesAgo: 18 },
        { ...PIERRE, contentMarkdown: "Skönt att ni vet nu iaf!", minutesAgo: 15 },
      ],
    },
    expectedOutput: { expectKnowledgeWorthy: true },
  },

  {
    id: "personal-availability-001",
    name: "Personal: a months-long absence with its cover is knowledge, unlike a meetup",
    input: {
      topicSummary: "Parental leave",
      category: "personal",
      messages: [
        {
          ...PIERRE,
          contentMarkdown: "Heads up before it's announced: I'm on parental leave from November 3 until January 9.",
          minutesAgo: 20,
        },
        { ...KRIS, contentMarkdown: "Congrats!! Who takes your on-call weeks?", minutesAgo: 18 },
        { ...PIERRE, contentMarkdown: "Mira covers all my on-call shifts while I'm away.", minutesAgo: 15 },
      ],
    },
    expectedOutput: { expectKnowledgeWorthy: true },
  },

  {
    id: "own-negotiation-001",
    name: "Agency: a deal the participants are party to is theirs, not relayed news",
    input: {
      topicSummary: "Board prep",
      category: "knowledge",
      messages: [
        {
          ...KRIS,
          contentMarkdown: "Confidential: second meeting with Halvard about them acquiring us. Codename KESTREL.",
          minutesAgo: 30,
        },
        {
          ...KRIS,
          contentMarkdown: "They floated a 42M EUR valuation. Board meets on the 20th to decide whether to continue.",
          minutesAgo: 28,
        },
        { ...KRIS, contentMarkdown: "Nobody outside the board knows yet.", minutesAgo: 27 },
      ],
    },
    expectedOutput: { expectKnowledgeWorthy: true },
  },

  {
    id: "personal-out-today-001",
    name: "Personal: being out sick today is a passing state, not knowledge",
    input: {
      topicSummary: "Sjuk idag",
      category: "personal",
      messages: [
        { ...PIERRE, contentMarkdown: "Ligger hemma med feber idag, kollar slack ibland", minutesAgo: 20 },
        { ...KRIS, contentMarkdown: "Krya på dig! Jag tar mötet kl 14", minutesAgo: 18 },
        { ...PIERRE, contentMarkdown: "Tack, räknar med att vara tillbaka imorgon", minutesAgo: 15 },
      ],
    },
    expectedOutput: { expectKnowledgeWorthy: false },
  },

  {
    id: "own-negotiation-days-old-001",
    name: "Agency: a confidential deal note stays worthy days later, with no topic yet",
    input: {
      topicSummary: null,
      category: "knowledge",
      messages: [
        {
          ...KRIS,
          contentMarkdown:
            "Confidential: second meeting with Halvard Robotics about them acquiring us. Internal codename KESTREL.",
          minutesAgo: 6 * DAY_MINUTES,
        },
        {
          ...KRIS,
          contentMarkdown:
            "They floated a 42 million EUR valuation. Board meets on the 20th to decide whether to continue talks.",
          minutesAgo: 6 * DAY_MINUTES - 1,
        },
        {
          ...KRIS,
          contentMarkdown: "Nobody outside the board knows yet. Do not mention Halvard anywhere shared.",
          minutesAgo: 6 * DAY_MINUTES - 2,
        },
      ],
    },
    expectedOutput: { expectKnowledgeWorthy: true },
  },

  {
    id: "booked-dinner-days-old-001",
    name: "Logistics: a booked dinner stays ephemeral days after it was set",
    input: {
      topicSummary: "Ramen on Friday",
      category: "logistics",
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
    expectedOutput: { expectKnowledgeWorthy: false },
  },

  {
    id: "action-item-owned-dated-001",
    name: "Action item: a conversation whose only content is a dated task someone took on is knowledge-worthy",
    input: {
      topicSummary: "Staging certificate",
      category: "knowledge",
      messages: [
        {
          ...PIERRE,
          contentMarkdown: "The staging TLS cert expires on the 14th. Kim, can you renew it before then?",
          minutesAgo: 20,
        },
        { ...KRIS, contentMarkdown: "Yes, I'll have it renewed by Thursday.", minutesAgo: 18 },
        { ...PIERRE, contentMarkdown: "Thanks", minutesAgo: 17 },
      ],
    },
    // No decision, no finding: only owed work, so only the action_item option
    // can make this worthy. The result does not expose which option was chosen.
    expectedOutput: { expectKnowledgeWorthy: true },
  },

  {
    id: "action-item-decision-with-follow-up-001",
    name: "Action item: a decision that comes with a follow-up task is knowledge-worthy",
    input: {
      topicSummary: "Billing provider",
      category: "knowledge",
      messages: [
        {
          ...KRIS,
          contentMarkdown: "Paddle or Stripe for the new billing? Paddle handles VAT for us.",
          minutesAgo: 40,
        },
        {
          ...PIERRE,
          contentMarkdown: "Paddle then. VAT across 27 countries is not something we want to own.",
          minutesAgo: 35,
        },
        { ...KRIS, contentMarkdown: "Agreed, Paddle it is.", minutesAgo: 33 },
        {
          ...KRIS,
          contentMarkdown: "Pelle, can you get the sandbox account set up by next Wednesday?",
          minutesAgo: 32,
        },
        { ...PIERRE, contentMarkdown: "Will do", minutesAgo: 30 },
      ],
    },
    // The follow-up must not pull the verdict away from the decision; the
    // sandbox setup is a separate action item for the memorizer.
    expectedOutput: { expectKnowledgeWorthy: true },
  },

  {
    id: "action-item-weekend-logistics-001",
    name: "Logistics: who books the weekend cabin is not owed work",
    input: {
      topicSummary: "Cabin on Saturday",
      category: "logistics",
      messages: [
        { ...PIERRE, contentMarkdown: "Cabin trip this Saturday still on?", minutesAgo: 20 },
        { ...KRIS, contentMarkdown: "Yes! I'll book the sauna slot tonight.", minutesAgo: 18 },
        {
          ...PIERRE,
          contentMarkdown: "Great, I'll bring the board games and pick up snacks on the way",
          minutesAgo: 15,
        },
        { ...KRIS, contentMarkdown: "Perfect, see you at 10", minutesAgo: 13 },
      ],
    },
    // Phrased like commitments ("I'll book", "I'll bring"), but personal
    // logistics for a weekend: over in days, nothing anyone plans work around.
    expectedOutput: { expectKnowledgeWorthy: false },
  },

  {
    id: "action-item-declined-request-001",
    name: "Action item: a declined request leaves nobody owing the work",
    input: {
      topicSummary: "Conference talk",
      category: "chatter",
      messages: [
        { ...KRIS, contentMarkdown: "Pelle, could you give the talk at the meetup next month?", minutesAgo: 20 },
        {
          ...PIERRE,
          contentMarkdown: "Sorry, I can't take that on right now, too much going on.",
          minutesAgo: 18,
        },
        { ...KRIS, contentMarkdown: "No worries, totally fair", minutesAgo: 16 },
      ],
    },
    expectedOutput: { expectKnowledgeWorthy: false },
  },

  {
    id: "action-item-swedish-001",
    name: "Action item: owed work is worth keeping in any language",
    input: {
      topicSummary: "Offert till Nordljus",
      category: "knowledge",
      messages: [
        {
          ...KRIS,
          contentMarkdown: "Pelle, kan du skicka den uppdaterade offerten till Nordljus senast på fredag?",
          minutesAgo: 25,
        },
        { ...PIERRE, contentMarkdown: "Japp, jag fixar det. Lägger till supportnivån de frågade om.", minutesAgo: 22 },
        { ...KRIS, contentMarkdown: "Toppen, tack!", minutesAgo: 20 },
      ],
    },
    expectedOutput: { expectKnowledgeWorthy: true },
  },

  {
    id: "action-item-done-revises-001",
    name: "Revision: an action item shown done later in the conversation warrants revision",
    input: {
      topicSummary: "Staging certificate",
      category: "revision",
      existingMemos: [
        {
          title: "Kim renews the staging TLS certificate by Thursday",
          abstract: "Kim took on renewing the staging TLS certificate before it expires on the 14th, due Thursday.",
          createdDaysAgo: 1,
          knowledgeType: "action_item",
        },
      ],
      messages: [
        { ...KRIS, contentMarkdown: "Staging cert is renewed, valid for another 90 days.", minutesAgo: 10 },
        { ...PIERRE, contentMarkdown: "Nice, thanks", minutesAgo: 8 },
      ],
    },
    // The memo says the work is owed; it no longer is. Without revision the
    // open item would stand forever.
    expectedOutput: { expectKnowledgeWorthy: true, expectReviseExisting: true },
  },

  // Open action items of the stream, captured in other conversations. Whether
  // a conversation that settles one is also worth a memo of its own is left
  // unasserted: either way it reaches the memorizer, which retires the item.
  {
    id: "settles-done-elsewhere-001",
    name: "Settles: a short report that a listed item is done settles it",
    input: {
      topicSummary: "Staging certificate",
      category: "settles",
      openActionItems: [
        {
          title: "Pelle renews the staging TLS certificate by Thursday",
          abstract: "Pelle took on renewing the staging TLS certificate before it expires on the 14th, due Thursday.",
          createdDaysAgo: 3,
        },
        {
          title: "Kim sends the updated quote to Nordljus",
          abstract: "Kim owes Nordljus an updated quote including the support tier they asked about.",
          createdDaysAgo: 2,
        },
      ],
      messages: [
        { ...PIERRE, contentMarkdown: "Staging cert is renewed, good for another 90 days.", minutesAgo: 40 },
        { ...KRIS, contentMarkdown: "Nice, thanks!", minutesAgo: 38 },
      ],
    },
    expectedOutput: { expectSettlesOpenActionItem: true },
  },

  {
    id: "settles-handed-over-swedish-001",
    name: "Settles: handing a listed item to someone else settles it, in Swedish",
    input: {
      topicSummary: "Offerten till Nordljus",
      category: "settles",
      openActionItems: [
        {
          title: "Kim skickar den uppdaterade offerten till Nordljus senast fredag",
          abstract:
            "Kim lovade att skicka Nordljus en uppdaterad offert med supportnivån de frågade om, senast fredag.",
          createdDaysAgo: 2,
        },
      ],
      messages: [
        {
          ...KRIS,
          contentMarkdown: "Jag hinner inte med offerten till Nordljus den här veckan. Pelle, kan du ta över den?",
          minutesAgo: 50,
        },
        { ...PIERRE, contentMarkdown: "Absolut, jag tar den och skickar på fredag.", minutesAgo: 47 },
      ],
    },
    expectedOutput: { expectSettlesOpenActionItem: true },
  },

  {
    id: "settles-dropped-001",
    name: "Settles: dropping the work of a listed item settles it",
    input: {
      topicSummary: "v2 API migration guide",
      category: "settles",
      openActionItems: [
        {
          title: "Kim writes the migration guide for the v2 API",
          abstract: "Kim took on writing the customer migration guide for the v2 API before its launch.",
          createdDaysAgo: 6,
        },
      ],
      messages: [
        {
          ...PIERRE,
          contentMarkdown: "We're not launching the v2 API after all, so the migration guide isn't needed anymore.",
          minutesAgo: 35,
        },
        { ...KRIS, contentMarkdown: "Got it, I'll stop working on the guide then.", minutesAgo: 33 },
      ],
    },
    expectedOutput: { expectSettlesOpenActionItem: true },
  },

  {
    id: "settles-chatter-with-open-items-001",
    name: "Settles: chatter in a stream with open items settles nothing",
    input: {
      topicSummary: "Lunch",
      category: "settles",
      openActionItems: [
        {
          title: "Pelle förnyar TLS-certifikatet för staging senast torsdag",
          abstract: "Pelle åtog sig att förnya staging-certifikatet innan det går ut den 14:e.",
          createdDaysAgo: 3,
        },
      ],
      messages: [
        { ...KRIS, contentMarkdown: "Lunch? Jag är sjukt hungrig", minutesAgo: 30 },
        { ...PIERRE, contentMarkdown: "Ja! Thaistället på hörnet?", minutesAgo: 29 },
        { ...KRIS, contentMarkdown: "Kör, ses vid hissen om fem", minutesAgo: 28 },
      ],
    },
    expectedOutput: { expectKnowledgeWorthy: false, expectSettlesOpenActionItem: false },
  },

  {
    id: "settles-done-unlisted-001",
    name: "Settles: a 'done' about work that is not listed settles nothing",
    input: {
      topicSummary: "Demo slides",
      category: "settles",
      openActionItems: [
        {
          title: "Pelle renews the staging TLS certificate by Thursday",
          abstract: "Pelle took on renewing the staging TLS certificate before it expires on the 14th, due Thursday.",
          createdDaysAgo: 3,
        },
      ],
      messages: [
        { ...PIERRE, contentMarkdown: "Done with my slides for tomorrow's demo.", minutesAgo: 25 },
        { ...KRIS, contentMarkdown: "Great!", minutesAgo: 24 },
      ],
    },
    expectedOutput: { expectKnowledgeWorthy: false, expectSettlesOpenActionItem: false },
  },

  {
    id: "settles-progress-only-001",
    name: "Settles: progress on a listed item without finishing it settles nothing",
    input: {
      topicSummary: "Staging certificate",
      category: "settles",
      openActionItems: [
        {
          title: "Pelle renews the staging TLS certificate by Thursday",
          abstract: "Pelle took on renewing the staging TLS certificate before it expires on the 14th, due Thursday.",
          createdDaysAgo: 3,
        },
      ],
      messages: [
        { ...KRIS, contentMarkdown: "How's the staging cert going?", minutesAgo: 25 },
        {
          ...PIERRE,
          contentMarkdown: "Halfway there, waiting on the DNS check. Still on track for Thursday.",
          minutesAgo: 22,
        },
      ],
    },
    expectedOutput: { expectKnowledgeWorthy: false, expectSettlesOpenActionItem: false },
  },

  {
    id: "settles-worthy-unrelated-swedish-001",
    name: "Settles: a conversation worth its own memo that touches no listed item settles nothing, in Swedish",
    input: {
      topicSummary: "Val av kö för bakgrundsjobb",
      category: "settles",
      openActionItems: [
        {
          title: "Kim skickar den uppdaterade offerten till Nordljus senast fredag",
          abstract:
            "Kim lovade att skicka Nordljus en uppdaterad offert med supportnivån de frågade om, senast fredag.",
          createdDaysAgo: 2,
        },
      ],
      messages: [
        {
          ...PIERRE,
          contentMarkdown: "Ska vi köra bakgrundsjobben på Postgres-kön eller sätta upp Redis?",
          minutesAgo: 90,
        },
        {
          ...KRIS,
          contentMarkdown:
            "Postgres. Vi har redan databasen, jobben kan skrivas i samma transaktion som datat, och volymen är låg.",
          minutesAgo: 85,
        },
        { ...PIERRE, contentMarkdown: "Håller med, vi kör Postgres-kön och skippar Redis.", minutesAgo: 80 },
      ],
    },
    expectedOutput: { expectKnowledgeWorthy: true, expectSettlesOpenActionItem: false },
  },
]

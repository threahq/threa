import { readFileSync, writeFileSync } from "fs"
import { join } from "path"
import { emojiArtStem } from "@threahq/types"

const EMOJIBASE_VERSION = "18.0.0"
const EMOJIBASE_CDN = `https://cdn.jsdelivr.net/npm/emojibase-data@${EMOJIBASE_VERSION}/en`

const EMOJI_TEST_URL = "https://unicode.org/Public/emoji/latest/emoji-test.txt"
const EXPECTED_EMOJI_VERSION = "18.0"

const SHORTCODE_SETS = ["github", "iamcal", "emojibase", "joypixels", "cldr"] as const

const SHORTCODE_BODY = /^[a-z0-9_+-]+$/

const SHORTCODE_OVERRIDES: Record<string, string> = {
  "🧒": "kid",
}

const EMOTICONS: Record<string, string[]> = {
  "🙂": [":)", ":-)", "=)"],
  "😄": [":D", ":-D", "=D"],
  "😆": ["xD"],
  "😉": [";)", ";-)"],
  "😞": [":(", ":-("],
  "😢": [":'(", ":’("],
  "😛": [":p", ":P", ":-p", ":-P"],
  "😜": [";p", ";P", ";-p", ";-P"],
  "😮": [":o", ":O", ":-o", ":-O"],
  "😕": [":/", ":-/", ":\\", ":-\\"],
  "😐": [":|", ":-|"],
  "😘": [":*", ":-*"],
  "😠": [">:(", ">:-("],
  "❤️": ["<3"],
  "💔": ["</3"],
}

const GROUPS: Record<string, string> = {
  "Smileys & Emotion": "smileys",
  "People & Body": "people",
  "Animals & Nature": "animals",
  "Food & Drink": "food",
  "Travel & Places": "travel",
  Activities: "activities",
  Objects: "objects",
  Symbols: "symbols",
  Flags: "flags",
}

const SKIN_TONE = /[\u{1F3FB}-\u{1F3FF}]/u

interface EmojiEntry {
  emoji: string
  shortcodes: string[]
  group: string
  order: number
  keywords: string[]
  emoticons?: string[]
}

interface EmojibaseEmoji {
  emoji: string
  text?: string
  hexcode: string
  label: string
  tags?: string[]
  skins?: EmojibaseEmoji[]
}

type ShortcodeSet = Record<string, string | string[]>

async function fetchText(url: string): Promise<string> {
  console.log(`Fetching ${url}`)
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Failed to fetch ${url}: ${response.status}`)
  return response.text()
}

async function fetchJson<T>(path: string): Promise<T> {
  return JSON.parse(await fetchText(`${EMOJIBASE_CDN}/${path}`)) as T
}

function normalizeEmoji(emoji: string): string {
  return emoji.replace(/️/g, "")
}

function fold(text: string): string {
  return text.toLowerCase().replace(/[\s_-]/g, "")
}

function sanitizeKeyword(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9 _+-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function toList(value: string | string[] | undefined): string[] {
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

function parseEmojiTest(text: string): { entries: Array<{ emoji: string; group: string }>; artStems: string[] } {
  const version = text.match(/^# Version: ([0-9.]+)/m)?.[1]
  if (version !== EXPECTED_EMOJI_VERSION) {
    throw new Error(
      `${EMOJI_TEST_URL} is Emoji ${version}, expected ${EXPECTED_EMOJI_VERSION}. ` +
        `Bump EXPECTED_EMOJI_VERSION and add a coverage block to emoji.test.ts.`
    )
  }

  const entries: Array<{ emoji: string; group: string }> = []
  const artStems = new Set<string>()
  let group = ""
  for (const line of text.split("\n")) {
    if (line.startsWith("# group:")) {
      group = line.slice(8).trim()
      continue
    }
    const match = line.match(/^[0-9A-F ]+;\s*fully-qualified\s*#\s*(\S+)/)
    if (!match) continue
    const emoji = match[1]
    artStems.add(emojiArtStem(emoji))
    const mapped = GROUPS[group]
    if (!mapped || SKIN_TONE.test(emoji)) continue
    entries.push({ emoji, group: mapped })
  }
  return { entries, artStems: [...artStems].sort() }
}

function indexByEmoji(emojis: EmojibaseEmoji[]): Map<string, EmojibaseEmoji> {
  const index = new Map<string, EmojibaseEmoji>()
  const add = (entry: EmojibaseEmoji) => {
    index.set(normalizeEmoji(entry.emoji), entry)
    if (entry.text) index.set(normalizeEmoji(entry.text), entry)
    for (const skin of entry.skins ?? []) add(skin)
  }
  for (const entry of emojis) add(entry)
  return index
}

async function main() {
  const dataPath = join(import.meta.dir, "../src/features/emoji/emoji-data.json")
  const artStemsPath = join(import.meta.dir, "../../frontend/scripts/emoji-sheets/stems.json")
  const existing: { emojis: EmojiEntry[] } = JSON.parse(readFileSync(dataPath, "utf-8"))
  console.log(`Loaded ${existing.emojis.length} emojis from emoji-data.json`)

  const [emojiTest, emojibase, ...shortcodeSets] = await Promise.all([
    fetchText(EMOJI_TEST_URL),
    fetchJson<EmojibaseEmoji[]>("data.json"),
    ...SHORTCODE_SETS.map((name) => fetchJson<ShortcodeSet>(`shortcodes/${name}.json`)),
  ])

  const { entries: unicodeEmojis, artStems } = parseEmojiTest(emojiTest)
  const bySource = indexByEmoji(emojibase)
  const previous = new Map(existing.emojis.map((entry) => [normalizeEmoji(entry.emoji), entry]))

  const dropped = existing.emojis.filter(
    (entry) => !unicodeEmojis.some(({ emoji }) => normalizeEmoji(emoji) === normalizeEmoji(entry.emoji))
  )
  if (dropped.length > 0) {
    throw new Error(
      `${dropped.length} emoji in emoji-data.json are absent from Emoji ${EXPECTED_EMOJI_VERSION}: ` +
        dropped.map((entry) => `${entry.emoji} (${entry.shortcodes[0]})`).join(", ")
    )
  }

  const unresolved = unicodeEmojis.filter(({ emoji }) => !bySource.has(normalizeEmoji(emoji)))
  if (unresolved.length > 0) {
    throw new Error(
      `${unresolved.length} emoji are absent from emojibase ${EMOJIBASE_VERSION}: ` +
        unresolved.map(({ emoji }) => emoji).join(" ")
    )
  }

  const orderInGroup = new Map<string, number>()
  const entries: EmojiEntry[] = []
  const added: EmojiEntry[] = []
  for (const { emoji, group } of unicodeEmojis) {
    const order = orderInGroup.get(group) ?? 0
    orderInGroup.set(group, order + 1)

    const prior = previous.get(normalizeEmoji(emoji))
    const entry: EmojiEntry = {
      emoji,
      shortcodes: prior ? [...prior.shortcodes] : [],
      group,
      order,
      keywords: [],
    }
    entries.push(entry)
    if (!prior) added.push(entry)
  }

  const owner = new Map<string, string>()
  for (const entry of entries) {
    for (const shortcode of entry.shortcodes) owner.set(shortcode, entry.emoji)
  }

  for (const [emoji, shortcode] of Object.entries(SHORTCODE_OVERRIDES)) {
    const entry = entries.find((candidate) => normalizeEmoji(candidate.emoji) === normalizeEmoji(emoji))
    if (!entry) {
      throw new Error(`SHORTCODE_OVERRIDES names ${emoji}, which Emoji ${EXPECTED_EMOJI_VERSION} does not list`)
    }
    if (entry.shortcodes.includes(shortcode)) continue
    const existingOwner = owner.get(shortcode)
    if (existingOwner !== undefined) {
      throw new Error(`SHORTCODE_OVERRIDES gives ${emoji} "${shortcode}", owned by ${existingOwner}`)
    }
    owner.set(shortcode, entry.emoji)
    entry.shortcodes.push(shortcode)
  }

  const preexisting = entries.filter((entry) => previous.has(normalizeEmoji(entry.emoji)))
  const claimOrder = [...preexisting, ...added]
  const claimed: Record<string, number> = {}
  const contested: string[] = []
  for (const [index, set] of shortcodeSets.entries()) {
    const setName = SHORTCODE_SETS[index]
    for (const entry of claimOrder) {
      const source = bySource.get(normalizeEmoji(entry.emoji))!
      for (const shortcode of toList(set[source.hexcode])) {
        if (!SHORTCODE_BODY.test(shortcode)) continue
        const existingOwner = owner.get(shortcode)
        if (existingOwner === undefined) {
          owner.set(shortcode, entry.emoji)
          entry.shortcodes.push(shortcode)
          claimed[setName] = (claimed[setName] ?? 0) + 1
        } else if (existingOwner !== entry.emoji) {
          contested.push(`${shortcode}: kept by ${existingOwner}, dropped from ${entry.emoji} (${setName})`)
        }
      }
    }
  }

  let keywordCount = 0
  for (const entry of entries) {
    const source = bySource.get(normalizeEmoji(entry.emoji))!
    const covered = new Set(entry.shortcodes.map(fold))
    for (const raw of [...(source.tags ?? []), source.label]) {
      const keyword = sanitizeKeyword(raw)
      if (!keyword || covered.has(fold(keyword))) continue
      covered.add(fold(keyword))
      entry.keywords.push(keyword)
      keywordCount++
    }
  }

  for (const [emoji, emoticons] of Object.entries(EMOTICONS)) {
    const entry = entries.find((candidate) => normalizeEmoji(candidate.emoji) === normalizeEmoji(emoji))
    if (!entry) throw new Error(`EMOTICONS names ${emoji}, which Emoji ${EXPECTED_EMOJI_VERSION} does not list`)
    entry.emoticons = emoticons
  }

  const nameless = entries.filter((entry) => entry.shortcodes.length === 0)
  if (nameless.length > 0) {
    throw new Error(
      `${nameless.length} emoji ended with no shortcode and would be unreachable: ` +
        nameless.map((entry) => entry.emoji).join(" ")
    )
  }

  const byEmoji = new Map(entries.map((entry) => [normalizeEmoji(entry.emoji), entry]))
  const movedPrimaries = existing.emojis.filter(
    (entry) => byEmoji.get(normalizeEmoji(entry.emoji))?.shortcodes[0] !== entry.shortcodes[0]
  )
  if (movedPrimaries.length > 0) {
    throw new Error(
      `${movedPrimaries.length} emoji would change their persisted primary shortcode: ` +
        movedPrimaries
          .map(
            (entry) =>
              `${entry.emoji} :${entry.shortcodes[0]}: -> ${byEmoji.get(normalizeEmoji(entry.emoji))?.shortcodes[0]}`
          )
          .join(", ")
    )
  }

  const prettier = await import("prettier")
  const config = await prettier.resolveConfig(dataPath)
  writeFileSync(dataPath, await prettier.format(JSON.stringify({ emojis: entries }), { ...config, filepath: dataPath }))
  writeFileSync(artStemsPath, await prettier.format(JSON.stringify(artStems), { ...config, filepath: artStemsPath }))

  console.log(`Wrote ${entries.length} emojis (${added.length} new), ${keywordCount} keywords`)
  console.log(`Wrote ${artStems.length} emoji art stems`)
  console.log(`Claimed ${Object.values(claimed).reduce((sum, n) => sum + n, 0)} shortcodes`, claimed)
  console.log(`${contested.length} shortcodes were already claimed and dropped`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})

import type { WorkSchedule } from "./work-schedule"
import type { StatusPreset } from "./user-status"
import { DEFAULT_BOARD_LENS, type BoardLens } from "./constants"

// Workspace-scoped preferences that sync across devices.

export const THEME_OPTIONS = ["light", "dark", "system"] as const
export type Theme = (typeof THEME_OPTIONS)[number]

export const Themes = {
  LIGHT: "light",
  DARK: "dark",
  SYSTEM: "system",
} as const satisfies Record<string, Theme>

export const MESSAGE_DISPLAY_OPTIONS = ["compact", "comfortable"] as const
export type MessageDisplay = (typeof MESSAGE_DISPLAY_OPTIONS)[number]

export const MessageDisplays = {
  COMPACT: "compact",
  COMFORTABLE: "comfortable",
} as const satisfies Record<string, MessageDisplay>

// Date format (user chooses format independently of language)
export const DATE_FORMAT_OPTIONS = ["YYYY-MM-DD", "DD/MM/YYYY", "MM/DD/YYYY"] as const
export type DateFormat = (typeof DATE_FORMAT_OPTIONS)[number]

export const DateFormats = {
  ISO: "YYYY-MM-DD",
  EU: "DD/MM/YYYY",
  US: "MM/DD/YYYY",
} as const satisfies Record<string, DateFormat>

export const TIME_FORMAT_OPTIONS = ["24h", "12h"] as const
export type TimeFormat = (typeof TIME_FORMAT_OPTIONS)[number]

export const TimeFormats = {
  H24: "24h",
  H12: "12h",
} as const satisfies Record<string, TimeFormat>

// Notification level (user-level global preference, distinct from per-stream NotificationLevel)
export const PREF_NOTIFICATION_LEVEL_OPTIONS = ["all", "mentions", "none"] as const
export type PrefNotificationLevel = (typeof PREF_NOTIFICATION_LEVEL_OPTIONS)[number]

export const PrefNotificationLevels = {
  ALL: "all",
  MENTIONS: "mentions",
  NONE: "none",
} as const satisfies Record<string, PrefNotificationLevel>

export const FONT_SIZE_OPTIONS = ["small", "medium", "large"] as const
export type FontSize = (typeof FONT_SIZE_OPTIONS)[number]

export const FontSizes = {
  SMALL: "small",
  MEDIUM: "medium",
  LARGE: "large",
} as const satisfies Record<string, FontSize>

export const FONT_FAMILY_OPTIONS = ["system", "monospace", "dyslexic"] as const
export type FontFamily = (typeof FONT_FAMILY_OPTIONS)[number]

export const FontFamilies = {
  SYSTEM: "system",
  MONOSPACE: "monospace",
  DYSLEXIC: "dyslexic",
} as const satisfies Record<string, FontFamily>

// Link preview default display mode
export const LINK_PREVIEW_DEFAULT_OPTIONS = ["open", "collapsed"] as const
export type LinkPreviewDefault = (typeof LINK_PREVIEW_DEFAULT_OPTIONS)[number]

export const LinkPreviewDefaults = {
  OPEN: "open",
  COLLAPSED: "collapsed",
} as const satisfies Record<string, LinkPreviewDefault>

export const LINK_PREVIEW_CATEGORIES = ["image", "video", "github", "linear", "website", "pdf"] as const
export type LinkPreviewCategory = (typeof LINK_PREVIEW_CATEGORIES)[number]
export type LinkPreviewLimit = number | "all"
export type LinkPreviewTypeOverrides = Partial<Record<LinkPreviewCategory, LinkPreviewLimit>>
export const DEFAULT_LINK_PREVIEW_OPEN_COUNT = 3

// Message send mode - how Enter key behaves in composer
export const MESSAGE_SEND_MODE_OPTIONS = ["enter", "cmdEnter"] as const
export type MessageSendMode = (typeof MESSAGE_SEND_MODE_OPTIONS)[number]

export const MessageSendModes = {
  ENTER: "enter",
  CMD_ENTER: "cmdEnter",
} as const satisfies Record<string, MessageSendMode>

// Which end of the composer's action row holds Send and its neighboring
// controls. "right" is the conventional layout; "left" mirrors the row so Send
// falls inside a left thumb's arc instead of the opposite corner.
export const COMPOSER_ACTION_SIDE_OPTIONS = ["right", "left"] as const
export type ComposerActionSide = (typeof COMPOSER_ACTION_SIDE_OPTIONS)[number]

export const ComposerActionSides = {
  RIGHT: "right",
  LEFT: "left",
} as const satisfies Record<string, ComposerActionSide>

// Where a stream opens when there are unread messages. "latest" (default)
// lands at the newest message with an "N new messages" affordance pointing up
// at the unread marker; "marker" (Discord-style) lands on the first unread
// with a jump-to-latest affordance pointing down.
export const UNREAD_OPEN_POSITION_OPTIONS = ["latest", "marker"] as const
export type UnreadOpenPosition = (typeof UNREAD_OPEN_POSITION_OPTIONS)[number]

export const UnreadOpenPositions = {
  LATEST: "latest",
  MARKER: "marker",
} as const satisfies Record<string, UnreadOpenPosition>

// Sidebar Inbox clear mode: which actions release a stream's hold.
// "interaction" (default): reads hold as in "manual", but the user's own
// message send or reaction in the stream also clears the hold — a send also
// advances the read to latest (so the stream leaves the Inbox outright); a
// reaction clears the hold only, leaving a still-unread stream in the Inbox.
// "manual": reads hold; only the explicit clear route unpins.
// "read": reads never hold — the Inbox is unread streams only.
export const INBOX_CLEAR_MODE_OPTIONS = ["interaction", "manual", "read"] as const
export type InboxClearMode = (typeof INBOX_CLEAR_MODE_OPTIONS)[number]

export const InboxClearModes = {
  INTERACTION: "interaction",
  MANUAL: "manual",
  READ: "read",
} as const satisfies Record<string, InboxClearMode>

// Buttons on a push notification. Chrome caps a notification at two action
// buttons, so the user fills up to two ordered slots from these.
export const PUSH_ACTION_OPTIONS = ["mark_read", "remind", "react"] as const
export type PushAction = (typeof PUSH_ACTION_OPTIONS)[number]

export const PushActions = {
  MARK_READ: "mark_read",
  REMIND: "remind",
  REACT: "react",
} as const satisfies Record<string, PushAction>

export const PUSH_ACTIONS_MAX = 2
export const DEFAULT_PUSH_ACTIONS: readonly PushAction[] = ["mark_read", "remind"]
export const DEFAULT_PUSH_REMINDER_MINUTES = 5
export const PUSH_REMINDER_MINUTES_MIN = 1
/** One week, the longest reminder the saved view offers. */
export const PUSH_REMINDER_MINUTES_MAX = 7 * 24 * 60
export const DEFAULT_PUSH_QUICK_REACTION = "👍"

// Label-remove-on-move behavior — when a labeled stream is dragged out of its
// label section in the sidebar (into a custom section or a different label),
// whether to also strip the label it was sitting under. "ask" prompts each time
// (with a remember-my-choice option that flips this preference to always/never).
export const LABEL_REMOVE_ON_MOVE_OPTIONS = ["ask", "always", "never"] as const
export type LabelRemoveOnMove = (typeof LABEL_REMOVE_ON_MOVE_OPTIONS)[number]

export const LabelRemoveOnMoveOptions = {
  ASK: "ask",
  ALWAYS: "always",
  NEVER: "never",
} as const satisfies Record<string, LabelRemoveOnMove>

export const ANALYTICS_CONSENT_OPTIONS = ["unset", "granted", "denied"] as const
export type AnalyticsConsent = (typeof ANALYTICS_CONSENT_OPTIONS)[number]
/** The override key analytics consent is stored under; only this value grants it. */
export const ANALYTICS_CONSENT_KEY = "analyticsConsent" satisfies keyof UserPreferences
export const ANALYTICS_CONSENT_GRANTED = "granted" satisfies AnalyticsConsent
/** The override key that turns off storing the user's device for agents, when set to false. */
export const SHARE_DEVICE_KEY = "shareDeviceWithAgents" satisfies keyof UserPreferences

// Code block collapse threshold - line count above which blocks start collapsed.
// Blocks with fewer lines render expanded by default. A user can always toggle
// an individual block; this preference only controls the initial state.
export const CODE_BLOCK_COLLAPSE_THRESHOLD_MIN = 0
export const CODE_BLOCK_COLLAPSE_THRESHOLD_MAX = 500
export const DEFAULT_CODE_BLOCK_COLLAPSE_THRESHOLD = 10

// Blockquote collapse threshold - line count above which block quotes (and
// quote-reply attributions) start collapsed. Same semantics as the code-block
// threshold, but measured in rendered text lines of the quoted content.
export const BLOCKQUOTE_COLLAPSE_THRESHOLD_MIN = 0
export const BLOCKQUOTE_COLLAPSE_THRESHOLD_MAX = 500
export const DEFAULT_BLOCKQUOTE_COLLAPSE_THRESHOLD = 6

export const JUMBO_EMOJI_MAX_MIN = 1
export const JUMBO_EMOJI_MAX_MAX = 50
const DEFAULT_JUMBO_EMOJI_MAX = 23

// Code block line wrapping: scroll long lines horizontally (the historical
// behavior) or wrap them. Per-language overrides are keyed by registry id
// (`CODE_LANGUAGES`) and win over the global choice.
export const CODE_BLOCK_WRAP_OPTIONS = ["scroll", "wrap"] as const
export type CodeBlockWrap = (typeof CODE_BLOCK_WRAP_OPTIONS)[number]
export const DEFAULT_CODE_BLOCK_WRAP: CodeBlockWrap = "scroll"

// Stream-description collapse threshold - rendered line count above which a
// "set the description" timeline event starts collapsed behind a Show more/less
// toggle. Same line-count semantics as the code/quote thresholds; not yet a
// user preference (no slider), so a single default rather than a stored value.
export const DEFAULT_DESCRIPTION_COLLAPSE_THRESHOLD = 8

// Message body collapse is opt-in. When enabled, messages taller than
// MESSAGE_COLLAPSE_AT_HEIGHT collapse to MESSAGE_COLLAPSE_TO_HEIGHT; a
// per-message toggle always overrides the automatic initial state.
export const MESSAGE_COLLAPSE_AT_HEIGHT_MIN = 120
export const MESSAGE_COLLAPSE_AT_HEIGHT_MAX = 4000
export const DEFAULT_MESSAGE_COLLAPSE_AT_HEIGHT = 420
export const MESSAGE_COLLAPSE_TO_HEIGHT_MIN = 80
export const MESSAGE_COLLAPSE_TO_HEIGHT_MAX = 2000
export const DEFAULT_MESSAGE_COLLAPSE_TO_HEIGHT = 240
// Legacy line-count threshold kept on the wire so older stored overrides and
// clients don't fail while the UI uses the height-based settings above.
export const MESSAGE_COLLAPSE_THRESHOLD_MIN = 0
export const MESSAGE_COLLAPSE_THRESHOLD_MAX = 500
export const DEFAULT_MESSAGE_COLLAPSE_THRESHOLD = 16

// Board-card collapse is opt-in. When enabled, cards taller than
// BOARD_CARD_COLLAPSE_AT_HEIGHT collapse to BOARD_CARD_COLLAPSE_TO_HEIGHT; a
// per-card toggle always overrides the automatic initial state.
export const BOARD_CARD_COLLAPSE_AT_HEIGHT_MIN = 120
export const BOARD_CARD_COLLAPSE_AT_HEIGHT_MAX = 4000
export const DEFAULT_BOARD_CARD_COLLAPSE_AT_HEIGHT = 600
export const BOARD_CARD_COLLAPSE_TO_HEIGHT_MIN = 120
export const BOARD_CARD_COLLAPSE_TO_HEIGHT_MAX = 2000
export const DEFAULT_BOARD_CARD_COLLAPSE_TO_HEIGHT = 320
// Legacy threshold retained on the wire for older clients.
export const BOARD_CARD_COLLAPSE_THRESHOLD_MIN = 0
export const BOARD_CARD_COLLAPSE_THRESHOLD_MAX = 4000
export const DEFAULT_BOARD_CARD_COLLAPSE_THRESHOLD = DEFAULT_BOARD_CARD_COLLAPSE_AT_HEIGHT

// Board ledger: how a board card splits between fully rendered newest messages
// and the compact ledger rows above them.
export const BOARD_FULL_TAIL_COUNT_MIN = 0
export const BOARD_FULL_TAIL_COUNT_MAX = 10
export const DEFAULT_BOARD_FULL_TAIL_COUNT = 1
export const BOARD_LEDGER_ROWS_MIN = 5
export const BOARD_LEDGER_ROWS_MAX = 100
export const DEFAULT_BOARD_LEDGER_ROWS = 15
export const BOARD_LEAD_LINE_LENGTH_MIN = 40
export const BOARD_LEAD_LINE_LENGTH_MAX = 300
export const DEFAULT_BOARD_LEAD_LINE_LENGTH = 110

// What the mass badge on a collapsed ledger head row reports:
//   - "count" → how many messages are unread
//   - "off"   → no badge
export const BOARD_MASS_BADGE_MODES = ["count", "off"] as const
export type BoardMassBadge = (typeof BOARD_MASS_BADGE_MODES)[number]
export const DEFAULT_BOARD_MASS_BADGE: BoardMassBadge = "count"

/**
 * A stored badge mode as one of the modes that still exist. Rows persisted
 * before the reading-time mode was dropped still hold `"count-minutes"`, and a
 * preferences row is never rewritten on read, so every read site normalizes.
 */
export function normalizeBoardMassBadge(value: string | null | undefined): BoardMassBadge {
  return (BOARD_MASS_BADGE_MODES as readonly string[]).includes(value ?? "")
    ? (value as BoardMassBadge)
    : DEFAULT_BOARD_MASS_BADGE
}

// Voice polish level: how aggressively the polish model rewrites a finalized
// dictation transcript. The id flows through the wire format and is mirrored
// by the backend prompt builder.
//   - "none"        → polish disabled; raw text commits straight to the editor
//   - "minor"       → punctuation, capitalization, restored apostrophes; preserves
//                     filler ("uh", "um") and never collapses self-corrections
//   - "opinionated" → drops filler, applies "no sorry X" corrections, formats
//                     lists, expands ":blush:"-style emoji shortcodes
export const VOICE_POLISH_LEVEL_OPTIONS = ["none", "minor", "opinionated"] as const
export type VoicePolishLevel = (typeof VOICE_POLISH_LEVEL_OPTIONS)[number]

export const VoicePolishLevels = {
  NONE: "none",
  MINOR: "minor",
  OPINIONATED: "opinionated",
} as const satisfies Record<string, VoicePolishLevel>

// Voice steering words: custom spellings (product names, people, domain jargon)
// the dictation pipeline is biased toward so they aren't mis-transcribed — e.g.
// the speaker's "Threa" coming back as "Freya". These are the user's own
// additions; the backend always prepends a small baked-in set (the product's own
// names) on top, so an empty list still corrects the product vocabulary.
// Bounds are shared by the settings UI and the backend validator. The per-term
// cap is loose enough for short phrases; the tighter realtime provider limits
// (ElevenLabs caps each keyterm at 20 chars) are enforced per-provider, not here.
export const VOICE_STEERING_WORDS_MAX = 50
export const VOICE_STEERING_WORD_MAX_LENGTH = 48

// Product proper nouns the dictation pipeline always biases toward, prepended to
// every user's own steering words server-side. These are names STT reliably
// botches ("Threa" → "Freya"); baking them in makes the correction work for
// everyone with zero setup. Shared so the settings UI can show them as
// always-on without duplicating the list (INV-33).
export const VOICE_STEERING_BASE_TERMS = ["Threa", "Ariadne"] as const

// Voice transcription model picker options. The id is the registry id the
// backend validates at session-open time. `null` means "use the server default"
// (currently ElevenLabs Scribe v2 Realtime); the option list itself stays in
// sync with what the backend's voice-transcription registry actually offers.
export interface VoiceTranscriptionModelOption {
  id: string
  name: string
  description: string
}

export const VOICE_TRANSCRIPTION_MODELS: readonly VoiceTranscriptionModelOption[] = [
  {
    id: "elevenlabs:scribe-v2-realtime",
    name: "ElevenLabs Scribe v2",
    description: "Multilingual auto-detect. Higher accuracy across languages.",
  },
  {
    id: "deepgram:nova-3",
    name: "Deepgram Nova-3",
    description: "Multilingual auto-detect. Lower latency.",
  },
] as const

/**
 * Pages of the one settings window, in nav order: the viewer's own settings,
 * then the workspace's shared ones. `?settings=<page>` opens a page.
 */
export const SETTINGS_TABS = [
  "profile",
  "notifications",
  "appearance",
  "messages",
  "inbox",
  "keyboard",
  "datetime",
  "ai",
  "voice",
  "privacy",
  "developer",
  "early-access",
  "members",
  "workspace",
  "workspace-defaults",
  "workspace-emoji",
  "workspace-ai",
  "integrations",
  "bots",
] as const
export type SettingsTab = (typeof SETTINGS_TABS)[number]

/**
 * Accessibility preferences stored as JSONB
 */
export interface AccessibilityPreferences {
  reducedMotion: boolean
  highContrast: boolean
  fontSize: FontSize
  fontFamily: FontFamily
  composerActionSide: ComposerActionSide
}

/**
 * Default accessibility preferences
 */
export const DEFAULT_ACCESSIBILITY: AccessibilityPreferences = {
  reducedMotion: false,
  highContrast: false,
  fontSize: "medium",
  fontFamily: "system",
  composerActionSide: "right",
}

/**
 * Keyboard shortcuts stored as JSONB
 * Maps action IDs to key bindings (e.g., "openQuickSwitcher": "mod+k")
 */
export interface KeyboardShortcuts {
  [actionId: string]: string
}

/**
 * Full user preferences domain type (wire format)
 */
export interface UserPreferences {
  workspaceId: string
  userId: string
  theme: Theme
  messageDisplay: MessageDisplay
  dateFormat: DateFormat
  timeFormat: TimeFormat
  timezone: string
  language: string
  notificationLevel: PrefNotificationLevel
  sidebarCollapsed: boolean
  messageSendMode: MessageSendMode
  /** Whether files picked on mobile are also inserted into the message body at the caret. */
  mobileInlineAttachments: boolean
  /** Whether a typed emoticon (`:)`) becomes its emoji once the word is finished. */
  convertEmoticons: boolean
  linkPreviewDefault: LinkPreviewDefault
  linkPreviewOpenCount: LinkPreviewLimit
  linkPreviewTypeOverrides: LinkPreviewTypeOverrides
  /**
   * What dragging a labeled stream out of its sidebar label section does to that
   * label. "ask" prompts each time; "always"/"never" act without prompting.
   */
  labelRemoveOnMove: LabelRemoveOnMove
  /**
   * Where a stream with unread messages opens: at the newest message
   * ("latest", the default) or at the first unread ("marker", Discord-style).
   */
  unreadOpenPosition: UnreadOpenPosition
  /** Which actions release a stream's sidebar Inbox hold. */
  inboxClearMode: InboxClearMode
  /** Ordered push notification buttons, at most PUSH_ACTIONS_MAX, no repeats. */
  pushActions: PushAction[]
  /** How far ahead the "Remind me" push button schedules the saved reminder. */
  pushReminderMinutes: number
  /** Emoji (character or `:shortcode:`) the quick-reaction push button sends. */
  pushQuickReaction: string
  /** Suppress push notifications while the user is outside their effective working hours. */
  quietOutsideWorkingHours: boolean
  scratchpadCustomPrompt: string | null
  /** Whether long code blocks start collapsed at all; the threshold applies only when on. */
  codeBlockCollapseEnabled: boolean
  codeBlockCollapseThreshold: number
  /** Whether long quotes start collapsed at all; the threshold applies only when on. */
  blockquoteCollapseEnabled: boolean
  blockquoteCollapseThreshold: number
  /** Whether messages made only of emoji render them large; the max applies only when on. */
  jumboEmojiEnabled: boolean
  /** Most emoji a message can hold and still render large. */
  jumboEmojiMax: number
  codeBlockWrap: CodeBlockWrap
  codeBlockWrapOverrides: Record<string, CodeBlockWrap>
  /** Whether long message bodies start collapsed automatically. */
  messageCollapseEnabled: boolean
  /** Rendered message-body height (px) above which the fold control appears. */
  messageCollapseAtHeight: number
  /** Max visible message-body height (px) while collapsed. */
  messageCollapseToHeight: number
  /** Legacy line-count setting retained for older clients. */
  messageCollapseThreshold: number
  /** Whether tall board cards start collapsed automatically. */
  boardCardCollapseEnabled: boolean
  /** Rendered card-body height (px) above which the fold control appears. */
  boardCardCollapseAtHeight: number
  /** Max visible card-body height (px) while collapsed. */
  boardCardCollapseToHeight: number
  /** Legacy height setting retained for older clients. */
  boardCardCollapseThreshold: number
  /** How many newest messages a board card renders in full. */
  boardFullTailCount: number
  /** Ledger rows shown on a board card before the head row takes over. */
  boardLedgerRows: number
  /** Lead-line truncation length (characters) for a ledger row. */
  boardLeadLineLength: number
  /** What the ledger head row's mass badge reports. */
  boardMassBadge: BoardMassBadge
  /**
   * The lens the board lands on when the URL names no lens segment (bare
   * `/board`). Defaults to `all`. This only picks the home; every lens still has
   * its own URL, and `all` stays the surfacing baseline a fresh post returns to.
   */
  boardDefaultLens: BoardLens
  /**
   * A saved board view (by id) that overrides `boardDefaultLens` as the landing:
   * the bare `/board` bounces to this view's filtered URL. `null` means land on
   * `boardDefaultLens`. A deleted/unresolved id falls back to `boardDefaultLens`,
   * so a stale pointer degrades quietly instead of dead-ending.
   */
  boardDefaultViewId: string | null
  /**
   * Preferred voice dictation model id (e.g. "elevenlabs:scribe-v2-realtime",
   * "deepgram:nova-3"). When null, the backend falls back to the configured
   * default. The string is validated server-side against the model registry.
   */
  voiceTranscriptionModel: string | null
  /**
   * How aggressively dictated transcripts are rewritten by the polish model.
   * Defaults to "opinionated" so dictation lands clean by default. The session
   * UI exposes a "Show original" toggle so the user can compare or revert
   * per take.
   */
  voicePolishLevel: VoicePolishLevel
  /**
   * Custom spellings the dictation pipeline biases toward (product names, people,
   * domain jargon). Merged with a baked-in set server-side, so `[]` still
   * corrects the product's own vocabulary.
   */
  voiceSteeringWords: string[]
  keyboardShortcuts: KeyboardShortcuts
  accessibility: AccessibilityPreferences
  /**
   * The user's personal working week + working hours. `null` means "inherit the
   * workspace default" — only a user who deliberately diverges from the
   * workspace stores an override. Resolve the effective schedule with
   * user.workSchedule ?? workspaceSettings.defaultWorkSchedule ?? DEFAULT_WORK_SCHEDULE.
   */
  workSchedule: WorkSchedule | null
  /**
   * The user's personal default companion persona for scratchpads with no
   * explicit persona pick. `null` means "inherit the workspace default" — only a
   * user who deliberately diverges from the workspace stores an override. Resolve
   * the effective default with
   * user.defaultCompanionPersonaId ?? workspaceSettings.defaultCompanionPersonaId
   * ?? built-in Ariadne; each tier degrades to the next when its id is missing,
   * archived, or not active in the workspace.
   */
  defaultCompanionPersonaId: string | null
  /**
   * The user's personal narrowing of the workspace's delegable model set. A
   * SUBSET, never an extension: empty (the default) means "whatever the
   * workspace allows", and a non-empty list is intersected with the workspace
   * set, so a user can decline an expensive model but never buy one the
   * workspace withheld. Resolved by `resolveSubagentModels`.
   */
  subagentModels: string[]
  /**
   * The user's personal status presets, additive to the workspace/system
   * defaults shown in the status picker. Empty by default.
   */
  statusPresets: StatusPreset[]
  /**
   * Whether the user dismissed the sidebar "Getting started" checklist. The
   * checklist also disappears on its own once every task derives as done;
   * this flag only records an explicit dismissal so it stays gone across
   * devices.
   */
  gettingStartedDismissed: boolean
  /**
   * The user's consent to upload client performance captures. Off unless the
   * user turns it on; the upload endpoint re-checks it.
   */
  performanceDiagnosticsOptIn: boolean
  /**
   * The user's answer to the analytics consent banner. "unset" means never
   * asked, so the banner shows; "granted"/"denied" means answered, and the
   * client inits PostHog only after "granted".
   */
  analyticsConsent: AnalyticsConsent
  /**
   * The user's consent to record replays of their own session. Requires
   * `analyticsConsent === "granted"` as well: the client only ever starts a
   * recording on a PostHog instance that consent already brought up.
   */
  sessionReplayOptIn: boolean
  /**
   * Whether agents may know which layout, OS and install state the user's
   * current device has, and which docs they have open. On by default; turning
   * it off stops the client reporting it and deletes the stored value.
   */
  shareDeviceWithAgents: boolean
  createdAt: string
  updatedAt: string
}

/**
 * Default user preferences (matches database defaults)
 */
export const DEFAULT_USER_PREFERENCES: Omit<UserPreferences, "workspaceId" | "userId" | "createdAt" | "updatedAt"> = {
  theme: "system",
  messageDisplay: "comfortable",
  dateFormat: "YYYY-MM-DD",
  timeFormat: "24h",
  timezone: "UTC",
  language: "en",
  notificationLevel: "all",
  sidebarCollapsed: false,
  messageSendMode: "enter",
  mobileInlineAttachments: true,
  convertEmoticons: true,
  linkPreviewDefault: "open",
  linkPreviewOpenCount: DEFAULT_LINK_PREVIEW_OPEN_COUNT,
  linkPreviewTypeOverrides: {},
  labelRemoveOnMove: "ask",
  unreadOpenPosition: "latest",
  inboxClearMode: "interaction",
  pushActions: [...DEFAULT_PUSH_ACTIONS],
  pushReminderMinutes: DEFAULT_PUSH_REMINDER_MINUTES,
  pushQuickReaction: DEFAULT_PUSH_QUICK_REACTION,
  quietOutsideWorkingHours: false,
  scratchpadCustomPrompt: null,
  codeBlockCollapseEnabled: true,
  codeBlockCollapseThreshold: DEFAULT_CODE_BLOCK_COLLAPSE_THRESHOLD,
  blockquoteCollapseEnabled: true,
  blockquoteCollapseThreshold: DEFAULT_BLOCKQUOTE_COLLAPSE_THRESHOLD,
  jumboEmojiEnabled: true,
  jumboEmojiMax: DEFAULT_JUMBO_EMOJI_MAX,
  codeBlockWrap: DEFAULT_CODE_BLOCK_WRAP,
  codeBlockWrapOverrides: {},
  messageCollapseEnabled: false,
  messageCollapseAtHeight: DEFAULT_MESSAGE_COLLAPSE_AT_HEIGHT,
  messageCollapseToHeight: DEFAULT_MESSAGE_COLLAPSE_TO_HEIGHT,
  messageCollapseThreshold: DEFAULT_MESSAGE_COLLAPSE_THRESHOLD,
  boardCardCollapseEnabled: false,
  boardCardCollapseAtHeight: DEFAULT_BOARD_CARD_COLLAPSE_AT_HEIGHT,
  boardCardCollapseToHeight: DEFAULT_BOARD_CARD_COLLAPSE_TO_HEIGHT,
  boardCardCollapseThreshold: DEFAULT_BOARD_CARD_COLLAPSE_THRESHOLD,
  boardFullTailCount: DEFAULT_BOARD_FULL_TAIL_COUNT,
  boardLedgerRows: DEFAULT_BOARD_LEDGER_ROWS,
  boardLeadLineLength: DEFAULT_BOARD_LEAD_LINE_LENGTH,
  boardMassBadge: DEFAULT_BOARD_MASS_BADGE,
  boardDefaultLens: DEFAULT_BOARD_LENS,
  boardDefaultViewId: null,
  voiceTranscriptionModel: null,
  voicePolishLevel: "opinionated",
  voiceSteeringWords: [],
  keyboardShortcuts: {},
  accessibility: DEFAULT_ACCESSIBILITY,
  workSchedule: null,
  defaultCompanionPersonaId: null,
  subagentModels: [],
  statusPresets: [],
  gettingStartedDismissed: false,
  performanceDiagnosticsOptIn: false,
  analyticsConsent: "unset",
  sessionReplayOptIn: false,
  shareDeviceWithAgents: true,
}

/**
 * Input for updating user preferences (all fields optional for partial updates)
 */
export interface UpdateUserPreferencesInput {
  theme?: Theme
  messageDisplay?: MessageDisplay
  dateFormat?: DateFormat
  timeFormat?: TimeFormat
  timezone?: string
  language?: string
  notificationLevel?: PrefNotificationLevel
  sidebarCollapsed?: boolean
  messageSendMode?: MessageSendMode
  mobileInlineAttachments?: boolean
  convertEmoticons?: boolean
  linkPreviewDefault?: LinkPreviewDefault
  linkPreviewOpenCount?: LinkPreviewLimit
  linkPreviewTypeOverrides?: LinkPreviewTypeOverrides
  labelRemoveOnMove?: LabelRemoveOnMove
  unreadOpenPosition?: UnreadOpenPosition
  inboxClearMode?: InboxClearMode
  pushActions?: PushAction[]
  pushReminderMinutes?: number
  pushQuickReaction?: string
  quietOutsideWorkingHours?: boolean
  scratchpadCustomPrompt?: string | null
  codeBlockCollapseEnabled?: boolean
  codeBlockCollapseThreshold?: number
  blockquoteCollapseEnabled?: boolean
  blockquoteCollapseThreshold?: number
  jumboEmojiEnabled?: boolean
  jumboEmojiMax?: number
  codeBlockWrap?: CodeBlockWrap
  codeBlockWrapOverrides?: Record<string, CodeBlockWrap>
  messageCollapseEnabled?: boolean
  messageCollapseAtHeight?: number
  messageCollapseToHeight?: number
  messageCollapseThreshold?: number
  boardCardCollapseEnabled?: boolean
  boardCardCollapseAtHeight?: number
  boardCardCollapseToHeight?: number
  boardCardCollapseThreshold?: number
  boardFullTailCount?: number
  boardLedgerRows?: number
  boardLeadLineLength?: number
  boardMassBadge?: BoardMassBadge
  boardDefaultLens?: BoardLens
  boardDefaultViewId?: string | null
  voiceTranscriptionModel?: string | null
  voicePolishLevel?: VoicePolishLevel
  voiceSteeringWords?: string[]
  keyboardShortcuts?: KeyboardShortcuts
  accessibility?: Partial<AccessibilityPreferences>
  workSchedule?: WorkSchedule | null
  defaultCompanionPersonaId?: string | null
  subagentModels?: string[]
  statusPresets?: StatusPreset[]
  gettingStartedDismissed?: boolean
  performanceDiagnosticsOptIn?: boolean
  analyticsConsent?: AnalyticsConsent
  sessionReplayOptIn?: boolean
  shareDeviceWithAgents?: boolean
}

/**
 * A single preference override stored in the database.
 * Only non-default values are stored.
 */
export interface PreferenceOverride {
  workspaceId: string
  userId: string
  key: string
  value: unknown
  createdAt: string
  updatedAt: string
}

/**
 * Valid top-level preference keys that can be overridden.
 */
export type PreferenceKey = keyof Omit<UserPreferences, "workspaceId" | "userId" | "createdAt" | "updatedAt">

/**
 * Valid nested preference keys (dot notation).
 * e.g., "accessibility.fontSize", "accessibility.reducedMotion"
 */
export type NestedPreferenceKey =
  | PreferenceKey
  | `accessibility.${keyof AccessibilityPreferences}`
  | `keyboardShortcuts.${string}`

/**
 * The preferences an agent may change on the user's behalf.
 *
 * A deliberate allowlist, not "everything the settings page can edit". Three
 * things are held back for reasons that are not about caution in general:
 *
 * - `scratchpadCustomPrompt` is the agent's own standing instructions, and
 *   `defaultCompanionPersonaId` picks which agent runs. A tool that rewrites
 *   its own prompt or swaps itself out is a different risk class from one that
 *   changes a date format, and neither is something a user asks for in passing.
 * - `keyboardShortcuts`, `statusPresets`, `voice*`, `board*`, and the collapse
 *   thresholds are high-arity structured state with no natural-language demand
 *   behind them yet.
 * - `sidebarCollapsed` and `gettingStartedDismissed` are UI state the user
 *   changes by using the UI.
 *
 * `satisfies` over `UpdateUserPreferencesInput` keys, so a new preference does
 * not silently inherit agent write access — it is simply absent until someone
 * adds it here on purpose.
 */
export const AGENT_SETTABLE_PREFERENCE_KEYS = [
  "theme",
  "messageDisplay",
  "dateFormat",
  "timeFormat",
  "timezone",
  "language",
  "notificationLevel",
  "unreadOpenPosition",
  "workSchedule",
] as const satisfies readonly (keyof UpdateUserPreferencesInput)[]

export type AgentSettablePreferenceKey = (typeof AGENT_SETTABLE_PREFERENCE_KEYS)[number]

export type AgentSettablePreferences = Pick<UpdateUserPreferencesInput, AgentSettablePreferenceKey>

/** Resolved wrap mode for one block: the language override, else the global choice. */
export function resolveCodeBlockWrap(
  prefs: Partial<Pick<UserPreferences, "codeBlockWrap" | "codeBlockWrapOverrides">>,
  languageId: string
): CodeBlockWrap {
  return prefs.codeBlockWrapOverrides?.[languageId] ?? prefs.codeBlockWrap ?? DEFAULT_CODE_BLOCK_WRAP
}

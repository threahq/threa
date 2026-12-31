import type { WorkSchedule } from "./work-schedule"
import type { StatusPreset } from "./user-status"
import { DEFAULT_BOARD_LENS, type BoardLens } from "./constants"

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

export const MESSAGE_SEND_MODE_OPTIONS = ["enter", "cmdEnter"] as const
export type MessageSendMode = (typeof MESSAGE_SEND_MODE_OPTIONS)[number]

export const MessageSendModes = {
  ENTER: "enter",
  CMD_ENTER: "cmdEnter",
} as const satisfies Record<string, MessageSendMode>

export const BLOCK_EXIT_MODE_OPTIONS = ["doubleEnter", "tripleEnter"] as const
export type BlockExitMode = (typeof BLOCK_EXIT_MODE_OPTIONS)[number]

export const COMPOSER_ACTION_SIDE_OPTIONS = ["right", "left"] as const
export type ComposerActionSide = (typeof COMPOSER_ACTION_SIDE_OPTIONS)[number]

export const ComposerActionSides = {
  RIGHT: "right",
  LEFT: "left",
} as const satisfies Record<string, ComposerActionSide>

export const UNREAD_OPEN_POSITION_OPTIONS = ["latest", "marker"] as const
export type UnreadOpenPosition = (typeof UNREAD_OPEN_POSITION_OPTIONS)[number]

export const UnreadOpenPositions = {
  LATEST: "latest",
  MARKER: "marker",
} as const satisfies Record<string, UnreadOpenPosition>

export const INBOX_CLEAR_MODE_OPTIONS = ["interaction", "manual", "read"] as const
export type InboxClearMode = (typeof INBOX_CLEAR_MODE_OPTIONS)[number]

export const InboxClearModes = {
  INTERACTION: "interaction",
  MANUAL: "manual",
  READ: "read",
} as const satisfies Record<string, InboxClearMode>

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
export const PUSH_REMINDER_MINUTES_MAX = 7 * 24 * 60
export const DEFAULT_PUSH_QUICK_REACTION = "👍"

export const LABEL_REMOVE_ON_MOVE_OPTIONS = ["ask", "always", "never"] as const
export type LabelRemoveOnMove = (typeof LABEL_REMOVE_ON_MOVE_OPTIONS)[number]

export const LabelRemoveOnMoveOptions = {
  ASK: "ask",
  ALWAYS: "always",
  NEVER: "never",
} as const satisfies Record<string, LabelRemoveOnMove>

export const ANALYTICS_CONSENT_OPTIONS = ["unset", "granted", "denied"] as const
export type AnalyticsConsent = (typeof ANALYTICS_CONSENT_OPTIONS)[number]
export const ANALYTICS_CONSENT_KEY = "analyticsConsent" satisfies keyof UserPreferences
export const ANALYTICS_CONSENT_GRANTED = "granted" satisfies AnalyticsConsent
export const SHARE_DEVICE_KEY = "shareDeviceWithAgents" satisfies keyof UserPreferences

export const CODE_BLOCK_COLLAPSE_THRESHOLD_MIN = 0
export const CODE_BLOCK_COLLAPSE_THRESHOLD_MAX = 500
export const DEFAULT_CODE_BLOCK_COLLAPSE_THRESHOLD = 10

export const BLOCKQUOTE_COLLAPSE_THRESHOLD_MIN = 0
export const BLOCKQUOTE_COLLAPSE_THRESHOLD_MAX = 500
export const DEFAULT_BLOCKQUOTE_COLLAPSE_THRESHOLD = 6

export const JUMBO_EMOJI_MAX_MIN = 1
export const JUMBO_EMOJI_MAX_MAX = 50
const DEFAULT_JUMBO_EMOJI_MAX = 23

export const CODE_BLOCK_WRAP_OPTIONS = ["scroll", "wrap"] as const
export type CodeBlockWrap = (typeof CODE_BLOCK_WRAP_OPTIONS)[number]
export const DEFAULT_CODE_BLOCK_WRAP: CodeBlockWrap = "scroll"

export const DEFAULT_DESCRIPTION_COLLAPSE_THRESHOLD = 8

export const MESSAGE_COLLAPSE_AT_HEIGHT_MIN = 120
export const MESSAGE_COLLAPSE_AT_HEIGHT_MAX = 4000
export const DEFAULT_MESSAGE_COLLAPSE_AT_HEIGHT = 420
export const MESSAGE_COLLAPSE_TO_HEIGHT_MIN = 80
export const MESSAGE_COLLAPSE_TO_HEIGHT_MAX = 2000
export const DEFAULT_MESSAGE_COLLAPSE_TO_HEIGHT = 240
export const MESSAGE_COLLAPSE_THRESHOLD_MIN = 0
export const MESSAGE_COLLAPSE_THRESHOLD_MAX = 500
export const DEFAULT_MESSAGE_COLLAPSE_THRESHOLD = 16

export const BOARD_CARD_COLLAPSE_AT_HEIGHT_MIN = 120
export const BOARD_CARD_COLLAPSE_AT_HEIGHT_MAX = 4000
export const DEFAULT_BOARD_CARD_COLLAPSE_AT_HEIGHT = 600
export const BOARD_CARD_COLLAPSE_TO_HEIGHT_MIN = 120
export const BOARD_CARD_COLLAPSE_TO_HEIGHT_MAX = 2000
export const DEFAULT_BOARD_CARD_COLLAPSE_TO_HEIGHT = 320
export const BOARD_CARD_COLLAPSE_THRESHOLD_MIN = 0
export const BOARD_CARD_COLLAPSE_THRESHOLD_MAX = 4000

export const BOARD_FULL_TAIL_COUNT_MIN = 0
export const BOARD_FULL_TAIL_COUNT_MAX = 10
export const DEFAULT_BOARD_FULL_TAIL_COUNT = 1
export const BOARD_LEDGER_ROWS_MIN = 5
export const BOARD_LEDGER_ROWS_MAX = 100
export const DEFAULT_BOARD_LEDGER_ROWS = 15
export const BOARD_LEAD_LINE_LENGTH_MIN = 40
export const BOARD_LEAD_LINE_LENGTH_MAX = 300
export const DEFAULT_BOARD_LEAD_LINE_LENGTH = 110

export const BOARD_MASS_BADGE_MODES = ["count", "off"] as const
export type BoardMassBadge = (typeof BOARD_MASS_BADGE_MODES)[number]
export const DEFAULT_BOARD_MASS_BADGE: BoardMassBadge = "count"

export function normalizeBoardMassBadge(value: string | null | undefined): BoardMassBadge {
  return (BOARD_MASS_BADGE_MODES as readonly string[]).includes(value ?? "")
    ? (value as BoardMassBadge)
    : DEFAULT_BOARD_MASS_BADGE
}

export const VOICE_POLISH_LEVEL_OPTIONS = ["none", "minor", "opinionated"] as const
export type VoicePolishLevel = (typeof VOICE_POLISH_LEVEL_OPTIONS)[number]

export const VoicePolishLevels = {
  NONE: "none",
  MINOR: "minor",
  OPINIONATED: "opinionated",
} as const satisfies Record<string, VoicePolishLevel>

export const VOICE_STEERING_WORDS_MAX = 50
export const VOICE_STEERING_WORD_MAX_LENGTH = 48

export const VOICE_STEERING_BASE_TERMS = ["Threa", "Ariadne"] as const

export interface VoiceModelOption {
  id: string
  name: string
  description: string
}

export const VOICE_TRANSCRIPTION_MODELS: readonly VoiceModelOption[] = [
  {
    id: "elevenlabs/scribe-v3-live",
    name: "ElevenLabs Scribe v3",
    description: "Multilingual auto-detect. Newest ElevenLabs model.",
  },
  {
    id: "elevenlabs/scribe-v2-realtime",
    name: "ElevenLabs Scribe v2",
    description: "Multilingual auto-detect. The previous ElevenLabs model.",
  },
  {
    id: "deepgram/nova-3",
    name: "Deepgram Nova-3",
    description: "Multilingual auto-detect. Lower latency.",
  },
  {
    id: "assemblyai/stt-3.7-realtime",
    name: "AssemblyAI 3.7",
    description: "Multilingual auto-detect. Follows switches between languages mid-sentence.",
  },
  {
    id: "soniox/stt-rt-v6",
    name: "Soniox v6",
    description: "Multilingual auto-detect. Ends sentences by meaning as well as silence.",
  },
] as const

export const VOICE_POLISH_MODEL_IDS = ["openai/gpt-6-luna", "anthropic/claude-haiku-5.5"] as const
export type VoicePolishModelId = (typeof VOICE_POLISH_MODEL_IDS)[number]

export const VOICE_POLISH_MODELS: readonly (VoiceModelOption & { id: VoicePolishModelId })[] = [
  {
    id: "openai/gpt-6-luna",
    name: "GPT-6 Luna",
    description: "Most reliable with spoken lists.",
  },
  {
    id: "anthropic/claude-haiku-5.5",
    name: "Claude Haiku 5.5",
    description: "Slightly faster. Can miss spoken bullet lists.",
  },
]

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

export interface AccessibilityPreferences {
  reducedMotion: boolean
  highContrast: boolean
  fontSize: FontSize
  fontFamily: FontFamily
  composerActionSide: ComposerActionSide
}

export const DEFAULT_ACCESSIBILITY: AccessibilityPreferences = {
  reducedMotion: false,
  highContrast: false,
  fontSize: "medium",
  fontFamily: "system",
  composerActionSide: "right",
}

export interface KeyboardShortcuts {
  [actionId: string]: string
}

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
  blockExitMode: BlockExitMode
  mobileInlineAttachments: boolean
  convertEmoticons: boolean
  linkPreviewDefault: LinkPreviewDefault
  linkPreviewOpenCount: LinkPreviewLimit
  linkPreviewTypeOverrides: LinkPreviewTypeOverrides
  labelRemoveOnMove: LabelRemoveOnMove
  unreadOpenPosition: UnreadOpenPosition
  inboxClearMode: InboxClearMode
  asideInboxClearMode: InboxClearMode
  pushActions: PushAction[]
  pushReminderMinutes: number
  pushQuickReaction: string
  quietOutsideWorkingHours: boolean
  scratchpadCustomPrompt: string | null
  codeBlockCollapseEnabled: boolean
  codeBlockCollapseThreshold: number
  blockquoteCollapseEnabled: boolean
  blockquoteCollapseThreshold: number
  jumboEmojiEnabled: boolean
  jumboEmojiMax: number
  codeBlockWrap: CodeBlockWrap
  codeBlockWrapOverrides: Record<string, CodeBlockWrap>
  messageCollapseEnabled: boolean
  messageCollapseAtHeight: number
  messageCollapseToHeight: number
  messageCollapseThreshold: number
  boardCardCollapseEnabled: boolean
  boardCardCollapseAtHeight: number
  boardCardCollapseToHeight: number
  boardCardCollapseThreshold: number
  boardFullTailCount: number
  boardLedgerRows: number
  boardLeadLineLength: number
  boardMassBadge: BoardMassBadge
  boardDefaultLens: BoardLens
  boardDefaultViewId: string | null
  voiceTranscriptionModel: string | null
  voicePolishLevel: VoicePolishLevel
  voicePolishModel: VoicePolishModelId | null
  voiceSteeringWords: string[]
  keyboardShortcuts: KeyboardShortcuts
  accessibility: AccessibilityPreferences
  workSchedule: WorkSchedule | null
  defaultCompanionPersonaId: string | null
  defaultAgentBotId: string | null
  defaultAgentModel: string | null
  lastAgentBotId: string | null
  subagentModels: string[]
  statusPresets: StatusPreset[]
  gettingStartedDismissed: boolean
  performanceDiagnosticsOptIn: boolean
  analyticsConsent: AnalyticsConsent
  sessionReplayOptIn: boolean
  shareDeviceWithAgents: boolean
  createdAt: string
  updatedAt: string
}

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
  blockExitMode: "tripleEnter",
  mobileInlineAttachments: true,
  convertEmoticons: true,
  linkPreviewDefault: "open",
  linkPreviewOpenCount: DEFAULT_LINK_PREVIEW_OPEN_COUNT,
  linkPreviewTypeOverrides: {},
  labelRemoveOnMove: "ask",
  unreadOpenPosition: "latest",
  inboxClearMode: "interaction",
  asideInboxClearMode: "read",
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
  boardCardCollapseThreshold: DEFAULT_BOARD_CARD_COLLAPSE_AT_HEIGHT,
  boardFullTailCount: DEFAULT_BOARD_FULL_TAIL_COUNT,
  boardLedgerRows: DEFAULT_BOARD_LEDGER_ROWS,
  boardLeadLineLength: DEFAULT_BOARD_LEAD_LINE_LENGTH,
  boardMassBadge: DEFAULT_BOARD_MASS_BADGE,
  boardDefaultLens: DEFAULT_BOARD_LENS,
  boardDefaultViewId: null,
  voiceTranscriptionModel: null,
  voicePolishLevel: "opinionated",
  voicePolishModel: null,
  voiceSteeringWords: [],
  keyboardShortcuts: {},
  accessibility: DEFAULT_ACCESSIBILITY,
  workSchedule: null,
  defaultCompanionPersonaId: null,
  defaultAgentBotId: null,
  defaultAgentModel: null,
  lastAgentBotId: null,
  subagentModels: [],
  statusPresets: [],
  gettingStartedDismissed: false,
  performanceDiagnosticsOptIn: false,
  analyticsConsent: "unset",
  sessionReplayOptIn: false,
  shareDeviceWithAgents: true,
}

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
  blockExitMode?: BlockExitMode
  mobileInlineAttachments?: boolean
  convertEmoticons?: boolean
  linkPreviewDefault?: LinkPreviewDefault
  linkPreviewOpenCount?: LinkPreviewLimit
  linkPreviewTypeOverrides?: LinkPreviewTypeOverrides
  labelRemoveOnMove?: LabelRemoveOnMove
  unreadOpenPosition?: UnreadOpenPosition
  inboxClearMode?: InboxClearMode
  asideInboxClearMode?: InboxClearMode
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
  voicePolishModel?: VoicePolishModelId | null
  voiceSteeringWords?: string[]
  keyboardShortcuts?: KeyboardShortcuts
  accessibility?: Partial<AccessibilityPreferences>
  workSchedule?: WorkSchedule | null
  defaultCompanionPersonaId?: string | null
  defaultAgentBotId?: string | null
  defaultAgentModel?: string | null
  lastAgentBotId?: string | null
  subagentModels?: string[]
  statusPresets?: StatusPreset[]
  gettingStartedDismissed?: boolean
  performanceDiagnosticsOptIn?: boolean
  analyticsConsent?: AnalyticsConsent
  sessionReplayOptIn?: boolean
  shareDeviceWithAgents?: boolean
}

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

export function resolveCodeBlockWrap(
  prefs: Partial<Pick<UserPreferences, "codeBlockWrap" | "codeBlockWrapOverrides">>,
  languageId: string
): CodeBlockWrap {
  return prefs.codeBlockWrapOverrides?.[languageId] ?? prefs.codeBlockWrap ?? DEFAULT_CODE_BLOCK_WRAP
}

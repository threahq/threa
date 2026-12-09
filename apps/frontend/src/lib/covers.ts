export const PANEL_COVER = ["panel"] as const
export const MEDIA_COVER = ["media"] as const
export const TRACE_COVER = ["trace", "highlight"] as const
export const SETTINGS_COVER = ["settings", "setting", "bot"] as const
export const CONVERSATION_OVERLAY_COVER = ["convOverlay"] as const
export const INVITE_LINK_COVER = ["invite-link"] as const
export const EMOJI_IMPORT_COVER = ["emoji-import"] as const

export type Cover = readonly [string, ...string[]]

export interface PopsToCloseState {
  popsToClose?: string
}

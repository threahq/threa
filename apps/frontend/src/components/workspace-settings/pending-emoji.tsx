import { memo, useId } from "react"
import { ImageOff } from "lucide-react"
import {
  CUSTOM_EMOJI_ACCEPTED_MIME_TYPES,
  CUSTOM_EMOJI_MAX_FILE_BYTES,
  CUSTOM_EMOJI_MAX_PER_WORKSPACE,
  CUSTOM_EMOJI_NAME_MAX_LENGTH,
  CUSTOM_EMOJI_NAME_PATTERN,
  EMOJI_IMPORT_FAILURES,
  EMOJI_NAME_TAKEN_CODE,
  type EmojiImportFailureCode,
} from "@threahq/types"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import {
  SETTING_CONTROL_HEIGHT,
  SettingFieldError,
  SettingRemoveButton,
} from "@/components/settings/setting-primitives"
import { SETTING_MUTED_NOTE_TEXT } from "@/components/settings/setting-text"

export const MAX_COUNT_TEXT = CUSTOM_EMOJI_MAX_PER_WORKSPACE.toLocaleString("en-US")
export const MAX_FILE_TEXT = `${CUSTOM_EMOJI_MAX_FILE_BYTES / (1024 * 1024)} MB`
export const ACCEPTED_TYPES = CUSTOM_EMOJI_ACCEPTED_MIME_TYPES as readonly string[]
/** Below this many rows the whole list fits in view; past it a filter earns its place. */
export const EMOJI_FILTER_THRESHOLD = 12

const NAME_RULE_ERROR = "Use lowercase letters, digits, _, + or -."
const TYPE_ERROR = "Use a PNG, JPEG, GIF or WebP image."
const SIZE_ERROR = `Images can be up to ${MAX_FILE_TEXT}.`

const IMPORT_FAILURE_ERRORS: Record<EmojiImportFailureCode, string> = {
  [EMOJI_IMPORT_FAILURES.SOURCE_NOT_FOUND]: "There's nothing public at this link.",
  [EMOJI_IMPORT_FAILURES.SOURCE_FORBIDDEN]: "Threa isn't allowed to read this link.",
  [EMOJI_IMPORT_FAILURES.SOURCE_BLOCKED]: "Threa can't import from this address.",
  [EMOJI_IMPORT_FAILURES.RATE_LIMITED]: "GitHub is limiting requests. Try again in a few minutes.",
  [EMOJI_IMPORT_FAILURES.SOURCE_TOO_LARGE]: "This is too big to read. Link a folder or a smaller manifest instead.",
  [EMOJI_IMPORT_FAILURES.MANIFEST_INVALID]: "This isn't a pack manifest Threa can read.",
  [EMOJI_IMPORT_FAILURES.EMPTY]: "There are no PNG, JPEG, GIF or WebP images here.",
  [EMOJI_IMPORT_FAILURES.FAILED]: "Couldn't read this link. Try again.",
  [EMOJI_IMPORT_FAILURES.FETCH_FAILED]: "Couldn't download this image.",
  [EMOJI_IMPORT_FAILURES.FETCH_BLOCKED]: "Threa can't download images from this address.",
}

export const SERVER_ERRORS: Record<string, string> = {
  ...IMPORT_FAILURE_ERRORS,
  EMOJI_NAME_INVALID: NAME_RULE_ERROR,
  [EMOJI_NAME_TAKEN_CODE]: "This name is taken.",
  EMOJI_LIMIT_REACHED: `The workspace has ${MAX_COUNT_TEXT} emoji, the most it can hold.`,
  EMOJI_IMAGE_INVALID: "This image couldn't be read.",
  EMOJI_IMAGE_TOO_LARGE: "This image has too many pixels. Use a smaller or shorter one.",
  EMOJI_ANIMATION_TOO_LONG: "This animation is too long for an emoji. Use a shorter one.",
  LIMIT_FILE_SIZE: SIZE_ERROR,
  INVALID_FILE_TYPE: TYPE_ERROR,
  FORBIDDEN: "Guests can't add emoji.",
  EMOJI_CHANGE_FORBIDDEN: "Only an emoji's uploader or an admin can change it.",
  EMOJI_IMPORT_SOURCE_UNSUPPORTED: "Use a link to a GitHub repository, folder, pack manifest or image.",
  EMOJI_IMPORT_NOT_READY: "Some of these aren't ready yet. Try again.",
  EMOJI_IMPORT_NOT_FOUND: "This import has expired. Start a new one.",
}
export const UNKNOWN_SERVER_ERROR = "Couldn't add this one. Try again."

export interface NameContext {
  isBuiltIn: (name: string) => boolean
  takenNames: ReadonlySet<string>
}

/** A row about to become an emoji: a chosen file carries its `file`, an imported candidate has none. */
export interface NamedRow {
  key: string
  name: string
  file?: File
}

/** Why a row can't be sent as it stands. A server refusal is shown too, but never blocks trying again. */
export function validationError(row: NamedRow, rows: readonly NamedRow[], context: NameContext): string | null {
  if (row.file && !ACCEPTED_TYPES.includes(row.file.type)) return TYPE_ERROR
  if (row.file && row.file.size > CUSTOM_EMOJI_MAX_FILE_BYTES) return SIZE_ERROR
  if (!row.name) return "Give it a name."
  if (row.name.length > CUSTOM_EMOJI_NAME_MAX_LENGTH)
    return `Names can be up to ${CUSTOM_EMOJI_NAME_MAX_LENGTH} characters.`
  if (!CUSTOM_EMOJI_NAME_PATTERN.test(row.name)) return NAME_RULE_ERROR
  if (context.isBuiltIn(row.name)) return `:${row.name}: is a built-in emoji.`
  if (context.takenNames.has(row.name)) return "This name is taken."
  if (rows.some((other) => other.key !== row.key && other.name === row.name)) return "Another image here has this name."
  return null
}

export const PENDING_TILE = "flex size-12 shrink-0 items-center justify-center rounded-lg"
const NAME_COLON = "pointer-events-none absolute inset-y-0 flex items-center text-muted-foreground"

/** A displayable URL, `"loading"` while the picture is still on its way, or null for one that can't be shown. */
export type TileImage = string | "loading" | null

export function EmojiTile({ image, className }: { image: TileImage; className?: string }) {
  return (
    <span className={cn(PENDING_TILE, "bg-muted/60", className)}>
      {image === "loading" && <Skeleton data-slot="pending-emoji-image-loading" className="size-9" />}
      {image !== null && image !== "loading" && (
        <img src={image} alt="" className="size-9 object-contain" draggable={false} />
      )}
      {image === null && <ImageOff className="size-5 text-muted-foreground" aria-hidden />}
    </span>
  )
}

/**
 * One image on its way to becoming an emoji: its picture, an editable name and a way to drop it.
 * Memoised on primitive props, so with stable handlers a keystroke in one row of hundreds re-renders that row.
 */
export const PendingEmojiItem = memo(function PendingEmojiItem({
  rowKey,
  source,
  image,
  name,
  note,
  error,
  disabled,
  readOnly = false,
  onRename,
  onRemove,
}: {
  rowKey: string
  /** What the image is called where it came from; names the row's controls. */
  source: string
  image: TileImage
  name: string
  note: string
  error: string | null
  disabled: boolean
  readOnly?: boolean
  onRename: (rowKey: string, name: string) => void
  onRemove: (rowKey: string) => void
}) {
  const errorId = useId()
  return (
    <li
      data-slot="pending-emoji"
      className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2"
    >
      <EmojiTile image={image} className="row-span-2" />
      <div className="relative">
        <span aria-hidden className={cn(NAME_COLON, "left-3")}>
          :
        </span>
        <Input
          aria-label={`Name for ${source}`}
          value={name}
          onChange={(event) => onRename(rowKey, event.target.value)}
          maxLength={CUSTOM_EMOJI_NAME_MAX_LENGTH}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          disabled={disabled || readOnly}
          aria-invalid={error !== null || undefined}
          aria-describedby={error ? errorId : undefined}
          className={cn("px-[1.125rem] font-medium", SETTING_CONTROL_HEIGHT)}
        />
        <span aria-hidden className={cn(NAME_COLON, "right-3")}>
          :
        </span>
      </div>
      <SettingRemoveButton label={`Remove ${source}`} disabled={disabled} onClick={() => onRemove(rowKey)} />
      <div className="col-span-2 col-start-2 min-w-0">
        {error ? (
          <SettingFieldError id={errorId}>{error}</SettingFieldError>
        ) : (
          <span className={cn("block truncate", SETTING_MUTED_NOTE_TEXT)}>{note}</span>
        )}
      </div>
    </li>
  )
})

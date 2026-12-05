import { useEffect, useId, useMemo, useRef, useState, type DragEvent, type FormEvent } from "react"
import { ImageOff, ImagePlus, Plus } from "lucide-react"
import { toast } from "sonner"
import {
  CUSTOM_EMOJI_ACCEPTED_MIME_TYPES,
  CUSTOM_EMOJI_MAX_FILE_BYTES,
  CUSTOM_EMOJI_MAX_PER_WORKSPACE,
  CUSTOM_EMOJI_NAME_MAX_LENGTH,
  CUSTOM_EMOJI_NAME_PATTERN,
  WORKSPACE_PERMISSION_SCOPES,
  type EmojiEntry,
} from "@threahq/types"
import { ApiError } from "@/api"
import { useWorkspaceEmoji } from "@/hooks/use-workspace-emoji"
import { useActors } from "@/hooks/use-actors"
import { useFormattedDate } from "@/hooks/use-formatted-date"
import { useCreateCustomEmoji, useCustomEmojiViewer, useDeleteCustomEmoji } from "@/hooks/use-custom-emoji"
import { EmojiGlyph } from "@/components/workspace-emoji"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { cn } from "@/lib/utils"
import { formatFileSize } from "@/lib/file-size"
import {
  INACTIVE_CONTROL_CLASS,
  SETTING_CONTROL_HEIGHT,
  SETTING_ITEM_DIVIDERS,
  SettingAddButton,
  SettingControlSkeleton,
  SettingFieldError,
  SettingRemoveButton,
  SettingRow,
  SettingsSection,
  settingIds,
  useSettingDescribedBy,
} from "@/components/settings/setting-primitives"
import { SETTING_MUTED_NOTE_TEXT, SETTING_NOTE_TEXT } from "@/components/settings/setting-text"
import {
  FOCUS_FALLBACK,
  FOCUS_ITEM,
  FOCUS_SCOPE,
  useFocusAfterRemoval,
} from "@/components/settings/use-focus-after-removal"
import { useWorkspaceAccess } from "./workspace-permission"

const SETTING = "custom-emoji-set"
/** Below this many emoji the whole list fits in view; past it a filter earns its place. */
const FILTER_THRESHOLD = 12
const MAX_COUNT_TEXT = CUSTOM_EMOJI_MAX_PER_WORKSPACE.toLocaleString("en-US")
const MAX_FILE_TEXT = `${CUSTOM_EMOJI_MAX_FILE_BYTES / (1024 * 1024)} MB`
const ACCEPTED_TYPES = CUSTOM_EMOJI_ACCEPTED_MIME_TYPES as readonly string[]

const NAME_RULE_ERROR = "Use lowercase letters, digits, _, + or -."
const TYPE_ERROR = "Use a PNG, JPEG, GIF or WebP image."
const SIZE_ERROR = `Images can be up to ${MAX_FILE_TEXT}.`

const SERVER_ERRORS: Record<string, string> = {
  EMOJI_NAME_INVALID: NAME_RULE_ERROR,
  EMOJI_NAME_TAKEN: "This name is taken.",
  EMOJI_LIMIT_REACHED: `The workspace has ${MAX_COUNT_TEXT} emoji, the most it can hold.`,
  EMOJI_IMAGE_INVALID: "This image couldn't be read.",
  EMOJI_IMAGE_TOO_LARGE: "This image has too many pixels. Use a smaller or shorter one.",
  EMOJI_ANIMATION_TOO_LONG: "This animation is too long for an emoji. Use a shorter one.",
  LIMIT_FILE_SIZE: SIZE_ERROR,
  INVALID_FILE_TYPE: TYPE_ERROR,
  FORBIDDEN: "Guests can't add emoji.",
}
const UNKNOWN_SERVER_ERROR = "Couldn't add this one. Try again."

function emojiNameFromFilename(filename: string): string {
  return filename
    .replace(/\.[^.]*$/, "")
    .toLowerCase()
    .replace(/[^a-z0-9_+-]/g, "_")
    .slice(0, CUSTOM_EMOJI_NAME_MAX_LENGTH)
}

interface PendingEmoji {
  key: string
  file: File
  previewUrl: string
  name: string
  serverError: string | null
}

interface NameContext {
  isBuiltIn: (name: string) => boolean
  takenNames: ReadonlySet<string>
}

/** Why a row can't be sent as it stands. A server refusal is shown too, but never blocks trying again. */
function validationError(row: PendingEmoji, rows: PendingEmoji[], context: NameContext): string | null {
  if (!ACCEPTED_TYPES.includes(row.file.type)) return TYPE_ERROR
  if (row.file.size > CUSTOM_EMOJI_MAX_FILE_BYTES) return SIZE_ERROR
  if (!row.name) return "Give it a name."
  if (row.name.length > CUSTOM_EMOJI_NAME_MAX_LENGTH)
    return `Names can be up to ${CUSTOM_EMOJI_NAME_MAX_LENGTH} characters.`
  if (!CUSTOM_EMOJI_NAME_PATTERN.test(row.name)) return NAME_RULE_ERROR
  if (context.isBuiltIn(row.name)) return `:${row.name}: is a built-in emoji.`
  if (context.takenNames.has(row.name)) return "This name is taken."
  if (rows.some((other) => other.key !== row.key && other.name === row.name)) return "Another image here has this name."
  return null
}

export function EmojiTab({ workspaceId }: { workspaceId: string }) {
  const { emojis, getEmoji } = useWorkspaceEmoji(workspaceId)
  const viewer = useCustomEmojiViewer(workspaceId)
  const admin = useWorkspaceAccess(workspaceId, WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN)
  const { getActorName } = useActors(workspaceId)
  const deleteEmoji = useDeleteCustomEmoji(workspaceId)
  const focusAfterRemoval = useFocusAfterRemoval()
  const [adding, setAdding] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [filter, setFilter] = useState("")
  const [confirm, setConfirm] = useState<{ emoji: EmojiEntry; button: HTMLElement } | null>(null)
  const filterId = useId()

  const custom = useMemo(
    () =>
      emojis.filter((e) => e.type === "custom" && e.id).sort((a, b) => a.shortcode.localeCompare(b.shortcode, "en")),
    [emojis]
  )
  const nameContext = useMemo<NameContext>(
    () => ({
      isBuiltIn: (name) => getEmoji(name)?.type === "native",
      takenNames: new Set(custom.map((e) => e.shortcode)),
    }),
    [custom, getEmoji]
  )
  const query = filter.trim().toLowerCase().replace(/:/g, "")
  const shown = query ? custom.filter((e) => e.shortcode.includes(query)) : custom
  const full = viewer.canAdd && custom.length >= CUSTOM_EMOJI_MAX_PER_WORKSPACE
  const addDescribedBy = useSettingDescribedBy(SETTING, { extra: [full && settingIds(SETTING).reason] })

  const canRemove = (emoji: EmojiEntry) =>
    admin.allowed || (viewer.userId !== null && emoji.createdBy === viewer.userId)

  const remove = (emoji: EmojiEntry, button: HTMLElement) => {
    focusAfterRemoval(button)
    deleteEmoji.mutate(emoji.id!, {
      onError: () => toast.error(`Couldn't remove :${emoji.shortcode}:`),
    })
  }

  return (
    <SettingsSection section="custom-emoji">
      <div {...FOCUS_SCOPE}>
        <SettingRow
          setting={SETTING}
          labelFor={false}
          inactive={full && `A workspace holds up to ${MAX_COUNT_TEXT} emoji. Remove one to add another.`}
          control={
            !viewer.known ? (
              <SettingControlSkeleton className="w-32" />
            ) : (
              viewer.canAdd && (
                <SettingAddButton
                  {...FOCUS_FALLBACK}
                  aria-disabled={full || undefined}
                  aria-describedby={addDescribedBy}
                  className={INACTIVE_CONTROL_CLASS}
                  onClick={() => !full && setAdding(true)}
                >
                  New emoji
                </SettingAddButton>
              )
            )
          }
        >
          {(custom.length > FILTER_THRESHOLD || filter !== "") && (
            <div className="pb-1 pt-2">
              <label htmlFor={filterId} className="sr-only">
                Filter emoji
              </label>
              <Input
                id={filterId}
                type="search"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder=":name:"
                className={SETTING_CONTROL_HEIGHT}
              />
            </div>
          )}
          {custom.length === 0 ? (
            <p className={cn("py-2", SETTING_MUTED_NOTE_TEXT)}>No custom emoji yet.</p>
          ) : (
            <ul aria-labelledby={settingIds(SETTING).label} className={SETTING_ITEM_DIVIDERS}>
              {shown.map((emoji) => (
                <CustomEmojiItem
                  key={emoji.id}
                  emoji={emoji}
                  addedBy={emoji.createdBy ? getActorName(emoji.createdBy, "user") : null}
                  onRemove={canRemove(emoji) ? (button) => setConfirm({ emoji, button }) : undefined}
                />
              ))}
            </ul>
          )}
        </SettingRow>
      </div>

      <ResponsiveDialog
        open={adding}
        onOpenChange={(open) => !uploading && setAdding(open)}
        disableSnapPoints
        historyEntry={false}
      >
        <ResponsiveDialogContent desktopClassName="max-w-md" drawerClassName="max-h-[92dvh]">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>New emoji</ResponsiveDialogTitle>
          </ResponsiveDialogHeader>
          {adding && (
            <AddEmojiForm
              workspaceId={workspaceId}
              existingCount={custom.length}
              nameContext={nameContext}
              submitting={uploading}
              onSubmittingChange={setUploading}
              onDone={() => setAdding(false)}
            />
          )}
        </ResponsiveDialogContent>
      </ResponsiveDialog>

      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove :{confirm?.emoji.shortcode}:?</AlertDialogTitle>
            <AlertDialogDescription>
              Messages that use it will show :{confirm?.emoji.shortcode}: as text. Reactions and statuses will show a
              placeholder.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => confirm && remove(confirm.emoji, confirm.button)}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsSection>
  )
}

function CustomEmojiItem({
  emoji,
  addedBy,
  onRemove,
}: {
  emoji: EmojiEntry
  addedBy: string | null
  onRemove?: (button: HTMLElement) => void
}) {
  const { formatDate } = useFormattedDate()
  const token = `:${emoji.shortcode}:`
  const meta = [addedBy, emoji.createdAt && formatDate(new Date(emoji.createdAt))].filter(Boolean).join(" · ")
  return (
    <li data-slot="custom-emoji" className="flex min-h-11 items-center gap-3 py-2">
      <span aria-hidden className="flex size-8 shrink-0 items-center justify-center text-[1.6rem] leading-none">
        <EmojiGlyph entry={emoji} />
      </span>
      <div className="min-w-0 flex-1">
        <span className="block text-sm font-medium leading-snug [overflow-wrap:anywhere]">{token}</span>
        {meta && <span className={cn("mt-0.5 block text-muted-foreground", SETTING_NOTE_TEXT)}>{meta}</span>}
      </div>
      {onRemove && (
        <SettingRemoveButton
          label={`Remove ${token}`}
          onClick={(event) => onRemove(event.currentTarget)}
          {...FOCUS_ITEM}
        />
      )}
    </li>
  )
}

function AddEmojiForm({
  workspaceId,
  existingCount,
  nameContext,
  submitting,
  onSubmittingChange,
  onDone,
}: {
  workspaceId: string
  existingCount: number
  nameContext: NameContext
  submitting: boolean
  onSubmittingChange: (submitting: boolean) => void
  onDone: () => void
}) {
  const create = useCreateCustomEmoji(workspaceId)
  const [rows, setRows] = useState<PendingEmoji[]>([])
  const [dragging, setDragging] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const capId = useId()

  useEffect(() => () => rowsRef.current.forEach((row) => URL.revokeObjectURL(row.previewUrl)), [])

  const addFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return
    const added = [...files].map((file) => ({
      key: crypto.randomUUID(),
      file,
      previewUrl: URL.createObjectURL(file),
      name: emojiNameFromFilename(file.name),
      serverError: null,
    }))
    setRows((current) => [...current, ...added])
  }

  const dropRow = (key: string) =>
    setRows((current) => {
      const row = current.find((r) => r.key === key)
      if (row) URL.revokeObjectURL(row.previewUrl)
      return current.filter((r) => r.key !== key)
    })

  const rename = (key: string, name: string) =>
    setRows((current) => current.map((r) => (r.key === key ? { ...r, name, serverError: null } : r)))

  const invalid = new Map(rows.map((row) => [row.key, validationError(row, rows, nameContext)]))
  const overCap = existingCount + rows.length > CUSTOM_EMOJI_MAX_PER_WORKSPACE
  const blocked = rows.length === 0 || overCap || [...invalid.values()].some((error) => error !== null)

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (blocked || submitting) return
    onSubmittingChange(true)
    let failed = 0
    for (const row of rows) {
      try {
        await create.mutateAsync({ name: row.name, file: row.file })
        dropRow(row.key)
      } catch (error) {
        failed += 1
        const code = ApiError.isApiError(error) ? error.code : ""
        const serverError = SERVER_ERRORS[code] ?? UNKNOWN_SERVER_ERROR
        setRows((current) => current.map((r) => (r.key === row.key ? { ...r, serverError } : r)))
      }
    }
    onSubmittingChange(false)
    if (failed === 0) onDone()
  }

  const onDrop = (event: DragEvent) => {
    event.preventDefault()
    setDragging(false)
    if (!submitting) addFiles(event.dataTransfer.files)
  }

  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={submit}
      noValidate
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return
        event.preventDefault()
        if (!submitting) setDragging(true)
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false)
      }}
      onDrop={onDrop}
    >
      <ResponsiveDialogBody
        className={cn(
          "min-h-0 space-y-1 overflow-y-auto pb-4 pt-1.5 transition-colors",
          dragging && rows.length > 0 && "bg-primary/5"
        )}
      >
        <input
          ref={fileInput}
          type="file"
          multiple
          accept={ACCEPTED_TYPES.join(",")}
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          onChange={(event) => {
            addFiles(event.target.files)
            event.target.value = ""
          }}
        />
        {rows.length > 0 && (
          <ul>
            {rows.map((row) => (
              <PendingEmojiItem
                key={row.key}
                row={row}
                error={invalid.get(row.key) ?? row.serverError}
                disabled={submitting}
                onRename={(name) => rename(row.key, name)}
                onRemove={() => dropRow(row.key)}
              />
            ))}
          </ul>
        )}
        <ChooseImagesButton
          tail={rows.length > 0}
          dragging={dragging}
          disabled={submitting}
          onClick={() => fileInput.current?.click()}
        />
        {overCap && (
          <SettingFieldError id={capId}>
            {`A workspace holds up to ${MAX_COUNT_TEXT} emoji. There's room for ${Math.max(0, CUSTOM_EMOJI_MAX_PER_WORKSPACE - existingCount)} more.`}
          </SettingFieldError>
        )}
      </ResponsiveDialogBody>
      <ResponsiveDialogFooter>
        <Button type="button" variant="outline" onClick={onDone} disabled={submitting}>
          Cancel
        </Button>
        <Button
          type="submit"
          className="min-w-24"
          disabled={blocked || submitting}
          aria-describedby={overCap ? capId : undefined}
        >
          {submitting ? "Adding…" : "Add"}
        </Button>
      </ResponsiveDialogFooter>
    </form>
  )
}

function PendingEmojiItem({
  row,
  error,
  disabled,
  onRename,
  onRemove,
}: {
  row: PendingEmoji
  error: string | null
  disabled: boolean
  onRename: (name: string) => void
  onRemove: () => void
}) {
  const errorId = useId()
  return (
    <li
      data-slot="pending-emoji"
      className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2"
    >
      <span className={cn(PENDING_TILE, "row-span-2 bg-muted/60")}>
        {ACCEPTED_TYPES.includes(row.file.type) ? (
          <img src={row.previewUrl} alt="" className="size-9 object-contain" draggable={false} />
        ) : (
          <ImageOff className="size-5 text-muted-foreground" aria-hidden />
        )}
      </span>
      <div className="relative">
        <span aria-hidden className={cn(NAME_COLON, "left-3")}>
          :
        </span>
        <Input
          aria-label={`Name for ${row.file.name}`}
          value={row.name}
          onChange={(event) => onRename(event.target.value)}
          maxLength={CUSTOM_EMOJI_NAME_MAX_LENGTH}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          disabled={disabled}
          aria-invalid={error !== null || undefined}
          aria-describedby={error ? errorId : undefined}
          className={cn("px-[1.125rem] font-medium", SETTING_CONTROL_HEIGHT)}
        />
        <span aria-hidden className={cn(NAME_COLON, "right-3")}>
          :
        </span>
      </div>
      <SettingRemoveButton label={`Remove ${row.file.name}`} disabled={disabled} onClick={onRemove} />
      <div className="col-span-2 col-start-2 min-w-0">
        {error ? (
          <SettingFieldError id={errorId}>{error}</SettingFieldError>
        ) : (
          <span className={cn("block truncate", SETTING_MUTED_NOTE_TEXT)}>
            {row.file.name} · {formatFileSize(row.file.size)}
          </span>
        )}
      </div>
    </li>
  )
}

const PENDING_TILE = "flex size-12 shrink-0 items-center justify-center rounded-lg"
const NAME_COLON = "pointer-events-none absolute inset-y-0 flex items-center text-muted-foreground"

/**
 * The one way to pick files: the whole dialog body before any are chosen, then
 * the list's last row, its tile in the previews' column.
 */
function ChooseImagesButton({
  tail,
  dragging,
  disabled,
  onClick,
}: {
  tail: boolean
  dragging: boolean
  disabled: boolean
  onClick: () => void
}) {
  const focus = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
  if (tail) {
    return (
      <button
        type="button"
        disabled={disabled}
        onClick={onClick}
        className={cn(
          "group flex w-full items-center gap-3 rounded-lg py-2 text-sm text-muted-foreground transition-colors hover:text-foreground disabled:pointer-events-none disabled:opacity-50",
          focus
        )}
      >
        <span
          className={cn(
            PENDING_TILE,
            "border border-dashed border-input transition-colors group-hover:bg-muted/60",
            dragging && "border-primary bg-primary/10 text-primary"
          )}
        >
          <Plus className="size-5" aria-hidden />
        </span>
        Choose images
      </button>
    )
  }
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "group flex min-h-48 w-full flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-input bg-muted/30 px-6 py-8 transition-colors hover:bg-muted/60",
        focus,
        dragging && "border-primary bg-primary/5"
      )}
    >
      <span
        aria-hidden
        className="mb-2 flex size-12 items-center justify-center rounded-xl bg-primary/10 text-primary transition-transform group-hover:scale-105 motion-reduce:transition-none"
      >
        <ImagePlus className="size-6" />
      </span>
      <span className="text-sm font-medium">Choose images</span>
      <span className={SETTING_MUTED_NOTE_TEXT}>PNG, JPEG, GIF or WebP, up to {MAX_FILE_TEXT}</span>
    </button>
  )
}

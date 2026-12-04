import { useEffect, useId, useMemo, useRef, useState, type DragEvent, type FormEvent } from "react"
import { ImagePlus } from "lucide-react"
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
import { Label } from "@/components/ui/label"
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

function pendingError(row: PendingEmoji, rows: PendingEmoji[], context: NameContext): string | null {
  if (!ACCEPTED_TYPES.includes(row.file.type)) return TYPE_ERROR
  if (row.file.size > CUSTOM_EMOJI_MAX_FILE_BYTES) return SIZE_ERROR
  if (!row.name) return "Give it a name."
  if (row.name.length > CUSTOM_EMOJI_NAME_MAX_LENGTH)
    return `Names can be up to ${CUSTOM_EMOJI_NAME_MAX_LENGTH} characters.`
  if (!CUSTOM_EMOJI_NAME_PATTERN.test(row.name)) return NAME_RULE_ERROR
  if (context.isBuiltIn(row.name)) return `:${row.name}: is a built-in emoji.`
  if (context.takenNames.has(row.name)) return "This name is taken."
  if (rows.some((other) => other.key !== row.key && other.name === row.name)) return "Another image here has this name."
  return row.serverError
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
          {custom.length > FILTER_THRESHOLD && (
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
              Messages and reactions that use it will show :{confirm?.emoji.shortcode}: as text instead.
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

  const errors = new Map(rows.map((row) => [row.key, pendingError(row, rows, nameContext)]))
  const overCap = existingCount + rows.length > CUSTOM_EMOJI_MAX_PER_WORKSPACE
  const blocked = rows.length === 0 || overCap || [...errors.values()].some((error) => error !== null)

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
    <form className="flex min-h-0 flex-1 flex-col" onSubmit={submit} noValidate>
      <ResponsiveDialogBody className="min-h-0 space-y-4 overflow-y-auto pt-1.5">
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
        <button
          type="button"
          disabled={submitting}
          onClick={() => fileInput.current?.click()}
          onDragOver={(event) => {
            event.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={cn(
            "flex w-full items-center justify-center gap-2 rounded-md border border-dashed border-input px-4 text-sm text-muted-foreground transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            rows.length === 0 ? "min-h-28" : "min-h-11",
            dragging && "border-primary bg-muted/50 text-foreground"
          )}
        >
          <ImagePlus className="h-4 w-4" aria-hidden />
          Choose images
        </button>
        {rows.length > 0 && (
          <ul className={SETTING_ITEM_DIVIDERS}>
            {rows.map((row) => (
              <PendingEmojiItem
                key={row.key}
                row={row}
                error={errors.get(row.key) ?? null}
                disabled={submitting}
                onRename={(name) => rename(row.key, name)}
                onRemove={() => dropRow(row.key)}
              />
            ))}
          </ul>
        )}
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
  const inputId = useId()
  const errorId = useId()
  return (
    <li data-slot="pending-emoji" className="flex items-start gap-3 py-3">
      <img
        src={row.previewUrl}
        alt=""
        className="mt-6 size-10 shrink-0 rounded-md bg-muted object-contain"
        draggable={false}
      />
      <div className="min-w-0 flex-1 space-y-1.5">
        <Label htmlFor={inputId}>Name</Label>
        <Input
          id={inputId}
          value={row.name}
          onChange={(event) => onRename(event.target.value)}
          maxLength={CUSTOM_EMOJI_NAME_MAX_LENGTH}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          disabled={disabled}
          aria-invalid={error !== null || undefined}
          aria-describedby={error ? errorId : undefined}
          className={SETTING_CONTROL_HEIGHT}
        />
        {error && <SettingFieldError id={errorId}>{error}</SettingFieldError>}
      </div>
      <SettingRemoveButton label={`Remove ${row.file.name}`} className="mt-6" disabled={disabled} onClick={onRemove} />
    </li>
  )
}

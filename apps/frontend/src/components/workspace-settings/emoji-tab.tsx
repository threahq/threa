import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
  type ReactNode,
} from "react"
import { Link, useNavigate, useSearchParams } from "react-router-dom"
import { ChevronRight, FolderDown, ImagePlus, MoreHorizontal, Plus, RefreshCw } from "lucide-react"
import { toast } from "sonner"
import {
  CUSTOM_EMOJI_MAX_PER_WORKSPACE,
  WORKSPACE_PERMISSION_SCOPES,
  emojiNameFromFilename,
  type EmojiEntry,
  type EmojiPack,
} from "@threahq/types"
import { ApiError } from "@/api"
import { useSettings } from "@/contexts/settings-context"
import { useWorkspaceEmoji } from "@/hooks/use-workspace-emoji"
import { useActors } from "@/hooks/use-actors"
import { useFormattedDate } from "@/hooks/use-formatted-date"
import { useLatest } from "@/hooks/use-latest"
import {
  useCreateCustomEmoji,
  useCreateEmojiImport,
  useCustomEmojiViewer,
  useDeleteCustomEmoji,
  useRemoveEmojiPack,
} from "@/hooks/use-custom-emoji"
import { EmojiGlyph } from "@/components/workspace-emoji"
import { ExternalLinkIcon } from "@/components/external-link/external-link-icon"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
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
  SettingActions,
  SettingAddButton,
  SettingControlSkeleton,
  SettingFieldError,
  SettingRemoveButton,
  SettingRow,
  SettingsSection,
  settingIds,
  useSettingDescribedBy,
} from "@/components/settings/setting-primitives"
import { SETTING_ICON_BUTTON, SETTING_MUTED_NOTE_TEXT, SETTING_NOTE_TEXT } from "@/components/settings/setting-text"
import {
  FOCUS_FALLBACK,
  FOCUS_ITEM,
  FOCUS_SCOPE,
  useFocusAfterRemoval,
} from "@/components/settings/use-focus-after-removal"
import { useWorkspaceAccess } from "./workspace-permission"
import {
  ACCEPTED_TYPES,
  EMOJI_FILTER_THRESHOLD,
  MAX_COUNT_TEXT,
  MAX_FILE_TEXT,
  PENDING_TILE,
  PendingEmojiItem,
  SERVER_ERRORS,
  UNKNOWN_SERVER_ERROR,
  validationError,
  type NameContext,
} from "./pending-emoji"
import { EmojiImportDialog, NEW_EMOJI_IMPORT, emojiImportErrorText, emojiImportSearch } from "./emoji-import-dialog"

const SETTING = "custom-emoji-set"

type RemovalConfirm =
  | { kind: "emoji"; emoji: EmojiEntry; button: HTMLElement }
  | { kind: "pack"; url: string; label: string; count: number; button: HTMLElement }

function packName(pack: EmojiPack): { name: string; path: string } {
  const repository = pack.repository
  if (repository) return { name: `${repository.owner}/${repository.name}`, path: repository.path }
  return { name: pack.url.replace(/^https?:\/\//, ""), path: "" }
}

function packLabel(pack: EmojiPack): string {
  const { name, path } = packName(pack)
  return path ? `${name}/${path}` : name
}

interface PendingEmoji {
  key: string
  file: File
  previewUrl: string
  name: string
  serverError: string | null
}

export function EmojiTab({ workspaceId }: { workspaceId: string }) {
  const { emojis, getEmoji } = useWorkspaceEmoji(workspaceId)
  const viewer = useCustomEmojiViewer(workspaceId)
  const admin = useWorkspaceAccess(workspaceId, WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN)
  const { getActorName } = useActors(workspaceId)
  const deleteEmoji = useDeleteCustomEmoji(workspaceId)
  const removePackMutation = useRemoveEmojiPack(workspaceId)
  const createImport = useCreateEmojiImport(workspaceId)
  const focusAfterRemoval = useFocusAfterRemoval()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const { linkHistory } = useSettings()
  const [adding, setAdding] = useState(false)
  // What the viewer has open here: the upload form, or whatever the link names.
  const view = `${adding}?${searchParams}`
  const currentView = useLatest(view)
  const [uploading, setUploading] = useState(false)
  const [filter, setFilter] = useState("")
  // Held here, by pack link: a filter that matches nothing in a group unmounts it.
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const [confirm, setConfirm] = useState<RemovalConfirm | null>(null)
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
  const shown = query
    ? custom.filter(
        (e) => e.shortcode.includes(query) || (e.pack !== undefined && packLabel(e.pack).toLowerCase().includes(query))
      )
    : custom
  const packed = custom.some((e) => e.pack)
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

  const removePack = (url: string, label: string, button: HTMLElement) => {
    focusAfterRemoval(button)
    removePackMutation.mutate(url, {
      onError: (failure) => toast.error(emojiImportErrorText(failure, `Couldn't remove ${label}`)),
    })
  }

  const canRemovePack = (pack: EmojiPack) => custom.every((e) => e.pack?.url !== pack.url || canRemove(e))

  let confirmTitle = ""
  let confirmDescription = ""
  let confirmRemoval = () => {}
  if (confirm?.kind === "emoji") {
    const { emoji, button } = confirm
    confirmTitle = `Remove :${emoji.shortcode}:?`
    confirmDescription = `Messages that use it will show :${emoji.shortcode}: as text. Reactions and statuses will show a placeholder.`
    confirmRemoval = () => remove(emoji, button)
  } else if (confirm?.kind === "pack") {
    const { url, label, count, button } = confirm
    const removed = count === 1 ? "Its emoji will be removed." : `Its ${count} emoji will be removed.`
    confirmTitle = `Remove ${label}?`
    confirmDescription = `${removed} Messages that use a removed emoji show its name as text. Reactions and statuses show a placeholder.`
    confirmRemoval = () => removePack(url, label, button)
  }

  // Reading a pack's link again is an import of it: the review then holds only what differs from what is here.
  const checkPack = (pack: EmojiPack) =>
    createImport.mutate(pack.url, {
      // The review opens where the check was asked for; a viewer who has opened something else since keeps it.
      onSuccess: (created) => {
        if (currentView() !== view) return
        navigate(emojiImportSearch(searchParams, created.id), { state: linkHistory.state })
      },
      onError: (failure) => toast.error(emojiImportErrorText(failure, "Couldn't check this pack. Try again.")),
    })
  // One check at a time: its review takes the screen, and a second `mutate` would drop the first's answer.
  const checkingUrl = createImport.isPending ? createImport.variables : null

  const item = (emoji: EmojiEntry) => (
    <CustomEmojiItem
      key={emoji.id}
      emoji={emoji}
      addedBy={emoji.createdBy ? getActorName(emoji.createdBy, "user") : null}
      onRemove={canRemove(emoji) ? (button) => setConfirm({ kind: "emoji", emoji, button }) : undefined}
    />
  )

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
                <SettingActions>
                  <SettingAddButton
                    {...FOCUS_FALLBACK}
                    aria-disabled={full || undefined}
                    aria-describedby={addDescribedBy}
                    className={INACTIVE_CONTROL_CLASS}
                    onClick={() => !full && setAdding(true)}
                  >
                    New emoji
                  </SettingAddButton>
                  <Button
                    asChild
                    variant="outline"
                    size="sm"
                    className={cn(SETTING_CONTROL_HEIGHT, INACTIVE_CONTROL_CLASS)}
                  >
                    <Link
                      to={emojiImportSearch(searchParams, NEW_EMOJI_IMPORT)}
                      state={linkHistory.state}
                      aria-disabled={full || undefined}
                      aria-describedby={addDescribedBy}
                      onClick={(event) => full && event.preventDefault()}
                    >
                      <FolderDown className="mr-1 h-3.5 w-3.5" aria-hidden />
                      Import pack
                    </Link>
                  </Button>
                </SettingActions>
              )
            )
          }
        >
          {(custom.length > EMOJI_FILTER_THRESHOLD || filter !== "") && (
            <div className="pb-1 pt-2">
              <label htmlFor={filterId} className="sr-only">
                Filter emoji
              </label>
              <Input
                id={filterId}
                type="search"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder="Name or pack"
                className={SETTING_CONTROL_HEIGHT}
              />
            </div>
          )}
          {custom.length === 0 && <p className={cn("py-2", SETTING_MUTED_NOTE_TEXT)}>No custom emoji yet.</p>}
          {custom.length > 0 && query !== "" && shown.length === 0 && (
            <p className={cn("py-2", SETTING_MUTED_NOTE_TEXT)}>No matches.</p>
          )}
          {custom.length > 0 && !packed && (
            <ul aria-labelledby={settingIds(SETTING).label} className={SETTING_ITEM_DIVIDERS}>
              {shown.map(item)}
            </ul>
          )}
          {packed &&
            groupByPack(shown).map((group) => {
              const key = group.pack?.url ?? ""
              return (
                <EmojiGroup
                  key={key}
                  pack={group.pack}
                  count={group.emojis.length}
                  onCheck={viewer.canAdd ? checkPack : undefined}
                  checkingUrl={checkingUrl}
                  onRemove={
                    group.pack && canRemovePack(group.pack)
                      ? (pack, button) =>
                          setConfirm({
                            kind: "pack",
                            url: pack.url,
                            label: packLabel(pack),
                            count: custom.filter((e) => e.pack?.url === pack.url).length,
                            button,
                          })
                      : undefined
                  }
                  removing={removePackMutation.isPending}
                  open={!collapsed.has(key)}
                  onOpenChange={(open) =>
                    setCollapsed((current) => {
                      const next = new Set(current)
                      if (open) next.delete(key)
                      else next.add(key)
                      return next
                    })
                  }
                >
                  {group.emojis.map(item)}
                </EmojiGroup>
              )
            })}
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

      {viewer.canAdd && (
        <EmojiImportDialog workspaceId={workspaceId} emojis={custom} canChange={canRemove} nameContext={nameContext} />
      )}

      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmTitle}</AlertDialogTitle>
            <AlertDialogDescription>{confirmDescription}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={confirmRemoval}
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsSection>
  )
}

interface PackGroup {
  /** Null for emoji uploaded by hand. */
  pack: EmojiPack | null
  emojis: EmojiEntry[]
}

/** Emoji uploaded by hand first, then each pack by its link; emoji keep their order. */
function groupByPack(emojis: EmojiEntry[]): PackGroup[] {
  const groups = new Map<string, PackGroup>()
  for (const emoji of emojis) {
    const key = emoji.pack?.url ?? ""
    const group = groups.get(key) ?? { pack: emoji.pack ?? null, emojis: [] }
    group.emojis.push(emoji)
    groups.set(key, group)
  }
  return [...groups.entries()].sort(([a], [b]) => a.localeCompare(b, "en")).map(([, group]) => group)
}

function EmojiGroup({
  pack,
  count,
  onCheck,
  checkingUrl,
  onRemove,
  removing,
  open,
  onOpenChange,
  children,
}: {
  pack: EmojiPack | null
  count: number
  /** Reads the pack's link again; absent for a viewer who can't add emoji. */
  onCheck?: (pack: EmojiPack) => void
  /** The link of the pack being read again, this one or another; no pack can be checked meanwhile. */
  checkingUrl: string | null
  /** Absent unless the viewer may remove every emoji of the pack. */
  onRemove?: (pack: EmojiPack, button: HTMLElement) => void
  removing: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  children: ReactNode
}) {
  const headingId = useId()
  const actions = useRef<HTMLButtonElement>(null)
  const repository = pack?.repository
  const { name, path } = pack ? packName(pack) : { name: "Uploaded", path: "" }
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} role="group" aria-labelledby={headingId} className="pt-2">
      <div className="flex items-center gap-1">
        <h4 id={headingId} className="min-w-0 flex-1">
          <CollapsibleTrigger
            className={cn(
              "group flex min-h-9 w-full items-center gap-1.5 rounded-sm text-left transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none [@media(pointer:coarse)]:min-h-11",
              SETTING_MUTED_NOTE_TEXT
            )}
          >
            <ChevronRight
              aria-hidden
              className="size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none"
            />
            <span className="flex min-w-0 items-baseline">
              {pack && <ExternalLinkIcon provider={repository ? "github" : null} faviconSrc={null} />}
              <span className="truncate font-medium text-foreground">{name}</span>
              {path && <span className="truncate">/{path}</span>}
            </span>
            <span className="shrink-0 tabular-nums">{count}</span>
          </CollapsibleTrigger>
        </h4>
        {pack && onCheck && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className={cn(SETTING_ICON_BUTTON, "text-muted-foreground hover:text-foreground")}
            aria-label={`Check ${name} for updates`}
            disabled={checkingUrl !== null}
            onClick={() => onCheck(pack)}
          >
            <RefreshCw
              aria-hidden
              className={cn(checkingUrl === pack.url && "animate-spin motion-reduce:animate-none")}
            />
          </Button>
        )}
        {pack && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                ref={actions}
                type="button"
                variant="ghost"
                size="icon"
                className={cn(SETTING_ICON_BUTTON, "text-muted-foreground hover:text-foreground")}
                aria-label={`Actions for ${name}`}
              >
                <MoreHorizontal aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem asChild>
                <a href={pack.url} target="_blank" rel="noopener noreferrer">
                  {repository ? "Open on GitHub" : "Open link"}
                </a>
              </DropdownMenuItem>
              {onRemove && (
                <DropdownMenuItem
                  className="text-destructive focus:text-destructive"
                  disabled={removing}
                  onSelect={() => actions.current && onRemove(pack, actions.current)}
                >
                  Remove pack
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <CollapsibleContent asChild>
        <ul aria-labelledby={headingId} className={SETTING_ITEM_DIVIDERS}>
          {children}
        </ul>
      </CollapsibleContent>
    </Collapsible>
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

  const dropRow = useCallback(
    (key: string) =>
      setRows((current) => {
        const row = current.find((r) => r.key === key)
        if (row) URL.revokeObjectURL(row.previewUrl)
        return current.filter((r) => r.key !== key)
      }),
    []
  )

  const rename = useCallback(
    (key: string, name: string) =>
      setRows((current) => current.map((r) => (r.key === key ? { ...r, name, serverError: null } : r))),
    []
  )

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
                rowKey={row.key}
                source={row.file.name}
                image={ACCEPTED_TYPES.includes(row.file.type) ? row.previewUrl : null}
                name={row.name}
                note={`${row.file.name} · ${formatFileSize(row.file.size)}`}
                error={invalid.get(row.key) ?? row.serverError}
                disabled={submitting}
                onRename={rename}
                onRemove={dropRow}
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

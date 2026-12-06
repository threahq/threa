import { memo, useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react"
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom"
import { ArrowRight, Plus } from "lucide-react"
import {
  CUSTOM_EMOJI_MAX_PER_WORKSPACE,
  EMOJI_IMPORT_FAILURES,
  EMOJI_NAME_TAKEN_CODE,
  type EmojiEntry,
  type EmojiImportItem,
} from "@threahq/types"
import { ApiError } from "@/api"
import { useConfirmEmojiImport, useCreateEmojiImport, useEmojiImport } from "@/hooks/use-custom-emoji"
import { useCoverClose } from "@/hooks/use-cover-close"
import { EMOJI_IMPORT_COVER } from "@/lib/covers"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Progress } from "@/components/ui/progress"
import { Skeleton } from "@/components/ui/skeleton"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog"
import { SETTING_CONTROL_HEIGHT, SettingFieldError } from "@/components/settings/setting-primitives"
import { SETTING_ICON_BUTTON, SETTING_MUTED_NOTE_TEXT } from "@/components/settings/setting-text"
import {
  EMOJI_FILTER_THRESHOLD,
  EmojiTile,
  MAX_COUNT_TEXT,
  PENDING_TILE,
  PendingEmojiItem,
  SERVER_ERRORS,
  UNKNOWN_SERVER_ERROR,
  validationError,
  type NameContext,
  type TileImage,
} from "./pending-emoji"

/** The `?emoji-import=` value of the link step; any other value is an import id. */
export const NEW_EMOJI_IMPORT = "new"

/** The current URL's search with the import dialog showing `value`. */
export function emojiImportSearch(params: URLSearchParams, value: string): string {
  const next = new URLSearchParams(params)
  next.set(EMOJI_IMPORT_COVER[0], value)
  return `?${next.toString()}`
}

export function emojiImportErrorText(error: unknown, fallback: string): string {
  if (!ApiError.isApiError(error)) return fallback
  if (error.status === 429) return "Too many imports in a short time. Try again in a few minutes."
  return SERVER_ERRORS[error.code] ?? fallback
}

const SKELETON_ROWS = 3
const BODY_INSET = "px-4 sm:px-6"

export function EmojiImportDialog({
  workspaceId,
  emojis,
  canChange,
  nameContext,
}: {
  workspaceId: string
  /** The workspace's custom emoji. */
  emojis: EmojiEntry[]
  /** Whether the viewer may replace or remove the emoji. */
  canChange: (emoji: EmojiEntry) => boolean
  nameContext: NameContext
}) {
  const [searchParams] = useSearchParams()
  const value = searchParams.get(EMOJI_IMPORT_COVER[0])
  const close = useCoverClose(EMOJI_IMPORT_COVER)
  const [busy, setBusy] = useState(false)

  return (
    <ResponsiveDialog
      open={value !== null}
      onOpenChange={(open) => !open && !busy && close()}
      disableSnapPoints
      historyEntry={false}
    >
      <ResponsiveDialogContent
        // A filtered list changes length with every keystroke; the dialog holds its full height so it never moves.
        className="has-[[data-slot=emoji-import-filter]]:h-[100dvh]"
        desktopClassName="max-w-md sm:flex sm:flex-col"
        drawerClassName="max-h-[92dvh]"
      >
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Import pack</ResponsiveDialogTitle>
        </ResponsiveDialogHeader>
        {value === NEW_EMOJI_IMPORT && (
          <ImportLinkForm workspaceId={workspaceId} busy={busy} onBusyChange={setBusy} onCancel={close} />
        )}
        {value !== null && value !== NEW_EMOJI_IMPORT && (
          <ImportReview
            key={value}
            workspaceId={workspaceId}
            importId={value}
            emojis={emojis}
            canChange={canChange}
            nameContext={nameContext}
            busy={busy}
            onBusyChange={setBusy}
            onClose={close}
          />
        )}
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  )
}

function ImportLinkForm({
  workspaceId,
  busy,
  onBusyChange,
  onCancel,
}: {
  workspaceId: string
  busy: boolean
  onBusyChange: (busy: boolean) => void
  onCancel: () => void
}) {
  const create = useCreateEmojiImport(workspaceId)
  const navigate = useNavigate()
  const location = useLocation()
  const [searchParams] = useSearchParams()
  const [url, setUrl] = useState("")
  const [error, setError] = useState<string | null>(null)
  const inputId = useId()
  const errorId = useId()

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!url.trim() || busy) return
    onBusyChange(true)
    try {
      const created = await create.mutateAsync(url.trim())
      // The link step is spent: the review takes its entry, so Back and close both leave the dialog.
      navigate(emojiImportSearch(searchParams, created.id), { replace: true, state: location.state })
    } catch (failure) {
      setError(emojiImportErrorText(failure, "Couldn't start the import. Try again."))
    } finally {
      onBusyChange(false)
    }
  }

  return (
    <form className="flex min-h-0 flex-1 flex-col" onSubmit={submit} noValidate>
      <ResponsiveDialogBody className="space-y-2 pb-4 pt-1.5">
        <Label htmlFor={inputId}>Pack link</Label>
        <Input
          id={inputId}
          type="url"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          placeholder="https://github.com/owner/repo"
          value={url}
          onChange={(event) => {
            setUrl(event.target.value)
            setError(null)
          }}
          disabled={busy}
          aria-invalid={error !== null || undefined}
          aria-describedby={error ? errorId : undefined}
          className={SETTING_CONTROL_HEIGHT}
        />
        {error && <SettingFieldError id={errorId}>{error}</SettingFieldError>}
      </ResponsiveDialogBody>
      <ResponsiveDialogFooter>
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" className="min-w-24" disabled={!url.trim() || busy}>
          {busy ? "Importing…" : "Import"}
        </Button>
      </ResponsiveDialogFooter>
    </form>
  )
}

function ImportReview({
  workspaceId,
  importId,
  emojis,
  canChange,
  nameContext,
  busy,
  onBusyChange,
  onClose,
}: {
  workspaceId: string
  importId: string
  emojis: EmojiEntry[]
  canChange: (emoji: EmojiEntry) => boolean
  nameContext: NameContext
  busy: boolean
  onBusyChange: (busy: boolean) => void
  onClose: () => void
}) {
  const query = useEmojiImport(workspaceId, importId)
  const confirm = useConfirmEmojiImport(workspaceId, importId)
  const [names, setNames] = useState<Readonly<Record<string, string>>>({})
  // What the viewer switched from its default, by item id, or by emoji id for one gone from the pack.
  const [chosen, setChosen] = useState<Readonly<Record<string, boolean>>>({})
  const [confirmError, setConfirmError] = useState<string | null>(null)
  const [filter, setFilter] = useState("")
  const capId = useId()
  const filterId = useId()
  const rename = useCallback((key: string, name: string) => setNames((current) => ({ ...current, [key]: name })), [])
  const choose = useCallback((key: string, on: boolean) => setChosen((current) => ({ ...current, [key]: on })), [])
  const leaveOut = useCallback((key: string) => choose(key, false), [choose])
  const takeIn = useCallback((key: string) => choose(key, true), [choose])
  const held = useMemo(() => new Map(emojis.map((emoji) => [emoji.id, emoji])), [emojis])

  const review = query.data?.import.status === "review" ? query.data : null
  const listed = review?.items ?? null
  // Confirmed with nothing left to add: reached by confirming here, in another tab, or by returning to a used link.
  const spent =
    listed !== null &&
    listed.some((item) => item.status === "imported") &&
    listed.every((item) => item.status !== "pending" && item.status !== "staged")
  // A second close before the first commits would rewrite the entry underneath instead of this one.
  const left = useRef(false)
  const leave = useCallback(() => {
    if (left.current) return
    left.current = true
    onClose()
  }, [onClose])
  useEffect(() => {
    if (spent) leave()
  }, [spent, leave])

  if (query.isError) {
    return (
      <ImportUnavailable
        reason={emojiImportErrorText(query.error, "Couldn't load this import. Try again.")}
        onClose={onClose}
      />
    )
  }
  const state = query.data
  if (state?.import.status === "failed") {
    return (
      <ImportUnavailable
        reason={
          (state.import.failureCode && SERVER_ERRORS[state.import.failureCode]) ||
          SERVER_ERRORS[EMOJI_IMPORT_FAILURES.FAILED]
        }
        onClose={onClose}
      />
    )
  }

  const nameOf = (item: EmojiImportItem) => names[item.emojiId] ?? item.name
  const isOn = (key: string, byDefault: boolean) => chosen[key] ?? byDefault
  const open = (listed ?? []).filter((item) => item.status !== "imported" && item.status !== "unchanged")
  const fresh = open.filter((item) => !item.replacesEmojiId)
  // A file passed over before stays out until it is taken in; any other new file is in until it is left out.
  const rows = fresh.filter((item) => isOn(item.emojiId, !item.skippedBefore))
  const skipped = fresh.filter((item) => item.status !== "failed" && !isOn(item.emojiId, !item.skippedBefore))
  // Listed once its image is in: a source without content ids only then knows whether the file changed at all.
  const changed = open.flatMap((item) => {
    const emoji = item.replacesEmojiId && item.status !== "pending" ? held.get(item.replacesEmojiId) : undefined
    return emoji ? [{ item, emoji }] : []
  })
  const gone = (review?.import.goneEmojiIds ?? []).flatMap((id) => {
    const emoji = held.get(id)
    return emoji ? [{ id, emoji }] : []
  })

  const selected = rows.filter((item) => item.status !== "failed")
  const replacing = changed.filter(
    ({ item, emoji }) => item.status === "staged" && canChange(emoji) && isOn(item.emojiId, true)
  )
  const removing = gone.filter(({ id, emoji }) => canChange(emoji) && isOn(id, false))
  const replacingIds = new Set(replacing.map(({ item }) => item.emojiId))
  const removingIds = new Set(removing.map(({ id }) => id))
  const named = selected.map((item) => ({ key: item.emojiId, name: nameOf(item) }))
  // The server removes before it adds, so what this confirm removes leaves its name, and its room, to what it adds.
  const kept = emojis.filter((emoji) => !removingIds.has(emoji.id!))
  const context = { ...nameContext, takenNames: new Set(kept.map((emoji) => emoji.shortcode)) }
  const invalid = new Map(named.map((row) => [row.key, validationError(row, named, context)]))
  const room = Math.max(0, CUSTOM_EMOJI_MAX_PER_WORKSPACE - kept.length)
  const overCap = selected.length > room
  const reading =
    selected.some((item) => item.status === "pending") ||
    open.some((item) => item.replacesEmojiId && item.status === "pending")
  const changing = replacing.length + removing.length
  // New files left out here for the first time: confirming remembers them, even with nothing else to confirm.
  const skipping = skipped.filter((item) => !item.skippedBefore).length
  const blocked =
    selected.length + changing + skipping === 0 ||
    reading ||
    overCap ||
    [...invalid.values()].some((error) => error !== null)
  const titled = rows.length > 1 || skipped.length + changed.length + gone.length > 0
  const upToDate = listed !== null && !spent && open.length === 0 && gone.length === 0

  const errorOf = (item: EmojiImportItem): string | null => {
    if (item.status === "failed") return (item.failureCode && SERVER_ERRORS[item.failureCode]) || UNKNOWN_SERVER_ERROR
    const refused = item.failureCode === EMOJI_NAME_TAKEN_CODE && nameOf(item) === item.name
    return invalid.get(item.emojiId) ?? (refused ? SERVER_ERRORS[EMOJI_NAME_TAKEN_CODE] : null)
  }

  const needle = filter.trim().toLowerCase().replace(/:/g, "")
  const matches = (...texts: string[]) => needle === "" || texts.some((text) => text.toLowerCase().includes(needle))
  // A row whose name is refused stays listed: hidden, it would be the unseen reason a confirm cannot go through.
  const shownRows = rows.filter(
    (item) => (item.status !== "failed" && errorOf(item) !== null) || matches(nameOf(item), item.sourceRef)
  )
  const shownChanged = changed.filter(({ item, emoji }) => matches(emoji.shortcode, item.sourceRef))
  const shownSkipped = skipped.filter((item) => matches(nameOf(item), item.sourceRef))
  const shownGone = gone.filter(({ emoji }) => matches(emoji.shortcode))
  const noMatches =
    needle !== "" && shownRows.length + shownChanged.length + shownSkipped.length + shownGone.length === 0
  const filterable = open.length + gone.length > EMOJI_FILTER_THRESHOLD || filter !== ""
  const setAll = (items: EmojiImportItem[], on: boolean) =>
    setChosen((current) => ({ ...current, ...Object.fromEntries(items.map((item) => [item.emojiId, on])) }))

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (blocked || busy) return
    onBusyChange(true)
    setConfirmError(null)
    try {
      const sent = new Set(selected.map((item) => item.emojiId))
      const result = await confirm.mutateAsync({
        items: [
          ...selected.map((item) => ({ emojiId: item.emojiId, name: nameOf(item) })),
          ...replacing.map(({ item }) => ({ emojiId: item.emojiId, name: item.name })),
        ],
        remove: removing.map(({ id }) => id),
      })
      const refused = result.items.some(
        (item) => sent.has(item.emojiId) && item.status === "staged" && item.failureCode === EMOJI_NAME_TAKEN_CODE
      )
      if (!refused) leave()
    } catch (failure) {
      setConfirmError(emojiImportErrorText(failure, UNKNOWN_SERVER_ERROR))
    } finally {
      onBusyChange(false)
    }
  }

  return (
    <form className="flex min-h-0 flex-1 flex-col" onSubmit={submit} noValidate>
      <ImportProgress items={listed} foundCount={state?.import.foundCount ?? null} />
      {filterable && (
        <div data-slot="emoji-import-filter" className={cn(BODY_INSET, "pb-2")}>
          <label htmlFor={filterId} className="sr-only">
            Filter images
          </label>
          <Input
            id={filterId}
            type="search"
            placeholder="Name or file"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            disabled={busy}
            className={SETTING_CONTROL_HEIGHT}
          />
        </div>
      )}
      <ResponsiveDialogBody className="min-h-0 space-y-3 pb-4 pt-1.5">
        {listed === null && (
          <ul aria-busy>
            {Array.from({ length: SKELETON_ROWS }, (_, index) => (
              <PendingEmojiSkeleton key={index} />
            ))}
          </ul>
        )}
        {upToDate && <p className={SETTING_MUTED_NOTE_TEXT}>Nothing has changed in this pack.</p>}
        {noMatches && <p className={SETTING_MUTED_NOTE_TEXT}>No matches.</p>}
        {shownRows.length > 0 && (
          <ReviewSection
            title={titled ? "New" : null}
            count={shownRows.length}
            action={
              shownRows.length > 1 && (
                <SectionAction disabled={busy} onClick={() => setAll(shownRows, false)}>
                  Skip all
                </SectionAction>
              )
            }
          >
            {shownRows.map((item) => (
              <PendingEmojiItem
                key={item.emojiId}
                rowKey={item.emojiId}
                source={item.sourceRef}
                image={tileImage(item)}
                name={nameOf(item)}
                note={item.sourceRef}
                error={errorOf(item)}
                disabled={busy}
                readOnly={item.status === "failed"}
                onRename={rename}
                onRemove={leaveOut}
              />
            ))}
          </ReviewSection>
        )}
        {shownChanged.length > 0 && (
          <ReviewSection title="Changed" count={shownChanged.length}>
            {shownChanged.map(({ item, emoji }) => (
              <HeldEmojiItem
                key={item.emojiId}
                rowKey={item.emojiId}
                emoji={emoji}
                replacement={item.imageUrl}
                action="Replace"
                note={item.sourceRef}
                error={item.status === "failed" ? errorOf(item) : null}
                permitted={canChange(emoji)}
                checked={replacingIds.has(item.emojiId)}
                disabled={busy}
                onCheckedChange={choose}
              />
            ))}
          </ReviewSection>
        )}
        {shownSkipped.length > 0 && (
          <ReviewSection
            title="Skipped"
            count={shownSkipped.length}
            action={
              shownSkipped.length > 1 && (
                <SectionAction disabled={busy} onClick={() => setAll(shownSkipped, true)}>
                  Add all
                </SectionAction>
              )
            }
          >
            {shownSkipped.map((item) => (
              <SkippedEmojiItem
                key={item.emojiId}
                rowKey={item.emojiId}
                source={item.sourceRef}
                image={tileImage(item)}
                name={nameOf(item)}
                disabled={busy}
                onAdd={takeIn}
              />
            ))}
          </ReviewSection>
        )}
        {shownGone.length > 0 && (
          <ReviewSection
            title="No longer in the pack"
            count={shownGone.length}
            note="Messages that use a removed emoji show its name as text."
          >
            {shownGone.map(({ id, emoji }) => (
              <HeldEmojiItem
                key={id}
                rowKey={id}
                emoji={emoji}
                action="Remove"
                note={null}
                error={null}
                permitted={canChange(emoji)}
                checked={removingIds.has(id)}
                disabled={busy}
                onCheckedChange={choose}
              />
            ))}
          </ReviewSection>
        )}
        {overCap && (
          <SettingFieldError id={capId}>
            {`A workspace holds up to ${MAX_COUNT_TEXT} emoji. There's room for ${room} more.`}
          </SettingFieldError>
        )}
        {confirmError && <SettingFieldError>{confirmError}</SettingFieldError>}
      </ResponsiveDialogBody>
      <ResponsiveDialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
          {upToDate ? "Close" : "Cancel"}
        </Button>
        {!upToDate && (
          <Button
            type="submit"
            className="min-w-24"
            disabled={blocked || busy}
            aria-describedby={overCap ? capId : undefined}
          >
            {submitLabel({ busy, adding: selected.length, changing, skipping })}
          </Button>
        )}
      </ResponsiveDialogFooter>
    </form>
  )
}

/**
 * A confirm that only adds says how many; one that also replaces or removes counts every change. One with nothing
 * but new files left out says it skips them.
 */
function submitLabel({
  busy,
  adding,
  changing,
  skipping,
}: {
  busy: boolean
  adding: number
  changing: number
  skipping: number
}): string {
  if (adding + changing === 0 && skipping > 0) return busy ? "Skipping…" : `Skip ${skipping}`
  if (changing === 0) {
    if (busy) return "Adding…"
    return adding > 0 ? `Add ${adding}` : "Add"
  }
  if (busy) return "Applying…"
  const changes = adding + changing
  return `Apply ${changes} ${changes === 1 ? "change" : "changes"}`
}

function tileImage(item: EmojiImportItem): TileImage {
  return item.status === "pending" ? "loading" : item.imageUrl
}

/** The height a section's heading row holds, with or without its action. */
const SECTION_ACTION_HEIGHT = "min-h-9 [@media(pointer:coarse)]:min-h-11"

/**
 * One kind of decision in a review. Untitled only when it is the single kind there and has no bulk action to hold,
 * where a heading would say nothing.
 */
function ReviewSection({
  title,
  count,
  note,
  action,
  children,
}: {
  title: string | null
  count: number
  note?: string
  action?: ReactNode
  children: ReactNode
}) {
  const headingId = useId()
  if (title === null) return <ul>{children}</ul>
  return (
    <section aria-labelledby={headingId}>
      <div className={cn("flex items-center justify-between gap-3", SECTION_ACTION_HEIGHT)}>
        <h3 id={headingId} className={cn("flex items-baseline gap-1.5", SETTING_MUTED_NOTE_TEXT)}>
          <span className="font-medium text-foreground">{title}</span>
          <span className="tabular-nums">{count}</span>
        </h3>
        {action}
      </div>
      {note && <p className={SETTING_MUTED_NOTE_TEXT}>{note}</p>}
      <ul aria-labelledby={headingId}>{children}</ul>
    </section>
  )
}

/** What a section's heading does to every row it lists. */
function SectionAction({
  disabled,
  onClick,
  children,
}: {
  disabled: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={cn("-mr-3", SECTION_ACTION_HEIGHT)}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  )
}

const HELD_ROW = "flex min-h-11 items-center gap-3 py-2"

/** A new file that stays out of this confirm unless it is taken in. */
const SkippedEmojiItem = memo(function SkippedEmojiItem({
  rowKey,
  source,
  image,
  name,
  disabled,
  onAdd,
}: {
  rowKey: string
  source: string
  image: TileImage
  name: string
  disabled: boolean
  onAdd: (rowKey: string) => void
}) {
  return (
    <li data-slot="skipped-emoji" className={HELD_ROW}>
      <EmojiTile image={image} />
      <div className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">:{name}:</span>
        <span className={cn("block truncate", SETTING_MUTED_NOTE_TEXT)}>{source}</span>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className={cn(SETTING_ICON_BUTTON, "text-muted-foreground hover:text-foreground")}
        aria-label={`Add ${source}`}
        disabled={disabled}
        onClick={() => onAdd(rowKey)}
      >
        <Plus aria-hidden />
      </Button>
    </li>
  )
})

/**
 * An emoji the workspace already has, and what the pack now asks of it: `replacement` is the image its file holds
 * now, absent for an emoji whose file is gone. Nothing happens to it unless its box is ticked.
 */
const HeldEmojiItem = memo(function HeldEmojiItem({
  rowKey,
  emoji,
  replacement,
  action,
  note,
  error,
  permitted,
  checked,
  disabled,
  onCheckedChange,
}: {
  rowKey: string
  emoji: EmojiEntry
  replacement?: TileImage
  action: "Replace" | "Remove"
  note: string | null
  error: string | null
  permitted: boolean
  checked: boolean
  disabled: boolean
  onCheckedChange: (rowKey: string, checked: boolean) => void
}) {
  const token = `:${emoji.shortcode}:`
  const reason = permitted ? null : "Only its uploader or an admin can change it."
  return (
    <li data-slot="held-emoji" className={HELD_ROW}>
      <EmojiTile image={emoji.imageUrl ?? null} />
      {replacement !== undefined && (
        <>
          <ArrowRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <EmojiTile image={replacement} />
        </>
      )}
      <div className="min-w-0 flex-1">
        <span className="block text-sm font-medium leading-snug [overflow-wrap:anywhere]">{token}</span>
        {error && <SettingFieldError>{error}</SettingFieldError>}
        {!error && (reason ?? note) && (
          <span className={cn("block", !reason && "truncate", SETTING_MUTED_NOTE_TEXT)}>{reason ?? note}</span>
        )}
      </div>
      <label className="flex min-h-9 shrink-0 items-center gap-2 text-sm [@media(pointer:coarse)]:min-h-11">
        <Checkbox
          aria-label={`${action} ${token}`}
          checked={checked}
          disabled={disabled || !permitted || error !== null}
          onCheckedChange={(next) => onCheckedChange(rowKey, next === true)}
        />
        {action}
      </label>
    </li>
  )
})

/**
 * How far the read has got: nothing until the source is listed, then how many images are in. It holds its height
 * from first paint to done, so the list under it never moves.
 */
function ImportProgress({ items, foundCount }: { items: EmojiImportItem[] | null; foundCount: number | null }) {
  const total = items?.length ?? 0
  const read = items?.filter((item) => item.status !== "pending").length ?? 0
  const done = items !== null && read === total
  const unchanged = items?.filter((item) => item.status === "unchanged").length ?? 0
  const truncated = foundCount !== null && foundCount > total
  const left = items?.filter((item) => item.status !== "imported" && item.status !== "unchanged").length ?? 0
  let status = ""
  if (items !== null && !done) status = `${read} of ${total}`
  if (done) {
    status = [left > 0 && `${left} ${left === 1 ? "image" : "images"}`, unchanged > 0 && `${unchanged} unchanged`]
      .filter(Boolean)
      .join(" · ")
  }
  return (
    <div className={cn(BODY_INSET, "space-y-1.5 pb-2")}>
      <div className={cn("flex min-h-5 items-baseline justify-between gap-3 tabular-nums", SETTING_MUTED_NOTE_TEXT)}>
        <span aria-live="polite">{status}</span>
        {truncated && <span>{`Found ${foundCount! - unchanged}, showing ${total - unchanged}`}</span>}
      </div>
      <Progress
        aria-label="Images read"
        value={(read / Math.max(1, total)) * 100}
        className={cn("h-1", done && "invisible")}
      />
    </div>
  )
}

function ImportUnavailable({ reason, onClose }: { reason: string; onClose: () => void }) {
  const [searchParams] = useSearchParams()
  const location = useLocation()
  return (
    <>
      <ResponsiveDialogBody className="pb-4 pt-1.5">
        <SettingFieldError>{reason}</SettingFieldError>
      </ResponsiveDialogBody>
      <ResponsiveDialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          Close
        </Button>
        <Button asChild className="min-w-24">
          <Link to={emojiImportSearch(searchParams, NEW_EMOJI_IMPORT)} replace state={location.state}>
            Try another link
          </Link>
        </Button>
      </ResponsiveDialogFooter>
    </>
  )
}

function PendingEmojiSkeleton() {
  return (
    <li aria-hidden className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2">
      <Skeleton className={cn(PENDING_TILE, "row-span-2")} />
      <Skeleton className={SETTING_CONTROL_HEIGHT} />
      <span className="size-9" />
      <Skeleton className="col-span-2 col-start-2 h-3 w-2/5" />
    </li>
  )
}

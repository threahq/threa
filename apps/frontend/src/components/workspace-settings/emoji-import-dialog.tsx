import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react"
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom"
import {
  CUSTOM_EMOJI_MAX_PER_WORKSPACE,
  EMOJI_IMPORT_FAILURES,
  EMOJI_NAME_TAKEN_CODE,
  type EmojiImportItem,
} from "@threahq/types"
import { ApiError } from "@/api"
import { useConfirmEmojiImport, useCreateEmojiImport, useEmojiImport } from "@/hooks/use-custom-emoji"
import { useCoverClose } from "@/hooks/use-cover-close"
import { EMOJI_IMPORT_COVER } from "@/lib/covers"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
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
import { SETTING_MUTED_NOTE_TEXT } from "@/components/settings/setting-text"
import {
  MAX_COUNT_TEXT,
  PENDING_TILE,
  PendingEmojiItem,
  SERVER_ERRORS,
  UNKNOWN_SERVER_ERROR,
  validationError,
  type NameContext,
} from "./pending-emoji"

/** The `?emoji-import=` value of the link step; any other value is an import id. */
export const NEW_EMOJI_IMPORT = "new"

/** The current URL's search with the import dialog showing `value`. */
export function emojiImportSearch(params: URLSearchParams, value: string): string {
  const next = new URLSearchParams(params)
  next.set(EMOJI_IMPORT_COVER[0], value)
  return `?${next.toString()}`
}

function errorText(error: unknown, fallback: string): string {
  if (!ApiError.isApiError(error)) return fallback
  if (error.status === 429) return "Too many imports in a short time. Try again in a few minutes."
  return SERVER_ERRORS[error.code] ?? fallback
}

const SKELETON_ROWS = 3
const BODY_INSET = "px-4 sm:px-6"

export function EmojiImportDialog({
  workspaceId,
  existingCount,
  nameContext,
}: {
  workspaceId: string
  existingCount: number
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
      <ResponsiveDialogContent desktopClassName="max-w-md sm:flex sm:flex-col" drawerClassName="max-h-[92dvh]">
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
            existingCount={existingCount}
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
      setError(errorText(failure, "Couldn't start the import. Try again."))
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
  existingCount,
  nameContext,
  busy,
  onBusyChange,
  onClose,
}: {
  workspaceId: string
  importId: string
  existingCount: number
  nameContext: NameContext
  busy: boolean
  onBusyChange: (busy: boolean) => void
  onClose: () => void
}) {
  const query = useEmojiImport(workspaceId, importId)
  const confirm = useConfirmEmojiImport(workspaceId, importId)
  const [names, setNames] = useState<Readonly<Record<string, string>>>({})
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set())
  const [confirmError, setConfirmError] = useState<string | null>(null)
  const capId = useId()
  const rename = useCallback((key: string, name: string) => setNames((current) => ({ ...current, [key]: name })), [])
  const remove = useCallback((key: string) => setRemoved((current) => new Set(current).add(key)), [])

  const listed = query.data?.import.status === "review" ? query.data.items : null
  // Confirmed with nothing left to add: reached by confirming here, in another tab, or by returning to a used link.
  const spent =
    listed !== null &&
    listed.some((item) => item.status === "imported") &&
    listed.every((item) => item.status === "imported" || item.status === "failed")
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
      <ImportUnavailable reason={errorText(query.error, "Couldn't load this import. Try again.")} onClose={onClose} />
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
  const rows = (listed ?? []).filter((item) => item.status !== "imported" && !removed.has(item.emojiId))
  const selected = rows.filter((item) => item.status !== "failed")
  const named = selected.map((item) => ({ key: item.emojiId, name: nameOf(item) }))
  const invalid = new Map(named.map((row) => [row.key, validationError(row, named, nameContext)]))
  const room = Math.max(0, CUSTOM_EMOJI_MAX_PER_WORKSPACE - existingCount)
  const overCap = selected.length > room
  const reading = selected.some((item) => item.status === "pending")
  const addLabel = selected.length > 0 ? `Add ${selected.length}` : "Add"
  const blocked = selected.length === 0 || reading || overCap || [...invalid.values()].some((error) => error !== null)

  const errorOf = (item: EmojiImportItem): string | null => {
    if (item.status === "failed") return (item.failureCode && SERVER_ERRORS[item.failureCode]) || UNKNOWN_SERVER_ERROR
    const refused = item.failureCode === EMOJI_NAME_TAKEN_CODE && nameOf(item) === item.name
    return invalid.get(item.emojiId) ?? (refused ? SERVER_ERRORS[EMOJI_NAME_TAKEN_CODE] : null)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (blocked || busy) return
    onBusyChange(true)
    setConfirmError(null)
    try {
      const sent = new Set(selected.map((item) => item.emojiId))
      const result = await confirm.mutateAsync(selected.map((item) => ({ emojiId: item.emojiId, name: nameOf(item) })))
      const refused = result.items.some(
        (item) => sent.has(item.emojiId) && item.status === "staged" && item.failureCode === EMOJI_NAME_TAKEN_CODE
      )
      if (!refused) leave()
    } catch (failure) {
      setConfirmError(errorText(failure, UNKNOWN_SERVER_ERROR))
    } finally {
      onBusyChange(false)
    }
  }

  return (
    <form className="flex min-h-0 flex-1 flex-col" onSubmit={submit} noValidate>
      <ImportProgress items={listed} foundCount={state?.import.foundCount ?? null} />
      <ResponsiveDialogBody className="min-h-0 pb-4 pt-1.5">
        <ul aria-busy={listed === null || undefined}>
          {listed === null
            ? Array.from({ length: SKELETON_ROWS }, (_, index) => <PendingEmojiSkeleton key={index} />)
            : rows.map((item) => (
                <PendingEmojiItem
                  key={item.emojiId}
                  rowKey={item.emojiId}
                  source={item.sourceRef}
                  image={item.status === "pending" ? "loading" : item.imageUrl}
                  name={nameOf(item)}
                  note={item.sourceRef}
                  error={errorOf(item)}
                  disabled={busy}
                  readOnly={item.status === "failed"}
                  onRename={rename}
                  onRemove={remove}
                />
              ))}
        </ul>
        {overCap && (
          <SettingFieldError id={capId}>
            {`A workspace holds up to ${MAX_COUNT_TEXT} emoji. There's room for ${room} more.`}
          </SettingFieldError>
        )}
        {confirmError && <SettingFieldError>{confirmError}</SettingFieldError>}
      </ResponsiveDialogBody>
      <ResponsiveDialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button
          type="submit"
          className="min-w-24"
          disabled={blocked || busy}
          aria-describedby={overCap ? capId : undefined}
        >
          {busy ? "Adding…" : addLabel}
        </Button>
      </ResponsiveDialogFooter>
    </form>
  )
}

/**
 * How far the read has got: nothing until the source is listed, then how many images are in. It holds its height
 * from first paint to done, so the list under it never moves.
 */
function ImportProgress({ items, foundCount }: { items: EmojiImportItem[] | null; foundCount: number | null }) {
  const total = items?.length ?? 0
  const read = items?.filter((item) => item.status !== "pending").length ?? 0
  const done = items !== null && read === total
  const truncated = foundCount !== null && foundCount > total
  const left = items?.filter((item) => item.status !== "imported").length ?? 0
  let status = ""
  if (items !== null) status = done ? `${left} ${left === 1 ? "image" : "images"}` : `${read} of ${total}`
  return (
    <div className={cn(BODY_INSET, "space-y-1.5 pb-2")}>
      <div className={cn("flex min-h-5 items-baseline justify-between gap-3 tabular-nums", SETTING_MUTED_NOTE_TEXT)}>
        <span aria-live="polite">{status}</span>
        {truncated && <span>{`Found ${foundCount}, showing the first ${total}`}</span>}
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

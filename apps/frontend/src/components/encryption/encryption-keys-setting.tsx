import { useEffect, useState, type ReactNode } from "react"
import { useNavigate, useParams } from "react-router-dom"
import { Lock, LockOpen, Plus, ShieldAlert } from "@/components/icons"
import { toast } from "sonner"
import { useAuth } from "@/auth"
import { ApiError } from "@/api/client"
import { E2eKeyErrorCodes } from "@/api/e2e-keys"
import { Button } from "@/components/ui/button"
import {
  ResponsiveDialog,
  ResponsiveDialogBody,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/ui/responsive-dialog"
import {
  SETTING_CONTROL_HEIGHT,
  SETTING_ITEM_DIVIDERS,
  SettingActions,
  SettingAddButton,
  SettingControlSkeleton,
  SettingDependents,
  SettingEmptyNote,
  SettingFieldError,
  SettingGroupBand,
  SettingRemoveButton,
  SettingRow,
  SwitchSetting,
  settingIds,
} from "@/components/settings/setting-primitives"
import { SETTING_MUTED_NOTE_TEXT } from "@/components/settings/setting-text"
import { settingDef } from "@/components/settings/settings-registry"
import { usePreferencesOptional } from "@/contexts/preferences-context"
import { formatDisplayDate } from "@/lib/dates"
import { cn } from "@/lib/utils"
import { isWebAuthnAvailable } from "@/lib/crypto/passkey"
import { useCreateEncryptedScratchpad } from "@/hooks/use-create-encrypted-scratchpad"
import {
  ResponsiveAlertDialog,
  ResponsiveAlertDialogAction,
  ResponsiveAlertDialogCancel,
  ResponsiveAlertDialogContent,
  ResponsiveAlertDialogDescription,
  ResponsiveAlertDialogFooter,
  ResponsiveAlertDialogHeader,
  ResponsiveAlertDialogTitle,
} from "@/components/ui/responsive-alert-dialog"
import { useWorkspaceUsers } from "@/stores/workspace-store"
import {
  addPasskey,
  lock,
  refreshE2eKeyRing,
  regenerateRecoveryCode,
  removeSlot,
  revokeKeyForUser,
  setDeviceTrust,
  setPassphrase,
  useE2eSession,
  useE2eUnlockSlots,
  type E2eSessionStatus,
  type E2eUnlockSlotSummary,
} from "@/stores/e2e-session-store"
import { useE2eUnlock } from "./e2e-unlock-provider"
import { NewPassphraseFields, newPassphraseReady } from "./new-passphrase-fields"
import { RecoveryCodePanel } from "./recovery-code-panel"
import { passkeyFailureMessage, useRegisterPasskey } from "./use-register-passkey"

const STATE_SENTENCE: Record<E2eSessionStatus, string> = {
  unknown: "Checking…",
  "no-key": "Not set up.",
  locked: "Locked.",
  unlocking: "Unlocking…",
  unlocked: "Unlocked on this device.",
}

function encryptionDescription(status: E2eSessionStatus) {
  return `${STATE_SENTENCE[status]} ${settingDef("encryption").description}`
}

const LOCKED_REASON: Record<Exclude<E2eSessionStatus, "unlocked" | "unknown">, string> = {
  "no-key": "Set up encryption first.",
  locked: "Unlock encryption to change this.",
  unlocking: "Wait for encryption to finish unlocking.",
}

const LAST_WAY_TO_UNLOCK = "Add another passkey or a passphrase first, so you can still unlock."

type RingRow = "passkeys" | "passphrase" | "recovery"

type Confirmation =
  | { kind: "remove-passkey"; slot: E2eUnlockSlotSummary }
  | { kind: "remove-passphrase"; slot: E2eUnlockSlotSummary }
  | { kind: "replace-recovery" }

function confirmationCopy(confirmation: Confirmation) {
  if (confirmation.kind === "replace-recovery") {
    return {
      title: "Create a new recovery code?",
      description: "Your current recovery code stops working as soon as the new one is created.",
      action: "Create new code",
    }
  }
  if (confirmation.kind === "remove-passphrase") {
    return {
      title: "Remove your passphrase?",
      description: "You won't be able to unlock with it anymore. Your passkeys and recovery code keep working.",
      action: "Remove passphrase",
    }
  }
  return {
    title: `Remove ${confirmation.slot.label ?? "this passkey"}?`,
    description: "It won't unlock encryption anymore. Your other ways to unlock keep working.",
    action: "Remove passkey",
  }
}

function ringErrorMessage(err: unknown, fallback: string): string | null {
  if (!ApiError.isApiError(err)) return passkeyFailureMessage(err, fallback)
  if (err.code === E2eKeyErrorCodes.LAST_UNLOCK_SLOT) return LAST_WAY_TO_UNLOCK
  if (err.code === E2eKeyErrorCodes.KEY_MISMATCH) {
    return "Your encryption key changed on another device. Unlock again to continue."
  }
  if (err.code === E2eKeyErrorCodes.SLOT_EXISTS) return "That passkey can already unlock encryption."
  return fallback
}

interface EncryptionKeysProps {
  workspaceId: string
  userId: string
}

function EncryptionKeys({ workspaceId, userId }: EncryptionKeysProps) {
  const session = useE2eSession(workspaceId, userId)
  const slots = useE2eUnlockSlots(workspaceId, userId)
  const { openSetup, openUnlock } = useE2eUnlock()
  const navigate = useNavigate()
  const preferences = usePreferencesOptional()?.preferences ?? undefined
  const registerPasskey = useRegisterPasskey(workspaceId, userId)
  const createEncryptedScratchpad = useCreateEncryptedScratchpad(workspaceId, userId)
  const [creating, setCreating] = useState(false)
  const [revokeOpen, setRevokeOpen] = useState(false)
  const [revoking, setRevoking] = useState(false)
  const [trustPending, setTrustPending] = useState(false)
  const [pendingRow, setPendingRow] = useState<RingRow | null>(null)
  const [rowError, setRowError] = useState<{ row: RingRow; message: string } | null>(null)
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const [passphraseEditorOpen, setPassphraseEditorOpen] = useState(false)
  const [newPassphrase, setNewPassphrase] = useState("")
  const [confirmPassphrase, setConfirmPassphrase] = useState("")
  const [shownRecoveryCode, setShownRecoveryCode] = useState<string | null>(null)
  const [recoverySaved, setRecoverySaved] = useState(false)

  useEffect(() => {
    void refreshE2eKeyRing(workspaceId, userId).catch(() => {})
  }, [workspaceId, userId])

  const status = session.status
  const isUnlocked = status === "unlocked"
  const passkeys = slots.filter((slot) => slot.kind === "passkey")
  const passphraseSlot = slots.find((slot) => slot.kind === "passphrase")
  const recoverySlot = slots.find((slot) => slot.kind === "recovery")
  const unlockSlotCount = passkeys.length + (passphraseSlot ? 1 : 0)
  const lockedReason = status === "unlocked" || status === "unknown" ? undefined : LOCKED_REASON[status]
  const manageDisabled = !isUnlocked || pendingRow !== null
  const formatDate = (iso: string) => formatDisplayDate(new Date(iso), preferences)
  const errorFor = (row: RingRow) => (rowError?.row === row ? rowError.message : null)

  const runRingChange = async <T,>(
    row: RingRow,
    change: () => Promise<T>,
    fallback: string
  ): Promise<{ value: T } | null> => {
    setPendingRow(row)
    setRowError(null)
    try {
      return { value: await change() }
    } catch (err) {
      const message = ringErrorMessage(err, fallback)
      if (message) setRowError({ row, message })
      return null
    } finally {
      setPendingRow(null)
    }
  }

  const handleAddPasskey = () =>
    runRingChange(
      "passkeys",
      async () => addPasskey(workspaceId, userId, await registerPasskey()),
      "Couldn't add the passkey. Try again."
    )

  const handleSavePassphrase = async () => {
    if (!newPassphraseReady(newPassphrase, confirmPassphrase)) return
    const saved = await runRingChange(
      "passphrase",
      () => setPassphrase(workspaceId, userId, newPassphrase),
      "Couldn't save the passphrase. Try again."
    )
    if (!saved) return
    setPassphraseEditorOpen(false)
    setNewPassphrase("")
    setConfirmPassphrase("")
  }

  const createRecoveryCode = async () => {
    const created = await runRingChange(
      "recovery",
      () => regenerateRecoveryCode(workspaceId, userId),
      "Couldn't confirm the new recovery code. Your old code may no longer work, so create a new one."
    )
    if (!created) return
    setRecoverySaved(false)
    setShownRecoveryCode(created.value)
  }

  const requestRemoval = (slot: E2eUnlockSlotSummary) => {
    const row: RingRow = slot.kind === "passkey" ? "passkeys" : "passphrase"
    if (unlockSlotCount <= 1) {
      setRowError({ row, message: LAST_WAY_TO_UNLOCK })
      return
    }
    setRowError(null)
    setConfirmation(slot.kind === "passkey" ? { kind: "remove-passkey", slot } : { kind: "remove-passphrase", slot })
  }

  const handleConfirm = async () => {
    const current = confirmation
    setConfirmation(null)
    if (!current) return
    if (current.kind === "replace-recovery") {
      await createRecoveryCode()
      return
    }
    await runRingChange(
      current.kind === "remove-passkey" ? "passkeys" : "passphrase",
      () => removeSlot(workspaceId, userId, current.slot.id),
      "Couldn't remove it. Try again."
    )
  }

  const handleTrustChange = async (next: boolean) => {
    setTrustPending(true)
    try {
      await setDeviceTrust(workspaceId, userId, next)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't change whether this device stays unlocked")
    } finally {
      setTrustPending(false)
    }
  }

  const handleCreateScratchpad = async () => {
    setCreating(true)
    try {
      const streamId = await createEncryptedScratchpad(true)
      navigate(`/w/${workspaceId}/s/${streamId}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't create the encrypted scratchpad")
    } finally {
      setCreating(false)
    }
  }

  const handleRevoke = async () => {
    setRevoking(true)
    try {
      await revokeKeyForUser(workspaceId, userId)
      setRevokeOpen(false)
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to revoke key"
      toast.error(message)
    } finally {
      setRevoking(false)
    }
  }

  let actions: ReactNode = null
  if (status === "no-key") {
    actions = (
      <Button variant="outline" className={SETTING_CONTROL_HEIGHT} onClick={() => openSetup()}>
        Set up encryption
      </Button>
    )
  } else if (status === "locked" || status === "unlocking") {
    actions = (
      <SettingActions>
        <Button
          variant="outline"
          className={SETTING_CONTROL_HEIGHT}
          onClick={() => openUnlock()}
          disabled={status === "unlocking"}
        >
          <LockOpen aria-hidden />
          Unlock
        </Button>
        <RevokeButton onClick={() => setRevokeOpen(true)} />
      </SettingActions>
    )
  } else if (status === "unlocked") {
    actions = (
      <SettingActions>
        <Button
          variant="outline"
          className={SETTING_CONTROL_HEIGHT}
          disabled={creating}
          // eslint-disable-next-line threa/no-button-navigation -- creates the scratchpad first; the navigation is the action's result and has no URL until it lands
          onClick={() => void handleCreateScratchpad()}
        >
          <Plus aria-hidden />
          New encrypted scratchpad
        </Button>
        <Button variant="outline" className={SETTING_CONTROL_HEIGHT} onClick={() => void lock(workspaceId, userId)}>
          <Lock aria-hidden />
          Lock now
        </Button>
        <RevokeButton onClick={() => setRevokeOpen(true)} />
      </SettingActions>
    )
  }

  const passkeyIds = settingIds("encryption-passkeys")
  const passphraseIds = settingIds("encryption-passphrase")
  const recoveryIds = settingIds("encryption-recovery-code")
  const loading = status === "unknown"
  const copy = confirmation ? confirmationCopy(confirmation) : null

  let passphraseDescription: string | undefined
  if (!loading && status !== "no-key") {
    passphraseDescription = passphraseSlot
      ? `Set ${formatDate(passphraseSlot.createdAt)}.`
      : "Not set. A passphrase unlocks on any device, even without a passkey."
  }
  let recoveryButtonLabel = recoverySlot ? "Create new code" : "Create a recovery code"
  if (pendingRow === "recovery") recoveryButtonLabel = "Creating…"

  return (
    <>
      <SettingRow setting="encryption" labelFor={false} description={encryptionDescription(status)} control={actions} />

      <SettingDependents parent="encryption">
        <SettingGroupBand label="Ways to unlock">
          <SettingRow
            setting="encryption-passkeys"
            labelFor={false}
            inactive={lockedReason}
            notice={isWebAuthnAvailable() ? undefined : "This browser can't use passkeys."}
            control={
              loading ? (
                <SettingControlSkeleton className="w-36" />
              ) : (
                isWebAuthnAvailable() && (
                  <SettingAddButton
                    disabled={manageDisabled}
                    aria-describedby={lockedReason ? passkeyIds.reason : undefined}
                    onClick={() => void handleAddPasskey()}
                  >
                    {pendingRow === "passkeys" ? "Waiting for your passkey…" : "Add a passkey"}
                  </SettingAddButton>
                )
              )
            }
          >
            {passkeys.length > 0 ? (
              <ul className={SETTING_ITEM_DIVIDERS}>
                {passkeys.map((slot) => (
                  <li key={slot.id} className="flex min-h-11 items-center justify-between gap-2 py-2">
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{slot.label ?? "Passkey"}</span>
                      <span className={cn("block", SETTING_MUTED_NOTE_TEXT)}>Added {formatDate(slot.createdAt)}</span>
                    </span>
                    <SettingRemoveButton
                      label={`Remove ${slot.label ?? "passkey"}`}
                      disabled={manageDisabled}
                      onClick={() => requestRemoval(slot)}
                    />
                  </li>
                ))}
              </ul>
            ) : (
              !loading && status !== "no-key" && <SettingEmptyNote>No passkeys yet.</SettingEmptyNote>
            )}
            {errorFor("passkeys") && <SettingFieldError>{errorFor("passkeys")}</SettingFieldError>}
          </SettingRow>

          <SettingRow
            setting="encryption-passphrase"
            labelFor={false}
            description={passphraseDescription}
            inactive={lockedReason}
            control={
              loading ? (
                <SettingControlSkeleton className="w-36" />
              ) : (
                <SettingActions>
                  <Button
                    variant="outline"
                    className={SETTING_CONTROL_HEIGHT}
                    disabled={manageDisabled}
                    aria-describedby={lockedReason ? passphraseIds.reason : undefined}
                    aria-expanded={passphraseEditorOpen}
                    onClick={() => {
                      setRowError(null)
                      setPassphraseEditorOpen((open) => !open)
                    }}
                  >
                    {passphraseSlot ? "Change" : "Set a passphrase"}
                  </Button>
                  {passphraseSlot && (
                    <Button
                      variant="outline"
                      className={SETTING_CONTROL_HEIGHT}
                      disabled={manageDisabled}
                      onClick={() => requestRemoval(passphraseSlot)}
                    >
                      Remove
                    </Button>
                  )}
                </SettingActions>
              )
            }
          >
            {passphraseEditorOpen && isUnlocked && (
              <form
                className="space-y-3"
                onSubmit={(event) => {
                  event.preventDefault()
                  void handleSavePassphrase()
                }}
              >
                <NewPassphraseFields
                  idPrefix="e2e-settings"
                  passphrase={newPassphrase}
                  confirm={confirmPassphrase}
                  onPassphraseChange={setNewPassphrase}
                  onConfirmChange={setConfirmPassphrase}
                  disabled={pendingRow === "passphrase"}
                  autoFocus
                />
                <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
                  <Button
                    type="button"
                    variant="ghost"
                    className={SETTING_CONTROL_HEIGHT}
                    disabled={pendingRow === "passphrase"}
                    onClick={() => {
                      setPassphraseEditorOpen(false)
                      setNewPassphrase("")
                      setConfirmPassphrase("")
                    }}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    className={SETTING_CONTROL_HEIGHT}
                    disabled={pendingRow === "passphrase" || !newPassphraseReady(newPassphrase, confirmPassphrase)}
                  >
                    {pendingRow === "passphrase" ? "Saving…" : "Save passphrase"}
                  </Button>
                </div>
              </form>
            )}
            {errorFor("passphrase") && <SettingFieldError>{errorFor("passphrase")}</SettingFieldError>}
          </SettingRow>

          <SettingRow
            setting="encryption-recovery-code"
            labelFor={false}
            description={
              recoverySlot
                ? `Created ${formatDate(recoverySlot.createdAt)}. It unlocks if you lose your passkeys and passphrase.`
                : undefined
            }
            inactive={lockedReason}
            notice={
              !loading && status !== "no-key" && !recoverySlot
                ? "You don't have a recovery code. Without one, losing your passkeys and passphrase locks you out for good."
                : undefined
            }
            noticeIcon={ShieldAlert}
            control={
              loading ? (
                <SettingControlSkeleton className="w-36" />
              ) : (
                <Button
                  variant={recoverySlot || status === "no-key" ? "outline" : "default"}
                  className={SETTING_CONTROL_HEIGHT}
                  disabled={manageDisabled}
                  aria-describedby={lockedReason ? recoveryIds.reason : undefined}
                  onClick={() =>
                    recoverySlot ? setConfirmation({ kind: "replace-recovery" }) : void createRecoveryCode()
                  }
                >
                  {recoveryButtonLabel}
                </Button>
              )
            }
          >
            {errorFor("recovery") && <SettingFieldError>{errorFor("recovery")}</SettingFieldError>}
          </SettingRow>
        </SettingGroupBand>

        <SettingGroupBand label="This device">
          <SwitchSetting
            setting="encryption-keep-unlocked"
            checked={isUnlocked && session.deviceTrusted}
            disabled={trustPending}
            loading={loading}
            inactive={lockedReason}
            onCheckedChange={(next) => void handleTrustChange(next)}
          />
        </SettingGroupBand>
      </SettingDependents>

      <ResponsiveAlertDialog open={confirmation !== null} onOpenChange={(next) => !next && setConfirmation(null)}>
        <ResponsiveAlertDialogContent>
          {copy && (
            <>
              <ResponsiveAlertDialogHeader>
                <ResponsiveAlertDialogTitle>{copy.title}</ResponsiveAlertDialogTitle>
                <ResponsiveAlertDialogDescription>{copy.description}</ResponsiveAlertDialogDescription>
              </ResponsiveAlertDialogHeader>
              <ResponsiveAlertDialogFooter>
                <ResponsiveAlertDialogCancel>Cancel</ResponsiveAlertDialogCancel>
                <ResponsiveAlertDialogAction onClick={() => void handleConfirm()}>
                  {copy.action}
                </ResponsiveAlertDialogAction>
              </ResponsiveAlertDialogFooter>
            </>
          )}
        </ResponsiveAlertDialogContent>
      </ResponsiveAlertDialog>

      <ResponsiveDialog open={shownRecoveryCode !== null} onOpenChange={() => {}}>
        <ResponsiveDialogContent hideCloseButton desktopClassName="sm:max-w-md">
          <ResponsiveDialogHeader className="px-6 pt-6">
            <ResponsiveDialogTitle>Save your new recovery code</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>
              Your old code no longer works. You'll only see this one now.
            </ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          <ResponsiveDialogBody className="py-4">
            {shownRecoveryCode && (
              <RecoveryCodePanel
                workspaceId={workspaceId}
                code={shownRecoveryCode}
                saved={recoverySaved}
                onSavedChange={setRecoverySaved}
              />
            )}
          </ResponsiveDialogBody>
          <ResponsiveDialogFooter className="px-6 pb-6">
            <Button size="lg" type="button" disabled={!recoverySaved} onClick={() => setShownRecoveryCode(null)}>
              Done
            </Button>
          </ResponsiveDialogFooter>
        </ResponsiveDialogContent>
      </ResponsiveDialog>

      <ResponsiveAlertDialog open={revokeOpen} onOpenChange={(next) => !revoking && setRevokeOpen(next)}>
        <ResponsiveAlertDialogContent>
          <ResponsiveAlertDialogHeader>
            <ResponsiveAlertDialogTitle>Revoke encryption key?</ResponsiveAlertDialogTitle>
            <ResponsiveAlertDialogDescription>
              Any content already encrypted to this key will become permanently unreadable on every device. Your
              passkeys, passphrase and recovery code stop working, and you'll need to set up encryption again.
            </ResponsiveAlertDialogDescription>
          </ResponsiveAlertDialogHeader>
          <ResponsiveAlertDialogFooter>
            <ResponsiveAlertDialogCancel disabled={revoking}>Keep key</ResponsiveAlertDialogCancel>
            <ResponsiveAlertDialogAction
              onClick={handleRevoke}
              disabled={revoking}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {revoking ? "Revoking…" : "Revoke"}
            </ResponsiveAlertDialogAction>
          </ResponsiveAlertDialogFooter>
        </ResponsiveAlertDialogContent>
      </ResponsiveAlertDialog>
    </>
  )
}

function RevokeButton({ onClick }: { onClick: () => void }) {
  return (
    <Button
      variant="outline"
      className={cn("text-destructive hover:text-destructive", SETTING_CONTROL_HEIGHT)}
      onClick={onClick}
    >
      Revoke key
    </Button>
  )
}

export function EncryptionKeysSetting() {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const { user } = useAuth()
  const workspaceUsers = useWorkspaceUsers(workspaceId ?? "")
  const currentUser = user ? (workspaceUsers.find((u) => u.workosUserId === user.id) ?? null) : null

  if (!workspaceId || !currentUser) {
    return (
      <>
        <SettingRow setting="encryption" labelFor={false} description={encryptionDescription("unknown")} />
        <SettingDependents parent="encryption">
          <SwitchSetting setting="encryption-keep-unlocked" checked={false} loading onCheckedChange={() => {}} />
        </SettingDependents>
      </>
    )
  }

  return <EncryptionKeys workspaceId={workspaceId} userId={currentUser.id} />
}

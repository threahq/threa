import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useNavigate } from "react-router-dom"
import { useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { FileText, Paperclip, Upload, X } from "@/components/icons"
import {
  getPersonaAvatarUrl,
  isPersonaAttachmentMimeAllowed,
  PERSONA_ATTACHMENT_ALLOWED_MIME_PREFIXES,
  PERSONA_ATTACHMENT_ALLOWED_MIME_TYPES,
  PERSONA_ATTACHMENT_MAX_COUNT,
  PERSONA_ATTACHMENT_MAX_SIZE_BYTES,
  PERSONA_DESCRIPTION_MAX_CHARS,
  PERSONA_NAME_MAX_CHARS,
  PERSONA_SLOT_MAX_CHARS,
  PERSONA_SYSTEM_PROMPT_MAX_CHARS,
  DEFAULT_SUBAGENT_MODELS,
  type AgentToolName,
  type JSONContent,
  type PersonaAttachmentContextMode,
  type PersonaConfigResponse,
} from "@threahq/types"
import { ApiError } from "@/api/client"
import type { PersonaCustomConflict, PersonaOverrideConflict } from "@/api"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { MetaLine } from "@/components/ui/meta-line"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { EditorActionBar, RichEditor, type RichEditorHandle } from "@/components/editor"
import { parsePromptMarkdown, serializeToMarkdown } from "@/components/editor/editor-markdown"
import { EmojiField } from "@/components/labels/label-edit-form"
import { PersonaAvatar } from "@/components/persona-avatar"
import { useInputMode } from "@/hooks/use-input-mode"
import { useWorkspaceEmoji } from "@/hooks/use-workspace-emoji"
import { useCachedWorkspaceBootstrap } from "@/hooks/use-workspaces"
import { cn } from "@/lib/utils"
import { formatFileSize } from "@/lib/file-size"
import {
  personaKeys,
  useArchivePersona,
  useDeletePersonaAttachment,
  useRemovePersonaAvatar,
  useUpdatePersonaCustom,
  useUploadPersonaAvatar,
} from "@/hooks/use-personas"
import { AttachExistingDialog } from "./attach-existing-dialog"
import { ModelSelectGroups, OlderModelHint } from "@/components/model-picker/model-select-groups"
import { buildModelOptions, toCustomConfig, CUSTOM_EDITABLE_FIELDS } from "./persona-form"
import type { SyncState } from "./persona-form"
import { usePersonaDraftEditor } from "./use-persona-draft-editor"
import { usePersonaKnowledgeUploads } from "./use-persona-knowledge-uploads"
import { PersonaConflictBanner } from "./persona-conflict-banner"
import { PersonaEditorFooter } from "./persona-editor-footer"
import { ToolChecklist } from "./tool-checklist"
import { hasHistoryBeneath } from "@/hooks/use-launch-ancestors"

const ESCALATION_NONE = "__none__"

const CONTEXT_MODE_LABEL: Record<PersonaAttachmentContextMode, string> = {
  full: "In full",
  summary: "Summary only",
  name_only: "Name only",
}

const CONTEXT_MODE_HINT: Record<PersonaAttachmentContextMode, string> = {
  full: "The file's full text is in the persona's context.",
  summary:
    "Too large to include in full, so the persona gets a short summary. Smaller or fewer files are included in full.",
  name_only: "The persona's knowledge budget is used up, so only the filename is included.",
}

const PERSONA_ATTACHMENT_ACCEPT = [
  ...PERSONA_ATTACHMENT_ALLOWED_MIME_PREFIXES.map((prefix) => `${prefix}*`),
  ...PERSONA_ATTACHMENT_ALLOWED_MIME_TYPES,
].join(",")

function asCustomConflict(current: unknown): PersonaCustomConflict | null {
  return typeof current === "object" && current !== null && "config" in current && "updatedAt" in current
    ? (current as PersonaCustomConflict)
    : null
}

interface CustomPersonaEditorProps {
  workspaceId: string
  personaId: string
  config: PersonaConfigResponse
  onSyncStateChange?: (sync: SyncState) => void
  returnTo?: string
}

export function CustomPersonaEditor({
  workspaceId,
  personaId,
  config,
  onSyncStateChange,
  returnTo = `/w/${workspaceId}?settings=workspace-ai`,
}: CustomPersonaEditorProps) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const { toEmoji, toShortcode } = useWorkspaceEmoji(workspaceId)
  const bootstrap = useCachedWorkspaceBootstrap(workspaceId)
  const disableSelectionToolbar = useInputMode() === "touch"
  const promptEditorRef = useRef<RichEditorHandle>(null)
  const [promptFormatOpen, setPromptFormatOpen] = useState(false)
  const [attachExistingOpen, setAttachExistingOpen] = useState(false)

  const resolved = config.resolved
  const editor = usePersonaDraftEditor({
    workspaceId,
    personaId,
    baseline: resolved,
    savedPatch: null,
    draftPatch: config.draft?.patch ?? null,
    editableFields: CUSTOM_EDITABLE_FIELDS,
    overrideUpdatedAt: config.overrideUpdatedAt,
    onSyncStateChange,
  })
  const { values, setField, sync, conflict, setConflict, isDirty } = editor

  const [promptJson, setPromptJson] = useState<JSONContent>(() => parsePromptMarkdown(values.systemPrompt))
  const lastSerializedPromptRef = useRef(values.systemPrompt)
  useEffect(() => {
    if (values.systemPrompt === lastSerializedPromptRef.current) return
    lastSerializedPromptRef.current = values.systemPrompt
    setPromptJson(parsePromptMarkdown(values.systemPrompt))
  }, [values.systemPrompt])

  const handleSystemPromptChange = (json: JSONContent) => {
    const markdown = serializeToMarkdown(json).trim()
    lastSerializedPromptRef.current = markdown
    setPromptJson(json)
    setField("systemPrompt", markdown)
  }

  const update = useUpdatePersonaCustom(workspaceId, personaId)
  const uploadAvatar = useUploadPersonaAvatar(workspaceId, personaId)
  const removeAvatar = useRemovePersonaAvatar(workspaceId, personaId)
  const knowledge = usePersonaKnowledgeUploads(workspaceId, personaId)
  const deleteAttachment = useDeletePersonaAttachment(workspaceId, personaId)
  const archive = useArchivePersona(workspaceId)
  const avatarInputRef = useRef<HTMLInputElement>(null)
  const attachmentInputRef = useRef<HTMLInputElement>(null)
  const attachmentCount = config.attachments.length + knowledge.rows.length
  const remainingSlots = PERSONA_ATTACHMENT_MAX_COUNT - attachmentCount
  const atAttachmentCap = remainingSlots <= 0

  const modelOptions = useMemo(
    () => buildModelOptions(config.availableModels, [values.model, resolved.model]),
    [config.availableModels, values.model, resolved.model]
  )
  const workspaceSettings = bootstrap?.workspaceSettings ?? null
  const governedModels = workspaceSettings?.subagentModels ?? DEFAULT_SUBAGENT_MODELS
  const escalationOptions = useMemo(
    () =>
      buildModelOptions(
        config.availableModels.filter(
          (option) =>
            governedModels.includes(option.id) ||
            option.id === values.escalationModel ||
            option.id === resolved.escalationModel
        ),
        [values.escalationModel, resolved.escalationModel]
      ),
    [config.availableModels, governedModels, values.escalationModel, resolved.escalationModel]
  )

  const nameValid = values.name.trim().length > 0 && values.name.length <= PERSONA_NAME_MAX_CHARS
  const promptValid = values.systemPrompt.length > 0 && values.systemPrompt.length <= PERSONA_SYSTEM_PROMPT_MAX_CHARS
  const withinCaps =
    (values.description?.length ?? 0) <= PERSONA_DESCRIPTION_MAX_CHARS &&
    (values.tonePrompt?.length ?? 0) <= PERSONA_SLOT_MAX_CHARS &&
    (values.brevityPrompt?.length ?? 0) <= PERSONA_SLOT_MAX_CHARS
  const canSave = isDirty && nameValid && promptValid && withinCaps && !update.isPending

  const applyCustomConflict = useCallback(
    (current: PersonaOverrideConflict | PersonaCustomConflict | null) => {
      const next = current && "config" in current ? current.config : null
      queryClient.setQueryData<PersonaConfigResponse>(personaKeys.config(workspaceId, personaId), (old) =>
        old
          ? {
              ...old,
              overrideUpdatedAt: current?.updatedAt ?? old.overrideUpdatedAt,
              resolved: next ?? old.resolved,
            }
          : old
      )
      setConflict(true)
    },
    [queryClient, workspaceId, personaId, setConflict]
  )

  const handleSave = () => {
    if (!canSave) return
    update.mutate(
      { config: toCustomConfig(values), expectedUpdatedAt: config.overrideUpdatedAt },
      {
        onSuccess: (result) => {
          editor.commitAck(result.updatedAt, values)
          setConflict(false)
          editor.notifySync("idle")
        },
        onError: (error) => {
          if (ApiError.isApiError(error) && error.code === "PERSONA_OVERRIDE_CONFLICT") {
            applyCustomConflict(asCustomConflict(error.details?.current))
            return
          }
          toast.error(error instanceof Error ? error.message : "Failed to save persona")
        },
      }
    )
  }

  const handleDiscard = () => {
    if (editor.discardDraft.isPending) return
    editor.discardDraft.mutate(undefined, {
      onSuccess: () => {
        editor.resetToSaved()
        editor.notifySync("idle")
      },
      onError: () => toast.error("Failed to discard changes"),
    })
  }

  const handleArchive = () => {
    if (archive.isPending) return
    archive.mutate(personaId, {
      onSuccess: () => (hasHistoryBeneath() ? navigate(-1) : navigate(returnTo, { replace: true })),
      onError: () => toast.error("Failed to archive persona"),
    })
  }

  const avatarEmojiDisplay = values.avatarEmoji ? (toEmoji(values.avatarEmoji) ?? values.avatarEmoji) : ""
  const handleEmojiChange = (raw: string) => {
    if (!raw) return setField("avatarEmoji", null)
    const shortcode = toShortcode(raw)
    setField("avatarEmoji", shortcode ? `:${shortcode}:` : raw)
  }
  const handleAvatarFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (file) uploadAvatar.mutate(file, { onError: () => toast.error("Failed to upload image") })
    event.target.value = ""
  }
  const avatarImageUrl = getPersonaAvatarUrl(workspaceId, resolved.avatarUrl, 64)

  const handleAttachmentFile = (event: React.ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.target.files ?? [])
    event.target.value = ""
    if (picked.length === 0) return

    const valid: File[] = []
    const rejected: string[] = []
    for (const file of picked) {
      if (!isPersonaAttachmentMimeAllowed(file.type)) rejected.push(`${file.name} (unsupported type)`)
      else if (file.size > PERSONA_ATTACHMENT_MAX_SIZE_BYTES)
        rejected.push(`${file.name} (over ${formatFileSize(PERSONA_ATTACHMENT_MAX_SIZE_BYTES)})`)
      else valid.push(file)
    }
    if (rejected.length > 0) toast.error(`Can't add ${rejected.join(", ")}`)

    const accepted = valid.slice(0, Math.max(remainingSlots, 0))
    if (accepted.length < valid.length) {
      toast.error(`Only ${remainingSlots} more file${remainingSlots === 1 ? "" : "s"} can be added`)
    }
    knowledge.addFiles(accepted)
  }
  const handleRemoveAttachment = (attachmentId: string) => {
    deleteAttachment.mutate(attachmentId, { onError: () => toast.error("Failed to remove file") })
  }

  return (
    <div className="space-y-6">
      {conflict && <PersonaConflictBanner onLoadTheirs={editor.resetToSaved} />}

      <div className="space-y-1.5">
        <Label htmlFor="persona-name">Name</Label>
        <Input
          id="persona-name"
          value={values.name}
          maxLength={PERSONA_NAME_MAX_CHARS}
          onChange={(event) => setField("name", event.target.value)}
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="persona-description">Description</Label>
        <Textarea
          id="persona-description"
          value={values.description ?? ""}
          rows={2}
          maxLength={PERSONA_DESCRIPTION_MAX_CHARS}
          onChange={(event) => setField("description", event.target.value || null)}
        />
      </div>

      <div className="space-y-2">
        <Label>Avatar</Label>
        <div className="flex items-center gap-3">
          <PersonaAvatar
            slug={resolved.slug}
            avatarUrl={avatarImageUrl}
            fallback={avatarEmojiDisplay || values.name.charAt(0)}
            size="lg"
          />
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => avatarInputRef.current?.click()}
              disabled={uploadAvatar.isPending}
            >
              <Upload className="mr-1 h-3.5 w-3.5" />
              {uploadAvatar.isPending ? "Uploading…" : "Upload image"}
            </Button>
            {resolved.avatarUrl && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground"
                onClick={() => removeAvatar.mutate(undefined, { onError: () => toast.error("Failed to remove image") })}
                disabled={removeAvatar.isPending}
              >
                <X className="mr-1 h-3.5 w-3.5" />
                Remove
              </Button>
            )}
          </div>
          <input
            ref={avatarInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={handleAvatarFile}
          />
        </div>
        <EmojiField workspaceId={workspaceId} value={avatarEmojiDisplay} onChange={handleEmojiChange} />
        <p className="text-xs text-muted-foreground">
          An uploaded image takes precedence; the emoji is the fallback. JPEG, PNG, or WebP.
        </p>
      </div>

      <div className="space-y-1.5">
        <Label>System prompt</Label>
        <p className="text-xs text-muted-foreground">The standing instructions the persona runs on every turn.</p>
        <div
          className="rounded-surface border border-input bg-card p-3"
          onClick={(event) => {
            if ((event.target as HTMLElement).closest("button,a,input,textarea,[contenteditable],[role='button']"))
              return
            promptEditorRef.current?.focus()
          }}
        >
          <RichEditor
            ref={promptEditorRef}
            value={promptJson}
            onChange={handleSystemPromptChange}
            onSubmit={handleSave}
            placeholder="How should this persona think and respond?"
            messageSendMode="cmdEnter"
            staticToolbarOpen={promptFormatOpen}
            disableSelectionToolbar={disableSelectionToolbar}
            ariaLabel="Persona system prompt editor"
            className="min-h-0 [&_.tiptap]:min-h-[200px] [&_.tiptap]:max-h-[420px]"
            enableMentions={false}
            enableChannels={false}
            enableCommands={false}
            enableEmoji={false}
          />
          <div className="mt-2 border-t pt-2" onMouseDown={(event) => event.preventDefault()}>
            <EditorActionBar
              editorHandle={promptEditorRef.current}
              formatOpen={promptFormatOpen}
              onFormatOpenChange={setPromptFormatOpen}
              showAttach={false}
              showMention={false}
              showEmoji={false}
              trailingContent={
                <span className={cn("text-[11px] text-muted-foreground", !promptValid && "text-destructive")}>
                  {values.systemPrompt.length}/{PERSONA_SYSTEM_PROMPT_MAX_CHARS}
                </span>
              }
            />
          </div>
        </div>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="persona-tone">Tone</Label>
        <p className="text-xs text-muted-foreground">Overrides the default tone guidance.</p>
        <Textarea
          id="persona-tone"
          value={values.tonePrompt ?? ""}
          rows={2}
          maxLength={PERSONA_SLOT_MAX_CHARS}
          onChange={(event) => setField("tonePrompt", event.target.value || null)}
        />
        <p className="text-right text-[11px] text-muted-foreground">
          {values.tonePrompt?.length ?? 0}/{PERSONA_SLOT_MAX_CHARS}
        </p>
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="persona-brevity">Brevity</Label>
        <p className="text-xs text-muted-foreground">Overrides the default brevity guidance.</p>
        <Textarea
          id="persona-brevity"
          value={values.brevityPrompt ?? ""}
          rows={2}
          maxLength={PERSONA_SLOT_MAX_CHARS}
          onChange={(event) => setField("brevityPrompt", event.target.value || null)}
        />
        <p className="text-right text-[11px] text-muted-foreground">
          {values.brevityPrompt?.length ?? 0}/{PERSONA_SLOT_MAX_CHARS}
        </p>
      </div>

      <div className="space-y-2">
        <Label>Knowledge</Label>
        <p className="text-xs text-muted-foreground">
          Files the persona always carries in its context. Text, PDF, Word, Excel, or JSON. Large files are carried as
          short summaries so everything fits the persona&apos;s knowledge budget.
        </p>
        {(config.attachments.length > 0 || knowledge.rows.length > 0) && (
          <ul className="space-y-1.5">
            {config.attachments.map((attachment) => (
              <li
                key={attachment.id}
                className="flex items-center gap-3 rounded-surface border border-input bg-card px-3 py-2"
              >
                <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">{attachment.filename}</p>
                  <MetaLine
                    className="flex text-xs text-muted-foreground"
                    parts={[
                      formatFileSize(attachment.sizeBytes),
                      attachment.processingStatus === "processing" && "Processing…",
                      attachment.processingStatus === "ready" && attachment.contextMode && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <button type="button" className="cursor-default">
                              {CONTEXT_MODE_LABEL[attachment.contextMode]}
                            </button>
                          </TooltipTrigger>
                          <TooltipContent className="max-w-64">
                            {CONTEXT_MODE_HINT[attachment.contextMode]}
                          </TooltipContent>
                        </Tooltip>
                      ),
                      attachment.processingStatus === "failed" && (
                        <span className="text-destructive">
                          Couldn&apos;t read this file. Remove it and try a different format.
                        </span>
                      ),
                    ]}
                  />
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 shrink-0 text-muted-foreground"
                  aria-label={`Remove ${attachment.filename}`}
                  disabled={deleteAttachment.isPending}
                  onClick={() => handleRemoveAttachment(attachment.id)}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </li>
            ))}
            {knowledge.rows.map((row) => (
              <li
                key={row.jobId}
                className="flex items-center gap-3 rounded-surface border border-input bg-card px-3 py-2"
              >
                <FileText className="h-4 w-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">{row.filename}</p>
                  <MetaLine
                    className="flex text-xs text-muted-foreground"
                    parts={[
                      formatFileSize(row.sizeBytes),
                      row.status === "uploading" && `Uploading… ${Math.round(row.progress * 100)}%`,
                      row.status === "error" && (
                        <span className="text-destructive">{row.error ?? "Upload failed"}</span>
                      ),
                    ]}
                  />
                </div>
                {row.status === "error" && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 shrink-0"
                    onClick={() => knowledge.retry(row.jobId)}
                  >
                    Retry
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-7 w-7 shrink-0 text-muted-foreground"
                  aria-label={`Cancel ${row.filename}`}
                  onClick={() => knowledge.cancel(row.jobId)}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="flex items-center gap-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => attachmentInputRef.current?.click()}
            disabled={atAttachmentCap}
          >
            <Upload className="mr-1 h-3.5 w-3.5" />
            Add file
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setAttachExistingOpen(true)}
            disabled={atAttachmentCap}
          >
            <Paperclip className="mr-1 h-3.5 w-3.5" />
            Attach existing
          </Button>
          <span className="text-xs text-muted-foreground">
            {attachmentCount} of {PERSONA_ATTACHMENT_MAX_COUNT} files
          </span>
        </div>
        <input
          ref={attachmentInputRef}
          type="file"
          multiple
          accept={PERSONA_ATTACHMENT_ACCEPT}
          className="hidden"
          onChange={handleAttachmentFile}
        />
        <AttachExistingDialog
          workspaceId={workspaceId}
          personaId={personaId}
          open={attachExistingOpen}
          onOpenChange={setAttachExistingOpen}
        />
      </div>

      <div className="space-y-1.5">
        <Label>Tools</Label>
        <ToolChecklist
          value={values.enabledTools}
          defaults={resolved.enabledTools}
          onChange={(next: AgentToolName[]) => setField("enabledTools", next)}
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="custom-persona-model">Model</Label>
        <Select value={values.model} onValueChange={(value) => setField("model", value)}>
          <SelectTrigger id="custom-persona-model" className="w-full sm:w-72">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <ModelSelectGroups models={modelOptions} catalog={config.availableModels} />
          </SelectContent>
        </Select>
        <OlderModelHint
          modelId={values.model}
          catalog={config.availableModels}
          onSwitch={(successor) => setField("model", successor)}
        />
      </div>

      <div className="space-y-1.5">
        <Label htmlFor="custom-persona-escalation-model">Escalation model</Label>
        <p className="text-xs text-muted-foreground">
          Used for harder turns, from the workspace&apos;s delegation models. None disables escalation.
        </p>
        <Select
          value={values.escalationModel ?? ESCALATION_NONE}
          disabled={workspaceSettings == null}
          onValueChange={(value) => setField("escalationModel", value === ESCALATION_NONE ? null : value)}
        >
          <SelectTrigger id="custom-persona-escalation-model" className="w-full sm:w-72">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ESCALATION_NONE}>None (no escalation)</SelectItem>
            <ModelSelectGroups models={escalationOptions} catalog={config.availableModels} />
          </SelectContent>
        </Select>
        <OlderModelHint
          modelId={values.escalationModel}
          catalog={escalationOptions}
          onSwitch={(successor) => setField("escalationModel", successor)}
        />
      </div>

      <div className="flex flex-wrap gap-6">
        <div className="space-y-1.5">
          <Label htmlFor="persona-temperature">Temperature</Label>
          <Input
            id="persona-temperature"
            type="number"
            min={0}
            max={2}
            step={0.1}
            className="w-32"
            value={values.temperature ?? ""}
            onChange={(event) => setField("temperature", event.target.value === "" ? null : Number(event.target.value))}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="persona-max-tokens">Max tokens</Label>
          <Input
            id="persona-max-tokens"
            type="number"
            min={1}
            step={1}
            className="w-40"
            value={values.maxTokens ?? ""}
            onChange={(event) =>
              setField("maxTokens", event.target.value === "" ? null : Math.trunc(Number(event.target.value)))
            }
          />
        </div>
      </div>

      <div className="border-t border-border pt-4">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-medium">Archive persona</p>
            <p className="text-xs text-muted-foreground">
              Removes it from the roster and companion picker. Streams using it fall back to the built-in companion.
            </p>
          </div>
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button type="button" variant="outline" size="sm" className="shrink-0" disabled={archive.isPending}>
                Archive
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Archive this persona?</AlertDialogTitle>
                <AlertDialogDescription>
                  It stops appearing in the roster and companion picker. You can restore it from the roster&apos;s
                  Archived list this session.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={handleArchive}>Archive</AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      </div>

      <PersonaEditorFooter
        workspaceId={workspaceId}
        personaId={personaId}
        kind="custom"
        expectedUpdatedAt={config.overrideUpdatedAt}
        onOverrideConflict={applyCustomConflict}
        sync={sync}
        discardDisabled={editor.discardDraft.isPending || (!config.draft && !isDirty)}
        onDiscard={handleDiscard}
        saveDisabled={!canSave}
        savePending={update.isPending}
        onSave={handleSave}
      />
    </div>
  )
}

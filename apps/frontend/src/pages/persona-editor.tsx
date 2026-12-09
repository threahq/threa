import { useMemo, useState, type ReactNode } from "react"
import { Navigate, useParams } from "react-router-dom"
import { MessageSquare } from "lucide-react"
import { WORKSPACE_PERMISSION_SCOPES } from "@threahq/types"
import { Button } from "@/components/ui/button"
import { PagePaneHeader } from "@/components/panes"
import { PagePanes } from "@/components/panes/page-panes"
import { usePaneToggle } from "@/components/stream-context"
import { createPersonaTestPanelId, usePanel } from "@/contexts"
import { panelIdsOf } from "@/lib/panel-tabs"
import { hasPermission } from "@/lib/permissions"
import { useCachedWorkspaceBootstrap } from "@/hooks/use-workspaces"
import { useWorkspacePersonas } from "@/stores/workspace-store"
import { usePersonaConfig } from "@/hooks/use-personas"
import { PersonaEditorForm } from "@/components/persona-editor/persona-editor-form"
import { CustomPersonaEditor } from "@/components/persona-editor/custom-persona-editor"
import { PersonaSyncContext } from "@/components/persona-editor/persona-test-chat"
import type { SyncState } from "@/components/persona-editor/persona-form"
import { ApiError } from "@/api/client"

export function PersonaEditorPage() {
  const { workspaceId, personaId } = useParams<{ workspaceId: string; personaId: string }>()
  const bootstrap = useCachedWorkspaceBootstrap(workspaceId ?? "")
  const isAdmin = hasPermission(bootstrap?.viewerPermissions, WORKSPACE_PERMISSION_SCOPES.WORKSPACE_ADMIN)
  const personas = useWorkspacePersonas(workspaceId)
  const ownsPersonal = !!personaId && personas.some((p) => p.id === personaId && p.managedBy === "user")
  const allowed = isAdmin || ownsPersonal

  const {
    data: config,
    isLoading,
    error,
    refetch,
  } = usePersonaConfig(workspaceId ?? "", personaId ?? "", { enabled: allowed })

  const notFound = ApiError.isApiError(error) && error.code === "PERSONA_NOT_FOUND"
  const isPersonalPersona = config?.kind === "personal" || ownsPersonal
  const backTo = isPersonalPersona ? `/w/${workspaceId}?settings=ai` : `/w/${workspaceId}?settings=workspace-ai`
  const [syncState, setSyncState] = useState<SyncState>("idle")
  const testable = !!config && !notFound
  const testStreamId = config?.draft?.testStreamId ?? null
  const draft = useMemo(() => (testable ? { testStreamId, syncState } : null), [testable, testStreamId, syncState])

  if (!workspaceId || !personaId) return null
  if (bootstrap && !allowed) return <Navigate to={`/w/${workspaceId}`} replace />

  let body: ReactNode
  if (notFound) {
    body = <p className="text-sm text-muted-foreground">This persona can&apos;t be edited.</p>
  } else if (error) {
    body = (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">Couldn&apos;t load this persona&apos;s configuration.</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void refetch()}>
          Retry
        </Button>
      </div>
    )
  } else if (isLoading || !config) {
    body = <p className="text-sm text-muted-foreground">Loading persona…</p>
  } else if (config.kind === "custom" || config.kind === "personal") {
    body = (
      <CustomPersonaEditor
        workspaceId={workspaceId}
        personaId={personaId}
        config={config}
        onSyncStateChange={setSyncState}
        returnTo={backTo}
      />
    )
  } else {
    body = (
      <PersonaEditorForm
        workspaceId={workspaceId}
        personaId={personaId}
        config={config}
        onSyncStateChange={setSyncState}
      />
    )
  }

  const configSettled = !!error || (!isLoading && !!config)
  const editor = (
    <div className="flex h-full flex-col">
      <PersonaEditorHeader
        workspaceId={workspaceId}
        personaId={personaId}
        title={config ? `Edit ${config.resolved.name}` : "Edit persona"}
        backTo={backTo}
        backLabel={isPersonalPersona ? "Back to AI settings" : "Back to AI Agents"}
        testable={testable}
      />
      <main
        data-pane-landing
        tabIndex={-1}
        className="min-w-0 flex-1 [scrollbar-gutter:stable] overflow-auto outline-none"
      >
        <div className="mx-auto max-w-2xl px-4 py-6 sm:px-6">{body}</div>
      </main>
    </div>
  )

  return (
    <PersonaSyncContext.Provider value={configSettled ? draft : undefined}>
      <PagePanes workspaceId={workspaceId} page={{ node: editor, ready: configSettled }} />
    </PersonaSyncContext.Provider>
  )
}

interface PersonaEditorHeaderProps {
  workspaceId: string
  personaId: string
  title: string
  backTo: string
  backLabel: string
  testable: boolean
}

function PersonaEditorHeader({ workspaceId, personaId, title, backTo, backLabel, testable }: PersonaEditorHeaderProps) {
  const { layout } = usePanel()
  const testId = createPersonaTestPanelId(personaId)
  const [testOnShow, toggleTest] = usePaneToggle(panelIdsOf(layout).includes(testId) ? testId : null, testId)
  return (
    <PagePaneHeader workspaceId={workspaceId} back={{ to: backTo, label: backLabel }} title={title}>
      {testable && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0"
          aria-pressed={testOnShow}
          onClick={toggleTest}
        >
          <MessageSquare className="h-4 w-4" />
          Test draft
        </Button>
      )}
    </PagePaneHeader>
  )
}

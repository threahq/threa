import {
  ChoiceSetting,
  SETTING_CONTROL_CLASS,
  SettingLinkRow,
  SettingRow,
  SettingsSection,
  settingIds,
} from "@/components/settings/setting-primitives"
import { SETTING_MUTED_NOTE_TEXT } from "@/components/settings/setting-text"
import { SettingsLink } from "@/components/workspace-settings/settings-link"
import { SETTING_CHOICE_LABELS, settingDef } from "@/components/settings/settings-registry"
import { useCanManageChannels } from "@/lib/use-can-manage-channels"
import { useDefaultCompanionPersona } from "@/hooks/use-default-companion-persona"
import { useDefaultAgentBot } from "@/hooks/use-active-bot-presence"
import { isActorInvited } from "@/hooks/use-e2e-actors"
import { useSettingHref } from "@/hooks/use-setting-href"
import { usePreferencesOptional } from "@/contexts/preferences-context"
import { useOptionalSettings } from "@/contexts/settings-context"
import { streamFallbackLabel } from "@/lib/streams"
import {
  CompanionModes,
  StreamTypes,
  type Stream,
  type ToolPrivacyCategory,
  type ToolPrivacyPolicy,
} from "@threahq/types"
import { CompanionAgentSelect, resolveCompanionSelection } from "./companion-agent-select"
import { ToolPolicyPicker } from "./tool-policy-picker"
import { agentControls } from "./agent-settings-panel"
import { useLiveAgentControl } from "./live-agent-settings"
import { BriefSection } from "./brief-section"
import { AgentContextSummary } from "./agent-context-summary"
import { briefSharedWith } from "./agent-context"

interface CompanionTabProps {
  workspaceId: string
  stream: Stream
  allowedToolCategories: ToolPrivacyPolicy
  configuredToolCategories?: ToolPrivacyCategory[]
  canManageToolPolicy: boolean
  rootStream?: Stream | null
}

export function CompanionTab({
  workspaceId,
  stream,
  allowedToolCategories,
  configuredToolCategories,
  canManageToolPolicy,
  rootStream,
}: CompanionTabProps) {
  const isE2e = stream.e2eEnabled === true
  const rootBotStream = stream.type === StreamTypes.THREAD && rootStream?.agentBotId ? rootStream : null
  const agentStream = rootBotStream ?? stream
  const agent = { companionMode: agentStream.companionMode, agentBotId: agentStream.agentBotId ?? null }
  const { handlePick, busy, personas, bots, currentBot } = useLiveAgentControl(
    workspaceId,
    agentStream.id,
    agent,
    agentStream.createdBy,
    isE2e ? { enclaveMissing: stream.type === StreamTypes.SCRATCHPAD && !isActorInvited(stream, "enclave") } : null
  )

  const canManageChannels = useCanManageChannels(workspaceId)
  const channelLocked = stream.type === StreamTypes.CHANNEL && !canManageChannels
  const briefRootType = stream.type === StreamTypes.THREAD ? (rootStream?.type ?? StreamTypes.CHANNEL) : stream.type
  const briefLocked = briefRootType === StreamTypes.CHANNEL && !canManageChannels
  const disabled = busy || channelLocked || rootBotStream !== null

  const { effectiveDefault, workspaceDefault, personalDefault } = useDefaultCompanionPersona(workspaceId)
  const defaultBot = useDefaultAgentBot(workspaceId)
  const noun = streamFallbackLabel(stream.type, "noun")
  const isScratchpad = stream.type === StreamTypes.SCRATCHPAD
  const followsInstructions =
    isScratchpad || (stream.type === StreamTypes.THREAD && rootStream?.type === StreamTypes.SCRATCHPAD)

  const { selectedPersonaId, companionName } = resolveCompanionSelection(personas, stream.companionPersonaId)
  const rosterReady = personas.length > 0
  const { botAnswers, repliesValue, agentValue, pickReplies, pickAgent } = agentControls(
    agent,
    selectedPersonaId,
    (pick) => void handlePick(pick)
  )
  const personaName = rosterReady ? companionName : undefined
  const answererName = botAnswers ? currentBot?.bot.name : personaName

  const agentIds = settingIds("stream-agent")
  const hasContext = !isE2e || followsInstructions

  return (
    <div className="space-y-8">
      <SettingsSection section="stream-agent">
        <ChoiceSetting
          setting="stream-replies"
          variant="segmented"
          value={repliesValue}
          options={[
            {
              value: CompanionModes.ON,
              label: SETTING_CHOICE_LABELS["stream-replies"].on,
              description: `${answererName ?? "Your agent"} answers each new message in this ${noun}.`,
            },
            {
              value: CompanionModes.OFF,
              label: SETTING_CHOICE_LABELS["stream-replies"].off,
              description: "No agent replies and no AI usage.",
            },
          ]}
          onValueChange={pickReplies}
          disabled={disabled}
        />

        <SettingRow
          setting="stream-agent"
          labelFor={false}
          description={
            rootBotStream ? (
              <RootAgentNote rootStreamId={rootBotStream.id} />
            ) : (
              `${isScratchpad ? "Which agent replies here and in this scratchpad's threads." : "Which agent replies here."} Running sessions keep the agent they started with.`
            )
          }
          control={
            <CompanionAgentSelect
              workspaceId={workspaceId}
              personas={personas}
              bots={isScratchpad ? bots : undefined}
              currentBot={currentBot}
              value={agentValue}
              onChange={pickAgent}
              defaultBadges={{ workspaceDefaultId: workspaceDefault?.id, personalDefaultId: personalDefault?.id }}
              disabled={disabled}
              triggerClassName={SETTING_CONTROL_CLASS}
              aria-labelledby={agentIds.label}
              aria-describedby={agentIds.description}
            />
          }
        >
          {isScratchpad && <DefaultCompanionLine name={defaultBot?.bot.name ?? effectiveDefault?.name} />}
        </SettingRow>
      </SettingsSection>

      {!botAnswers && (
        <AgentContextSummary
          workspaceId={workspaceId}
          personaId={selectedPersonaId}
          e2e={isE2e}
          stream={{ id: stream.id, type: stream.type, root: rootStream }}
          tools={
            isScratchpad && !canManageToolPolicy ? { policy: allowedToolCategories, viewerIsOwner: false } : undefined
          }
          exclude={SHOWN_AS_CONTROLS}
          variant="section"
        />
      )}

      {hasContext && (
        <SettingsSection section="stream-context">
          {!isE2e && (
            <BriefSection
              workspaceId={workspaceId}
              stream={stream}
              locked={briefLocked}
              description={
                stream.type === StreamTypes.THREAD
                  ? `${settingDef("stream-brief").description} Shared with ${briefSharedWith(rootStream)}.`
                  : undefined
              }
            />
          )}
          {followsInstructions && <InstructionsRow />}
        </SettingsSection>
      )}

      {canManageToolPolicy && !botAnswers && (
        <SettingsSection section="stream-tools">
          <ToolPolicyPicker
            workspaceId={workspaceId}
            streamId={stream.id}
            value={allowedToolCategories}
            configuredCategories={configuredToolCategories}
            e2e={isE2e}
          />
        </SettingsSection>
      )}
    </div>
  )
}

const SHOWN_AS_CONTROLS = ["agent", "brief", "instructions"] as const

function DefaultCompanionLine({ name }: { name: string | undefined }) {
  const href = useSettingHref("default-companion")
  return (
    <p className={SETTING_MUTED_NOTE_TEXT}>
      {name ? `Your default for new scratchpads: ${name}.` : "New scratchpads start with your default agent."}{" "}
      {href && <SettingsLink setting="default-companion">Change default</SettingsLink>}
    </p>
  )
}

function RootAgentNote({ rootStreamId }: { rootStreamId: string }) {
  const settings = useOptionalSettings()
  return (
    <>
      Set by this thread&apos;s scratchpad.{" "}
      {settings && (
        <SettingsLink to={settings.getStreamSettingsUrl(rootStreamId, "companion", "stream-agent")}>
          Change it there
        </SettingsLink>
      )}
    </>
  )
}

function InstructionsRow() {
  const preferences = usePreferencesOptional()?.preferences
  const href = useSettingHref("ai-instructions")
  if (!preferences) return null
  const hasInstructions = !!preferences.scratchpadCustomPrompt?.trim()
  return (
    <SettingLinkRow
      setting="ai-instructions"
      href={href}
      description={hasInstructions ? "Agents here follow them too." : "No instructions yet."}
    />
  )
}

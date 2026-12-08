import { describe, expect, it } from "vitest"
import type { PersonaListItem } from "@threahq/types"
import { companionRowBadges, resolveCompanionSelection } from "./companion-agent-select"

function persona(overrides: Partial<PersonaListItem> & Pick<PersonaListItem, "id" | "slug" | "name">): PersonaListItem {
  return {
    description: null,
    avatarEmoji: null,
    model: "openrouter:anthropic/claude-haiku-4.5",
    kind: "custom",
    ownerUserId: null,
    avatarUrl: null,
    isCustomized: false,
    status: "active",
    ...overrides,
  }
}

const ARIADNE = persona({ id: "persona_ariadne", slug: "ariadne", name: "Ariadne", kind: "builtin" })
const COACH = persona({ id: "persona_coach", slug: "coach", name: "Coach" })
const SCRIBE = persona({ id: "persona_scribe", slug: "scribe", name: "Scribe" })
const ROSTER = [ARIADNE, COACH, SCRIBE]

describe("resolveCompanionSelection", () => {
  it("uses the supplied default for a null pointer instead of Ariadne", () => {
    expect(resolveCompanionSelection(ROSTER, null, COACH)).toEqual({
      selectedPersonaId: "persona_coach",
      selectedPersona: COACH,
      companionName: "Coach",
    })
  })

  it("degrades an off-roster pointer to the supplied default", () => {
    expect(resolveCompanionSelection(ROSTER, "persona_archived", COACH)).toEqual({
      selectedPersonaId: "persona_coach",
      selectedPersona: COACH,
      companionName: "Coach",
    })
  })
})

describe("companionRowBadges", () => {
  it("composes 'Your default' with the Personal tag on a personal persona that is the viewer's default", () => {
    const personal = persona({ id: "persona_helper", slug: "helper", name: "Helper", kind: "personal" })
    expect(companionRowBadges(personal, { personalDefaultId: "persona_helper" })).toEqual({
      defaultBadge: "Your default",
      isPersonal: true,
    })
  })
})

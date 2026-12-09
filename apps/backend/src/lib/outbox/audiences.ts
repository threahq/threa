import type { Querier } from "../../db"
import { listGuestViewers } from "../../features/workspaces"
import { resolveDeliveryGroups, userGroup, workspaceUserOf } from "./delivery-groups"
import type { OutboxEvent } from "./repository"

export interface EventAudience {
  event: OutboxEvent
  groups: string[] | null
}

export async function resolveAudiences(db: Querier, events: readonly OutboxEvent[]): Promise<EventAudience[]> {
  const audiences: EventAudience[] = []
  const peopleByWorkspace = new Map<string, Array<{ audience: EventAudience; groups: string[]; userId: string }>>()
  for (const event of events) {
    const groups = resolveDeliveryGroups(event)
    const audience = { event, groups }
    audiences.push(audience)
    const person = groups === null ? null : workspaceUserOf(event)
    if (groups === null || person === null) continue
    const people = peopleByWorkspace.get(person.workspaceId) ?? []
    people.push({ audience, groups, userId: person.userId })
    peopleByWorkspace.set(person.workspaceId, people)
  }

  for (const [workspaceId, people] of peopleByWorkspace) {
    const guests = await listGuestViewers(db, workspaceId, [...new Set(people.map((person) => person.userId))])
    for (const { audience, groups, userId } of people) {
      audience.groups = [...groups, ...(guests.get(userId) ?? []).map(userGroup)]
    }
  }
  return audiences
}

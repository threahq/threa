import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import type { WorkspaceInvitation, WorkspacePermissionSlug } from "@threahq/types"
import { render, screen, waitFor, within } from "@/test"
import {
  answeredInAnEarlierSession,
  forgetStoredQueryAnswers,
  QueryAnswerPersister,
  storedQueryAnswers,
} from "@/test/stored-query-answers"
import * as authModule from "@/auth"
import * as preferencesModule from "@/contexts/preferences-context"
import * as invitationsModule from "@/api/invitations"
import * as workspacesModule from "@/hooks/use-workspaces"
import * as workspaceStoreModule from "@/stores/workspace-store"
import * as guestDmPolicyModule from "./guest-dm-policy-section"
import { UsersTab } from "./users-tab"

afterEach(() => vi.restoreAllMocks())
beforeEach(forgetStoredQueryAnswers)

function workspaceUser(id: string, name: string, role: string) {
  return { id, workosUserId: `workos_${id}`, name, slug: name.toLowerCase(), role, setupCompleted: true }
}

function renderUsersTab(
  invitations: WorkspaceInvitation[] | Promise<WorkspaceInvitation[]>,
  viewerPermissions: WorkspacePermissionSlug[] | null = ["members:write"]
) {
  vi.spyOn(authModule, "useUser").mockReturnValue({ id: "workos_admin" } as ReturnType<typeof authModule.useUser>)
  vi.spyOn(preferencesModule, "usePreferences").mockReturnValue({ preferences: null } as unknown as ReturnType<
    typeof preferencesModule.usePreferences
  >)
  vi.spyOn(guestDmPolicyModule, "GuestDmPolicySection").mockImplementation(() => <></>)
  vi.spyOn(workspacesModule, "useViewerPermissions").mockReturnValue(viewerPermissions ?? undefined)
  vi.spyOn(workspaceStoreModule, "useWorkspaceUsers").mockReturnValue([
    workspaceUser("usr_admin", "Ada", "admin"),
    workspaceUser("usr_guest", "Gus", "guest"),
    workspaceUser("usr_member", "Mia", "member"),
    { ...workspaceUser("usr_removed", "Rob", "member"), membershipEnded: "removed" },
    { ...workspaceUser("usr_deactivated", "Dee", "member"), membershipEnded: "deactivated" },
  ] as unknown as ReturnType<typeof workspaceStoreModule.useWorkspaceUsers>)
  const list = vi.spyOn(invitationsModule.invitationsApi, "list").mockReturnValue(Promise.resolve(invitations))
  const result = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <QueryAnswerPersister />
      <MemoryRouter>
        <UsersTab workspaceId="ws_1" />
      </MemoryRouter>
    </QueryClientProvider>
  )
  return { ...result, list }
}

function invitation(overrides: Partial<WorkspaceInvitation>): WorkspaceInvitation {
  return {
    id: "inv_x",
    workspaceId: "ws_1",
    kind: "email",
    email: null,
    role: "member",
    invitedBy: "usr_admin",
    status: "pending",
    note: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    expiresAt: "2099-01-01T00:00:00.000Z",
    acceptedAt: null,
    maxUses: null,
    useCount: 0,
    ...overrides,
  }
}

const rowTexts = (list: HTMLElement) =>
  within(list)
    .getAllByRole("listitem")
    .map((item) => item.textContent)

it("should list usable invitations open, and fold accepted and expired ones away behind their counts", async () => {
  const user = userEvent.setup()
  renderUsersTab([
    invitation({ id: "inv_open", email: "open@example.com" }),
    invitation({
      id: "inv_joined",
      email: "joined@example.com",
      status: "accepted",
      acceptedAt: "2026-02-02T10:00:00.000Z",
    }),
    invitation({
      id: "inv_lapsed",
      email: "lapsed@example.com",
      status: "expired",
      expiresAt: "2026-01-08T10:00:00.000Z",
    }),
    invitation({ id: "inv_unswept", email: "unswept@example.com", expiresAt: "2026-01-09T10:00:00.000Z" }),
    invitation({ id: "inv_link", kind: "link", maxUses: 5, useCount: 1, expiresAt: null }),
    invitation({ id: "inv_used", kind: "link", maxUses: 1, useCount: 1, expiresAt: null }),
    invitation({ id: "inv_revoked", email: "revoked@example.com", status: "revoked" }),
  ])

  const open = await screen.findByRole("list", { name: "Open invitations" })
  const accepted = screen.getByRole("button", { name: /Accepted invitations/ })
  const expired = screen.getByRole("button", { name: /Expired invitations/ })
  const folded = {
    open: rowTexts(open).map((text) => text?.match(/open@example\.com|Invite link/)?.[0]),
    accepted: accepted.textContent,
    expired: expired.textContent,
    acceptedShown: screen.queryByRole("list", { name: "Accepted invitations" }) !== null,
    revokedShown: screen.queryByText("revoked@example.com") !== null,
  }
  await user.click(expired)
  const expiredRows = within(screen.getByRole("list", { name: "Expired invitations" }))
    .getAllByRole("listitem")
    .map((item) => ({
      who: item.textContent?.match(/\w+@example\.com|Invite link/)?.[0],
      resend: within(item).queryByRole("button", { name: "Resend" }) !== null,
    }))

  expect({ folded, expiredRows }).toEqual({
    folded: {
      open: ["open@example.com", "Invite link"],
      accepted: expect.stringContaining("1 accepted"),
      expired: expect.stringContaining("3 expired"),
      acceptedShown: false,
      revokedShown: false,
    },
    expiredRows: [
      { who: "lapsed@example.com", resend: false },
      { who: "unswept@example.com", resend: true },
      { who: "Invite link", resend: false },
    ],
  })
})

it("should show the invitations stored from an earlier session before the network answers", async () => {
  await answeredInAnEarlierSession([
    [invitationsModule.invitationKeys.list("ws_1"), [invitation({ id: "inv_stored", email: "stored@example.com" })]],
  ])
  renderUsersTab(new Promise(() => {}))

  expect(await screen.findByRole("list", { name: "Open invitations" })).toHaveTextContent("stored@example.com")
})

it("should hold the invitations' place from the first frame of a reload until the stored list arrives", async () => {
  await answeredInAnEarlierSession([
    [invitationsModule.invitationKeys.list("ws_1"), [invitation({ id: "inv_stored", email: "stored@example.com" })]],
  ])
  const { container } = renderUsersTab(new Promise(() => {}))
  const row = container.querySelector("#setting-invites") as HTMLElement
  const firstFrame = {
    placeholder: row.querySelector('[data-slot="setting-control-skeleton"]') !== null,
    stored: screen.queryByText("stored@example.com") !== null,
  }

  expect(firstFrame.placeholder || firstFrame.stored).toBe(true)
  expect(await screen.findByRole("list", { name: "Open invitations" })).toHaveTextContent("stored@example.com")
})

it("should replace the stored invitations with the refreshed list and store it", async () => {
  await answeredInAnEarlierSession([
    [invitationsModule.invitationKeys.list("ws_1"), [invitation({ id: "inv_stale", email: "stale@example.com" })]],
  ])
  let answer: (invitations: WorkspaceInvitation[]) => void = () => {}
  renderUsersTab(new Promise((resolve) => (answer = resolve)))
  expect(await screen.findByRole("list", { name: "Open invitations" })).toHaveTextContent("stale@example.com")

  const fresh = [invitation({ id: "inv_fresh", email: "fresh@example.com" })]
  answer(fresh)

  await waitFor(() =>
    expect(screen.getByRole("list", { name: "Open invitations" })).toHaveTextContent("fresh@example.com")
  )
  expect(screen.queryByText("stale@example.com")).not.toBeInTheDocument()
  await waitFor(async () => expect(await storedQueryAnswers()).toEqual([fresh]))
})

it("should keep invite actions visible but disabled, with the reason, for a viewer who can't manage members", () => {
  const { container, list } = renderUsersTab([], [])
  const row = container.querySelector("#setting-invites") as HTMLElement
  expect({
    email: within(row).getByRole("button", { name: "Invite by email" }).hasAttribute("disabled"),
    reason: within(row).queryByText("Only admins can invite people.") !== null,
    roleReason: screen.queryByText("Only admins can change roles or remove people.") !== null,
    fetchedInvitations: list.mock.calls.length,
  }).toEqual({ email: true, reason: true, roleReason: true, fetchedInvitations: 0 })
})

it("should leave people whose membership ended out of the members list and its count", () => {
  renderUsersTab([])

  const names = within(screen.getByRole("list", { name: "Members" }))
    .getAllByRole("listitem")
    .map((item) => within(item).getByText(/^(Ada|Gus|Mia|Rob|Dee)$/).textContent)
  expect({ names, count: screen.queryByText(/^3 people in this workspace\./) !== null }).toEqual({
    names: ["Ada", "Gus", "Mia"],
    count: true,
  })
})

it("should narrow the members list to the people matching the filter", async () => {
  renderUsersTab([])
  await userEvent.setup().type(screen.getByRole("textbox", { name: "Filter members" }), "mi")

  const names = within(screen.getByRole("list", { name: "Members" }))
    .getAllByRole("listitem")
    .map((item) => within(item).getByText(/^(Ada|Gus|Mia)$/).textContent)
  expect(names).toEqual(["Mia"])
})

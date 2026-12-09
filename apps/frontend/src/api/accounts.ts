import { api } from "./client"

export interface AccountSummary {
  id: string
  email: string
  name: string
  state: "active" | "parked" | "stale"
}

export const ACCOUNTS_LIST_KEY = ["accounts", "list"] as const

export const accountsApi = {
  resolve(workspaceId: string): Promise<{ ownerUserId: string }> {
    return api.get<{ ownerUserId: string }>(`/api/accounts/resolve?workspaceId=${encodeURIComponent(workspaceId)}`)
  },

  resolveIdentity(userId: string, workspaceId: string): Promise<{ ownerUserId: string }> {
    return api.get<{ ownerUserId: string }>(
      `/api/accounts/resolve?userId=${encodeURIComponent(userId)}&workspaceId=${encodeURIComponent(workspaceId)}`
    )
  },

  list(): Promise<{ accounts: AccountSummary[]; maxAccounts: number }> {
    return api.get("/api/accounts")
  },

  remove(targetUserId: string): Promise<{ removedId: string }> {
    return api.post("/api/accounts/remove", { targetUserId })
  },
}

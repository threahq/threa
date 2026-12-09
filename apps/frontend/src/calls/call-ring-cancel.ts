export interface RingCancelData {
  attemptId?: string
  inviterName?: string
  outcome?: "accepted" | "declined" | "cancelled" | "expired" | "superseded"
}

export type RingCancelPlan =
  | { show: false }
  | { show: true; title: string; options: NotificationOptions & { renotify?: boolean } }

export function planRingCancel(shownCount: number, data: RingCancelData): RingCancelPlan {
  if (shownCount > 0) return { show: false }
  let title: string
  if (data.outcome === "accepted") title = "Call answered"
  else if (data.outcome === "declined") title = "Call declined"
  else title = data.inviterName ? `${data.inviterName}'s call ended` : "Call ended"
  return {
    show: true,
    title,
    options: {
      icon: "/threa-logo-192.png",
      badge: "/threa-logo-192.png",
      tag: data.attemptId ? `call-${data.attemptId}` : "call",
      silent: true,
      renotify: false,
      data: { ...data, kind: "call_ring_cancel" as const },
    },
  }
}

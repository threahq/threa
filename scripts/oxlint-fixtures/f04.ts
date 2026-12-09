import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

export default {
  "apps/frontend/src/sync/stream-sync.ts": {
    source: "export const next = (tail) => Number(tail.latestBroadcastSequence) + 1",
    rule: "threa/no-broadcast-sequence-arithmetic",
  },
  "apps/frontend/src/sync/contiguity.ts": {
    source:
      "export const gap = (tail, event) => Number(event.broadcastSequence) > Number(tail.latestBroadcastSequence) + 1",
  },
  "apps/frontend/src/hooks/use-foo-landing.ts": {
    source: "export function useFooLanding(el) { useLayoutEffect(() => { el.scrollIntoView() }, [el]) }",
    rule: "threa/no-scroll-positioning-effect",
  },
  "apps/frontend/src/components/timeline/stream-content.tsx": {
    source: "export function useLanding(el) { useLayoutEffect(() => { el.scrollIntoView() }, [el]) }",
  },
  "apps/frontend/src/hooks/use-dismissals.ts": {
    source:
      "export function ensureListener(socket) { socket.on('link_preview:dismissed', (payload) => fanOut(payload)) }",
    rule: "threa/socket-listener-rearms-on-reconnect",
  },
  "apps/frontend/src/hooks/use-gated-dismissals.ts": {
    source:
      "export function useDismissals(socket, syncEngine) { useEffect(() => { const eventSource = syncEngine?.getLiveEventSource() ?? socket; eventSource?.on('link_preview:dismissed', apply) }, [socket, syncEngine]) }",
  },
  "apps/frontend/src/components/encryption/nudge.tsx": {
    source:
      "export function Nudge({ socket }) {\n  useEffect(() => {\n    // INV-53-allow: the backend re-emits the nudge\n    socket.on('e2e:rewrap_needed', handle)\n  }, [socket])\n  return null\n}",
  },
  "apps/frontend/src/sync/workspace-sync.ts": {
    source: "export function register(socket) { socket.on('stream:created', handle) }",
  },
  "apps/frontend/src/hooks/use-foo-landing.test.tsx": {
    source: "export function useLanding(el) { useLayoutEffect(() => { el.scrollIntoView() }, [el]) }",
  },
} satisfies Record<string, OxlintFixtureCase>

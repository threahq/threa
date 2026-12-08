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
  "apps/frontend/src/hooks/use-foo-landing.test.tsx": {
    source: "export function useLanding(el) { useLayoutEffect(() => { el.scrollIntoView() }, [el]) }",
  },
} satisfies Record<string, OxlintFixtureCase>

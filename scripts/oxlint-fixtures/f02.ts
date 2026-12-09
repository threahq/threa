import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

export default {
  "apps/frontend/src/components/f02/memo-parent.tsx": {
    source: "export const Outer = memo(function Outer() { const Inner = () => <span />; return <Inner /> })",
    rule: "threa/no-nested-component-definitions",
  },
  "apps/frontend/src/components/f02/memo-child.tsx": {
    source: "export function Outer() { const Inner = memo(() => <span />); return <Inner /> }",
    rule: "threa/no-nested-component-definitions",
  },
  "apps/frontend/src/components/f02/conditional-child.tsx": {
    source: "export function Outer({ on }) { const Inner = () => (on ? <b /> : null); return <Inner /> }",
    rule: "threa/no-nested-component-definitions",
  },
  "apps/frontend/src/hooks/use-f02-row.tsx": {
    source: "export function useRow() { const Row = () => <div />; return Row }",
    rule: "threa/no-nested-component-definitions",
  },
  "apps/frontend/src/lib/f02-factory.tsx": {
    source:
      "export function createSelectorContext() { function Provider({ children }) { return <>{children}</> }; return { Provider } }",
  },
  "apps/backoffice/src/hooks/use-f02-row.tsx": {
    source: "export function useRow() { const Row = () => <div />; return Row }",
    rule: "threa/no-nested-component-definitions",
  },
  "apps/frontend/src/components/f02/panel-button.tsx": {
    source:
      "export function View({ id }) { const { openPanel } = usePanel(); const open = () => openPanel(id); return <Button onClick={open}>open</Button> }",
    rule: "threa/no-button-navigation",
  },
  "apps/frontend/src/components/f02/panel-button.test.tsx": {
    source: "export function Harness() { return <button onClick={() => navigate('/x')}>go</button> }",
  },
  "apps/frontend/src/hooks/use-f02-cache.ts": {
    source: "export function useX() { const client = useQueryClient(); return client.getQueryData(['x']) }",
    rule: "threa/no-queryclient-getquerydata-in-render",
  },
  "apps/frontend/src/hooks/use-f02-observer.ts": {
    source:
      "export function useX() { return useQuery({ queryKey: ['x'], queryFn: () => null, enabled: false, staleTime: Infinity }) }",
    rule: "threa/no-queryclient-getquerydata-in-render",
  },
  "apps/frontend/src/hooks/use-cache-only-query.ts": {
    source:
      "export function useCacheOnlyQuery(queryKey) { return useQuery({ queryKey, queryFn: () => null, enabled: false, staleTime: Infinity }) }",
  },
  "apps/frontend/src/components/f02/reminder.tsx": {
    source: "export function Badge({ date }) { return <span title={date.toLocaleString()} /> }",
    rule: "threa/dates-via-lib-dates",
  },
  "apps/frontend/src/lib/f02-zone.ts": {
    source: "export const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone",
    rule: "threa/dates-via-lib-dates",
  },
  "apps/frontend/src/lib/dates.ts": {
    source: "export const deviceTimezone = () => Intl.DateTimeFormat().resolvedOptions().timeZone",
  },
  "apps/frontend/src/lib/f02-dates.test.ts": {
    source: "export const label = (date) => date.toLocaleDateString()",
  },
  "apps/frontend/src/components/f02/preview.tsx": {
    source: "export function Preview({ message }) { const text = message.contentMarkdown; return <span>{text}</span> }",
    rule: "threa/no-raw-markdown-render",
  },
  "apps/backoffice/src/components/f02/preview.tsx": {
    source: "export function Preview({ message }) { return <span>{message.contentMarkdown}</span> }",
    rule: "threa/no-raw-markdown-render",
  },
  "apps/frontend/src/lib/f02-toast.ts": {
    source: "import { toast as notify } from 'sonner'\nexport const saved = () => notify.success('Saved')",
    rule: "threa/no-success-toast",
  },
  "apps/frontend/src/lib/f02-toast-allowed.ts": {
    source:
      "import { toast } from 'sonner'\nexport const copied = () => toast.success('Copied') // INV-63-allow: clipboard copy from a closing menu",
  },
} satisfies Record<string, OxlintFixtureCase>

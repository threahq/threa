import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

export default {
  "apps/frontend/src/components/Nested.tsx": {
    source: "export function Outer() { function Inner() { return <span /> }; return <Inner /> }",
    rule: "threa/no-nested-component-definitions",
  },
  "apps/frontend/src/components/Query.tsx": {
    source: "export function View() { const x = queryClient.getQueryData(['x']); return <div>{x}</div> }",
    rule: "threa/no-queryclient-getquerydata-in-render",
  },
  "apps/frontend/src/components/Nav.tsx": {
    source: "export function View() { return <button onClick={() => navigate('/x')}>go</button> }",
    rule: "threa/no-button-navigation",
  },
  "apps/frontend/src/components/HookAfterReturn.tsx": {
    source:
      "export function View({ id }) { if (!id) return null; const label = useMemo(() => id, [id]); return <div>{label}</div> }",
    rule: "react-hooks/rules-of-hooks",
  },
  "apps/frontend/src/components/Db.tsx": {
    source: "import db from '@/db'; export const read = () => db",
    rule: "no-restricted-imports",
  },
  "apps/frontend/src/components/DbAllowed.tsx": {
    source:
      "// eslint-disable-next-line no-restricted-imports -- IDB adapter boundary\nimport db from '@/db'\nexport const read = () => db",
  },
  "apps/frontend/src/components/UnusedDisable.tsx": {
    source: "// eslint-disable-next-line no-restricted-imports -- stale fixture\nexport const value = 1",
    rule: null,
    severity: "warning",
  },
  "apps/frontend/src/components/Allowed.tsx": {
    source:
      "import { Link } from 'react-router-dom'; export function View() { const q = useQuery({ queryFn: () => queryClient.getQueryData(['x']) }); return <Link to='/x'>{q.data}</Link> }",
  },
  "apps/frontend/src/components/Action.tsx": {
    source: "export function View() { return <button onClick={() => setOpen(true)}>open</button> }",
  },
  "apps/frontend/src/test/mock.test.tsx": { source: "vi.mock('x')", rule: "threa/no-module-mock" },
  "apps/frontend/src/test/skip.test.tsx": { source: "describe.skip('x', () => {})", rule: "threa/no-disabled-tests" },
  "apps/frontend/src/components/Ternary.tsx": {
    source: "export const types = v ? ((Array.isArray(v) ? v : [v]) as string[]) : undefined",
  },
  "apps/frontend/src/components/NestedTernary.tsx": {
    source: "export const value = a ? b ? c : d : e",
    rule: "eslint-compat/no-nested-ternary",
  },
  "apps/frontend/src/components/timeline/reminder-picker-sheet.tsx": {
    source:
      "export function useReminderTimezone() { const { preferences } = usePreferences(); return preferences.timezone }",
    rule: "eslint-compat/no-restricted-syntax",
  },
  "apps/frontend/src/components/timeline/reminder-popover-content.tsx": {
    source: "export const label = (zone: string) => `in ${zone}`",
  },
  "apps/backoffice/src/components/Nested.tsx": {
    source: "export function Outer() { const Inner = () => <span />; return <Inner /> }",
    rule: "threa/no-nested-component-definitions",
  },
  "apps/control-plane/src/lib/Bad.ts": {
    source: "import x from '../features/users/internal.js'; export const read = () => x",
    rule: "threa/feature-boundaries",
  },
  "apps/control-plane/src/features/example/Good.ts": {
    source: "import x from '../../auth'; export const read = () => x",
  },
  "apps/db-read-proxy/tests/skip.test.ts": { source: "test.skip('x', () => {})", rule: "threa/no-disabled-tests" },
  "apps/enclave/src/env.ts": { source: "import 'dotenv/config'", rule: "no-restricted-imports" },
} satisfies Record<string, OxlintFixtureCase>

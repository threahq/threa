import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

export default {
  "apps/frontend/src/components/media-player/radix.tsx": {
    source: "import * as SliderPrimitive from '@radix-ui/react-slider'\nexport const Root = SliderPrimitive.Root",
    rule: "no-restricted-imports",
  },
  "apps/frontend/src/hooks/use-cmdk.ts": {
    source: "import { Command } from 'cmdk'\nexport const C = Command",
    rule: "no-restricted-imports",
  },
  "apps/frontend/src/components/ui/radix.tsx": {
    source: "import * as SliderPrimitive from '@radix-ui/react-slider'\nexport const Root = SliderPrimitive.Root",
  },
  "apps/frontend/src/components/ui/db.tsx": {
    source: "import { db } from '@/db'\nexport const read = () => db",
    rule: "no-restricted-imports",
  },
  "apps/frontend/src/components/editor/floating.tsx": {
    source: "import { useFloating } from '@floating-ui/react'\nexport const use = useFloating",
  },
  "apps/frontend/src/components/editor/radix.tsx": {
    source: "import * as Popover from '@radix-ui/react-popover'\nexport const Root = Popover.Root",
    rule: "no-restricted-imports",
  },
  "apps/frontend/src/components/composer/floating.tsx": {
    source: "import { useFloating } from '@floating-ui/react'\nexport const use = useFloating",
    rule: "no-restricted-imports",
  },
  "apps/backoffice/src/components/radix.tsx": {
    source: "import * as Dialog from '@radix-ui/react-dialog'\nexport const Root = Dialog.Root",
    rule: "no-restricted-imports",
  },
  "apps/backoffice/src/components/ui/radix.tsx": {
    source: "import * as Dialog from '@radix-ui/react-dialog'\nexport const Root = Dialog.Root",
  },
  "apps/frontend/src/components/timeline/relative-db.tsx": {
    source: "import { db } from '../../db'\nexport const read = () => db",
    rule: "no-restricted-imports",
  },
  "apps/frontend/src/pages/schema-db.tsx": {
    source: "import type { Stream } from '../db/schema'\nexport const pick = (s: Stream) => s",
    rule: "no-restricted-imports",
  },
  "apps/frontend/src/components/gallery/fetch.ts": {
    source: "export const load = (url: string) => fetch(url)",
    rule: "no-restricted-globals",
  },
  "apps/frontend/src/components/gallery/fetch-param.ts": {
    source: "export const load = (fetch: (url: string) => void) => fetch('/x')",
  },
  "apps/frontend/src/components/media-player/storage.ts": {
    source: "export const read = () => window.localStorage.getItem('k')",
    rule: "no-restricted-properties",
  },
  "apps/frontend/src/components/layout/get-db.tsx": {
    source: "export const read = (scope: { getDb(): unknown }) => scope.getDb()",
    rule: "eslint-compat/no-restricted-syntax",
  },
  "apps/frontend/src/components/layout/storage.test.tsx": {
    source: "localStorage.setItem('k', 'v')\nexport const db = (scope: { getDb(): unknown }) => scope.getDb()",
  },
  "apps/frontend/src/lib/storage.ts": {
    source: "export const read = () => localStorage.getItem('k')",
  },
  "apps/frontend/src/components/bots/bot-list.tsx": {
    source: "import { botsApi } from '@/api'\nexport const load = () => botsApi.list('ws')",
    rule: "threa/no-component-api-calls",
  },
  "apps/frontend/src/components/bots/use-bots.ts": {
    source: "import { botsApi } from '@/api'\nexport const load = () => botsApi.list('ws')",
  },
  "apps/frontend/src/components/bots/bot-list.test.tsx": {
    source: "import * as Api from '@/api'\nexport const spy = () => Api.botsApi.list('ws')",
  },
  "apps/frontend/src/pages/connect.tsx": {
    source: "import { api } from '@/api/client'\nexport const load = () => api.get('/x')",
  },
  "apps/frontend/src/components/stream-settings/view-tabs.tsx": {
    source: "import { Tabs } from '@/components/ui/tabs'\nexport const T = Tabs",
    rule: "no-restricted-imports",
  },
  "apps/frontend/src/pages/view-tabs.tsx": {
    source: "import { ResponsiveTabs } from '../components/ui/responsive-tabs'\nexport const T = ResponsiveTabs",
    rule: "no-restricted-imports",
  },
  "apps/frontend/src/components/view-tabs.tsx": {
    source: "import { Tabs } from './ui/tabs'\nexport const T = Tabs",
    rule: "no-restricted-imports",
  },
  "apps/frontend/src/components/layout/page-header-tabs.tsx": {
    source: "import { Tabs } from '@/components/ui/tabs'\nexport const T = Tabs",
  },
  "apps/frontend/src/components/quick-switcher/mode-tabs.tsx": {
    source: "import { ResponsiveTabs } from '@/components/ui/responsive-tabs'\nexport const T = ResponsiveTabs",
  },
  "apps/frontend/src/components/ui/responsive-tabs.tsx": {
    source: "import { TabsList } from './tabs'\nexport const T = TabsList",
  },
} satisfies Record<string, OxlintFixtureCase>

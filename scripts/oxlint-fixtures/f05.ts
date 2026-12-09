import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

const rawMutation = "import { useMutation } from '@tanstack/react-query'\nexport const use = useMutation"

export default {
  "apps/frontend/src/hooks/use-f05-save.ts": {
    source: rawMutation,
    rule: "no-restricted-imports",
  },
  "apps/frontend/src/hooks/use-f05-aliased.ts": {
    source:
      "import { useQuery, useMutation as useRawMutation } from '@tanstack/react-query'\nexport const use = [useQuery, useRawMutation]",
    rule: "no-restricted-imports",
  },
  "apps/frontend/src/hooks/use-f05-save.test.tsx": {
    source: rawMutation,
    rule: "no-restricted-imports",
  },
  "apps/frontend/src/components/settings/f05-save.tsx": {
    source: rawMutation,
    rule: "no-restricted-imports",
  },
  "apps/frontend/src/components/ui/f05-save.tsx": {
    source: rawMutation,
    rule: "no-restricted-imports",
  },
  "apps/frontend/src/components/editor/f05-save.tsx": {
    source: rawMutation,
    rule: "no-restricted-imports",
  },
  "apps/frontend/src/hooks/use-regenerate-title.ts": {
    source: rawMutation,
    rule: "no-restricted-imports",
  },
  "apps/frontend/src/hooks/use-action-mutation.ts": {
    source: rawMutation,
  },
  "apps/frontend/src/hooks/use-f05-query.ts": {
    source:
      "import { useQuery, useQueryClient } from '@tanstack/react-query'\nexport const use = [useQuery, useQueryClient]",
  },
  "apps/frontend/src/hooks/use-f05-action.ts": {
    source: "import { useActionMutation } from '@/hooks/use-action-mutation'\nexport const use = useActionMutation",
  },
} satisfies Record<string, OxlintFixtureCase>

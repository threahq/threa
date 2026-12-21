import type { OxlintFixtureCase } from "../../eslint/lib/oxlint"

export default {
  "apps/frontend/src/components/raw-lucide.tsx": {
    source: 'import { Pencil } from "lucide-react"\nexport const Icon = Pencil',
    rule: "no-restricted-imports",
  },
  "apps/frontend/src/components/icons.ts": {
    source: 'export { Pencil as EditIcon } from "lucide-react"',
  },
  "apps/frontend/src/components/sized-button.tsx": {
    source:
      'import { Button } from "@/components/ui/button"\nexport const B = () => <Button className="h-7">Go</Button>',
    rule: "eslint-compat/no-restricted-syntax",
  },
  "apps/frontend/src/components/scale-button.tsx": {
    source:
      'import { Button } from "@/components/ui/button"\nexport const B = () => <Button size="sm" className="w-full">Go</Button>',
  },
} satisfies Record<string, OxlintFixtureCase>

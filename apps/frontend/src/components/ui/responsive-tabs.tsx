import type { ReactNode } from "react"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select"
import { TabsList, TabsTrigger } from "./tabs"

interface ResponsiveTabsProps<T extends string> {
  tabs: readonly T[]
  labels: Record<T, string>
  value: T
  onValueChange: (value: T) => void
  "aria-label": string
  columns?: number
  children?: ReactNode
}

export function ResponsiveTabs<T extends string>({
  tabs,
  labels,
  value,
  onValueChange,
  "aria-label": ariaLabel,
  columns,
  children,
}: ResponsiveTabsProps<T>) {
  const cols = columns ?? tabs.length

  return (
    <>
      <div className="sm:hidden">
        <Select value={value} onValueChange={(v) => onValueChange(v as T)}>
          <SelectTrigger className="h-11 text-sm" aria-label={ariaLabel}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {tabs.map((tab) => (
              <SelectItem key={tab} value={tab}>
                {labels[tab]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {children ?? (
        <TabsList className="hidden sm:grid w-full" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {tabs.map((tab) => (
            <TabsTrigger key={tab} value={tab}>
              {labels[tab]}
            </TabsTrigger>
          ))}
        </TabsList>
      )}
    </>
  )
}

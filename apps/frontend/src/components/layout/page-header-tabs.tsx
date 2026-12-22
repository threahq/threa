import type { ReactNode } from "react"
import { Link, useParams } from "react-router-dom"
import { type LucideIcon } from "@/components/icons"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { PagePaneHeader, usePageHeaderFit } from "@/components/panes/page-pane-chrome"
import { ScrollFade } from "@/components/panes/scroll-fade"
import { useMeasuredWidth } from "@/hooks/use-element-width"
import { useIsMobile } from "@/hooks/use-mobile"
import { cn } from "@/lib/utils"

export interface PageHeaderTab {
  value: string
  label: string
  href: string
  badge?: ReactNode
}

interface PageHeaderTabsProps {
  backTo: string
  icon: LucideIcon
  title: string
  value: string
  tabs: PageHeaderTab[]
  actions?: ReactNode
}

export function PageHeaderTabs({ backTo, icon: Icon, title, value, tabs, actions }: PageHeaderTabsProps) {
  const { workspaceId } = useParams<{ workspaceId: string }>()
  const isMobile = useIsMobile()
  const [listRef, listWidth] = useMeasuredWidth<HTMLDivElement>()
  const [actionsRef, actionsWidth] = useMeasuredWidth<HTMLDivElement>()
  const { fits, measureRefs } = usePageHeaderFit(listWidth + (actionsWidth > 0 ? actionsWidth + 8 : 0))
  const stacked = isMobile || !fits
  const controls = (
    <div className={cn("flex min-w-0 items-center gap-2", stacked && "justify-center")}>
      <div className="min-w-0 overflow-x-auto scrollbar-none">
        <Tabs value={value}>
          <TabsList ref={listRef} className="h-8 w-max">
            {tabs.map((t) => (
              <TabsTrigger key={t.value} value={t.value} asChild>
                <Link to={t.href} className="text-xs px-2.5 py-1">
                  {t.label}
                  {t.badge}
                </Link>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>
      <div ref={actionsRef} className="shrink-0 empty:hidden">
        {actions}
      </div>
    </div>
  )

  return (
    <>
      <PagePaneHeader
        workspaceId={workspaceId!}
        back={{ to: backTo, label: "Back to workspace" }}
        icon={<Icon className="h-5 w-5 shrink-0 text-muted-foreground" />}
        title={title}
        measureRefs={measureRefs}
        canFoldControls={!stacked}
        scrollFade={!stacked}
      >
        {!stacked && controls}
      </PagePaneHeader>
      {stacked && (
        <div className="relative px-4 pb-2">
          {controls}
          <ScrollFade />
        </div>
      )}
    </>
  )
}

import { useInPaneDrawer, usePanel } from "@/contexts"

export function useHeaderTabbed(): boolean {
  const { tabbed } = usePanel()
  const inDrawer = useInPaneDrawer()
  return tabbed && !inDrawer
}

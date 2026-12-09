import { type RefObject, useLayoutEffect } from "react"

export function useCommittedSidebarWidth(shellRef: RefObject<HTMLElement | null>, width: number, sidebarState: string) {
  useLayoutEffect(() => {
    shellRef.current?.style.setProperty("--nav-sidebar-width", `${width}px`)
    shellRef.current?.style.setProperty("--nav-sidebar-shell-width", `${width}px`)
  }, [shellRef, sidebarState, width])
}

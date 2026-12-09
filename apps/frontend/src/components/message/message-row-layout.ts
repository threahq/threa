import { cn } from "@/lib/utils"

export const MESSAGE_ROW_HEAD_PADDING = "pt-3 pb-0.5"
export const MESSAGE_ROW_CONTINUATION_PADDING = "py-0.5"

export function messageRowToolbarClassName(continuation?: boolean): string {
  return cn(
    "reveal-actions-hover-only absolute right-0 z-10 hidden pl-8 pr-4 sm:block",
    continuation ? "bottom-[calc(100%-2px)]" : "bottom-[calc(100%-12px)]"
  )
}

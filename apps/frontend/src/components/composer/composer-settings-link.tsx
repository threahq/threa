import { memo } from "react"
import { Link } from "react-router-dom"
import { SettingsIcon } from "@/components/icons"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useComposerActionSide } from "@/hooks/use-composer-action-side"
import { useSettingHref } from "@/hooks/use-setting-href"
import { SETTING_NOTE_TEXT } from "@/components/settings/setting-text"
import { cn } from "@/lib/utils"

const LABEL = "Composer settings"
const SEND_HINT_ACTION = "Change send key"

export const FOOT_MENU_ROW = "h-11 w-full justify-start gap-2 px-2 text-sm sm:h-9"

function useComposerSetting() {
  return useComposerActionSide() === "left" ? "send-side" : "send-key"
}

export function ComposerSettingsMenuRow({ onNavigate }: { onNavigate: () => void }) {
  const href = useSettingHref(useComposerSetting())
  if (!href) return null
  return (
    <Button asChild variant="ghost" className={FOOT_MENU_ROW}>
      <Link to={href} onPointerDown={(e) => e.preventDefault()} onClick={onNavigate}>
        <SettingsIcon className="h-4 w-4" aria-hidden />
        {LABEL}
      </Link>
    </Button>
  )
}

const HINT_CLASS = cn("text-muted-foreground select-none", SETTING_NOTE_TEXT)
const COARSE_TARGET =
  "relative [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:inset-x-0 [@media(pointer:coarse)]:after:top-1/2 [@media(pointer:coarse)]:after:h-11 [@media(pointer:coarse)]:after:-translate-y-1/2"

export const ComposerSendHint = memo(function ComposerSendHint({ hint }: { hint: string }) {
  const href = useSettingHref("send-key")
  if (!href) return <span className={cn(HINT_CLASS, "pointer-events-none")}>{hint}</span>
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link
          to={href}
          className={cn(
            HINT_CLASS,
            COARSE_TARGET,
            "rounded-inline underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
          )}
        >
          {hint}
          <span className="sr-only">, {SEND_HINT_ACTION.toLowerCase()}</span>
        </Link>
      </TooltipTrigger>
      <TooltipContent side="top" className="text-xs">
        {SEND_HINT_ACTION}
      </TooltipContent>
    </Tooltip>
  )
})

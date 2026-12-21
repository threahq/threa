import { Link } from "react-router-dom"
import { SettingsIcon } from "@/components/icons"
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu"
import { useSettingHref } from "@/hooks/use-setting-href"
import type { SettingId } from "@/components/settings/settings-registry"

export function SettingsMenuItem({
  setting,
  label,
  separatorBefore = false,
}: {
  setting: SettingId
  label: string
  separatorBefore?: boolean
}) {
  const href = useSettingHref(setting)
  if (!href) return null
  return (
    <>
      {separatorBefore && <DropdownMenuSeparator />}
      <DropdownMenuItem asChild>
        <Link to={href}>
          <SettingsIcon className="mr-2 h-4 w-4" />
          {label}
        </Link>
      </DropdownMenuItem>
    </>
  )
}

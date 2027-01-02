import type { ReactNode } from "react"
import { Link } from "react-router-dom"
import { useSettingHref } from "@/hooks/use-setting-href"
import type { SettingId } from "@/components/settings/settings-registry"
import { useSettingsLinkHistory, type SettingsLinkHistory } from "@/components/settings/settings-link-history"

const SETTINGS_LINK_CLASS =
  "relative rounded-inline font-medium text-foreground underline underline-offset-2 after:absolute after:-inset-x-1 after:-inset-y-3.5 after:content-[''] hover:text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring sm:after:hidden [@media(pointer:coarse)]:after:block"

export function SettingsLink(
  props: { children: ReactNode; leavesWindow?: boolean } & ({ setting: SettingId } | { to: string })
) {
  const inWindow = useSettingsLinkHistory()
  const history: SettingsLinkHistory = props.leavesWindow ? {} : inWindow
  if ("to" in props) {
    return (
      <HistoryLink to={props.to} history={history}>
        {props.children}
      </HistoryLink>
    )
  }
  return (
    <RegistrySettingsLink setting={props.setting} history={history}>
      {props.children}
    </RegistrySettingsLink>
  )
}

function RegistrySettingsLink({
  setting,
  history,
  children,
}: {
  setting: SettingId
  history: SettingsLinkHistory
  children: ReactNode
}) {
  const href = useSettingHref(setting)
  if (!href) return <>{children}</>
  return (
    <HistoryLink to={href} history={history}>
      {children}
    </HistoryLink>
  )
}

function HistoryLink({ to, history, children }: { to: string; history: SettingsLinkHistory; children: ReactNode }) {
  return (
    <Link to={to} state={history.state} className={SETTINGS_LINK_CLASS}>
      {children}
    </Link>
  )
}

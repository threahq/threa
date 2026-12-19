import type { UserPreferences } from "@threahq/types"

export function applyPreferencesToDOM(prefs: UserPreferences) {
  const root = document.documentElement

  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches
  const dark = prefs.theme === "dark" || (prefs.theme === "system" && prefersDark)
  root.classList.toggle("dark", dark)

  root.dataset.messageDisplay = prefs.messageDisplay

  root.classList.toggle("reduced-motion", prefs.accessibility.reducedMotion)
  root.classList.toggle("high-contrast", prefs.accessibility.highContrast)
  root.dataset.fontSize = prefs.accessibility.fontSize
  root.dataset.fontFamily = prefs.accessibility.fontFamily

  matchSystemBarToPageColor()
}

function matchSystemBarToPageColor() {
  const pageColor = getComputedStyle(document.body).backgroundColor
  for (const meta of document.querySelectorAll('meta[name="theme-color"]')) {
    meta.setAttribute("content", pageColor)
  }
}

export function getResolvedTheme(theme: UserPreferences["theme"]): "light" | "dark" {
  if (theme === "system") {
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"
  }
  return theme
}

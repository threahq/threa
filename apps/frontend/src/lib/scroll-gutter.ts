const CSS_VAR = "--scrollbar-gutter"

export function trackScrollbarGutter(): void {
  if (typeof document === "undefined") return
  const probe = document.createElement("div")
  probe.setAttribute("aria-hidden", "true")
  probe.style.cssText =
    "position:fixed;top:0;left:-200px;width:100px;height:50px;overflow-y:hidden;scrollbar-gutter:stable;visibility:hidden"
  document.body.appendChild(probe)
  new ResizeObserver(() => {
    document.documentElement.style.setProperty(CSS_VAR, `${probe.offsetWidth - probe.clientWidth}px`)
  }).observe(probe)
}

export function flashPane(paneId: string): void {
  const pane = document.querySelector<HTMLElement>(`[data-panel-tab="${CSS.escape(paneId)}"]`)
  if (!pane) return
  pane.classList.remove("pane-flash")
  void pane.offsetWidth
  pane.classList.add("pane-flash")
  pane.addEventListener("animationend", () => pane.classList.remove("pane-flash"), { once: true })
}

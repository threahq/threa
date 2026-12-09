export function overlayOwnsEscape(): boolean {
  return (
    document.querySelector(
      '[role="dialog"][data-state="open"],[role="alertdialog"][data-state="open"],[role="menu"][data-state="open"]'
    ) != null ||
    Array.from(document.querySelectorAll("[data-radix-popper-content-wrapper]")).some(
      (wrapper) => wrapper.querySelector('[role="tooltip"]') == null
    )
  )
}

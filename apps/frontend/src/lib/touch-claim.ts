export function startedOnTouchClaimingElement(target: EventTarget | null): boolean {
  let node = target instanceof Element ? target : null
  while (node) {
    if (window.getComputedStyle(node).touchAction === "none") return true
    node = node.parentElement
  }
  return false
}

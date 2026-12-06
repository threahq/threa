import { DRAWN_EMOJI } from "@/lib/range-text"

let restoreHeldEmoji: (() => void) | undefined

/**
 * A drawn emoji is an empty element, which a copy would skip. The browser reads the selection after this event
 * returns, so each emoji in it holds its character until then, and the copy keeps every rule the browser has for
 * text and formatting. Chromium writes each copied element's computed style into the HTML, so the sprite's class
 * comes off for the same moment and what is pasted elsewhere is the character alone. Both are put back before the
 * next paint: the character is never drawn.
 */
function holdEmojiTextForCopy(event: ClipboardEvent): void {
  // A second copy in the same frame would otherwise record the sprites without their class and restore them so.
  restoreHeldEmoji?.()
  if (event.defaultPrevented) return
  const selection = document.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return
  const range = selection.getRangeAt(0)
  const root = range.commonAncestorContainer
  const scope = root instanceof Element ? root : root.parentElement
  if (!scope) return
  const sprites = Array.from(scope.querySelectorAll<HTMLElement>(`span${DRAWN_EMOJI}`)).filter((sprite) =>
    range.intersectsNode(sprite)
  )
  if (sprites.length === 0) return
  const classNames = sprites.map((sprite) => sprite.className)
  for (const sprite of sprites) {
    sprite.textContent = sprite.dataset.emoji!
    sprite.removeAttribute("class")
  }
  restoreHeldEmoji = () => {
    restoreHeldEmoji = undefined
    sprites.forEach((sprite, index) => {
      sprite.textContent = ""
      sprite.className = classNames[index]
    })
  }
  requestAnimationFrame(() => restoreHeldEmoji?.())
}

export function installEmojiCopy(): () => void {
  document.addEventListener("copy", holdEmojiTextForCopy)
  return () => document.removeEventListener("copy", holdEmojiTextForCopy)
}

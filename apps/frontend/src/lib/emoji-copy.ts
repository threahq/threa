let restoreHeldEmoji: (() => void) | undefined

function holdEmojiTextForCopy(event: ClipboardEvent): void {
  restoreHeldEmoji?.()
  if (event.defaultPrevented) return
  const selection = document.getSelection()
  if (!selection || selection.isCollapsed) return
  const ranges = Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index))
  const sprites = Array.from(document.querySelectorAll<HTMLElement>(".emoji-sprite")).filter((sprite) =>
    ranges.some((range) => range.intersectsNode(sprite))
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

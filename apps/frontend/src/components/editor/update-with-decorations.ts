import type { ReactNodeViewRendererOptions } from "@tiptap/react"

export const updateWithDecorations: ReactNodeViewRendererOptions["update"] = ({
  oldNode,
  newNode,
  oldDecorations,
  newDecorations,
  updateProps,
}) => {
  if (oldNode !== newNode || oldDecorations !== newDecorations) updateProps()
  return true
}

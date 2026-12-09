export function computeAutoReadAttention(args: {
  isVisible: boolean
  isFocused: boolean
  isMobile: boolean
  isCoarsePointer: boolean
}): boolean {
  return args.isVisible && (args.isFocused || (args.isMobile && args.isCoarsePointer))
}

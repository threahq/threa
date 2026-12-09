export function deepLinkDebug(...args: unknown[]) {
  if (typeof window !== "undefined" && (window as { __threaDeepLinkDebug?: boolean }).__threaDeepLinkDebug) {
    console.debug("[deeplink]", ...args)
  }
}

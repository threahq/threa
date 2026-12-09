import { useCallback, useContext, useEffect, useMemo, useRef } from "react"
import {
  UNSAFE_DataRouterContext,
  useLocation,
  useNavigate,
  useNavigationType,
  useSearchParams,
  type Location,
  type NavigationType,
} from "react-router-dom"
import type { Cover, PopsToCloseState } from "@/lib/covers"

export function useCoverClose(cover: Cover): () => void {
  return useCoverHistory(cover).close
}

function entryUrl(pathname: string, params: URLSearchParams): string {
  const sorted = new URLSearchParams(params)
  sorted.sort()
  return `${pathname}?${sorted.toString()}`
}

export interface CoverLanding {
  pathname: string
  params: URLSearchParams
}

export function useCoverHistory(cover: Cover): {
  close: () => void
  closeTo: (landings: readonly [CoverLanding, ...CoverLanding[]]) => void
} {
  const location = useLocation()
  const navigate = useNavigate()
  const navigationType = useNavigationType()
  const [, setSearchParams] = useSearchParams()

  const claimed = useRef(new Set<string>())
  const beneathOf = useRef(new Map<string, string>())
  const previous = useRef<{ key: string; url: string; entry: string } | null>(null)
  const observe = useCallback(
    (at: Location, action: NavigationType) => {
      if (at.key === previous.current?.key) return
      const params = new URLSearchParams(at.search)
      const url = `${at.pathname}?${params.toString()}`
      const entry = entryUrl(at.pathname, params)
      const open = params.has(cover[0])
      for (const param of cover) params.delete(param)
      const beneath = `${at.pathname}?${params.toString()}`
      const before = previous.current
      previous.current = { key: at.key, url, entry }
      const attested = (at.state as PopsToCloseState | null)?.popsToClose === cover[0]
      const onTopOfBefore = before !== null && (action === "REPLACE" || url === before.url)
      if (attested) beneathOf.current.set(at.key, entryUrl(at.pathname, params))
      else if (before !== null && action !== "POP") {
        const inherited = onTopOfBefore ? beneathOf.current.get(before.key) : before.entry
        if (inherited !== undefined) beneathOf.current.set(at.key, inherited)
      }
      if (!open) return
      const pushedOverBeneath = action === "PUSH" && before?.url === beneath
      const onTop = onTopOfBefore && claimed.current.has(before.key)
      if (attested || pushedOverBeneath || onTop) claimed.current.add(at.key)
    },
    [cover]
  )

  const router = useContext(UNSAFE_DataRouterContext)?.router ?? null
  useEffect(() => {
    if (!router) return
    observe(router.state.location, router.state.historyAction)
    return router.subscribe((state) => observe(state.location, state.historyAction))
  }, [observe, router])

  useEffect(() => {
    if (router) return
    observe(location, navigationType)
  }, [location, navigationType, observe, router])

  const close = useCallback(() => {
    if (claimed.current.delete(location.key)) {
      navigate(-1)
      return
    }
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev)
        for (const param of cover) next.delete(param)
        return next
      },
      { replace: true }
    )
  }, [cover, location.key, navigate, setSearchParams])

  const closeTo = useCallback(
    (landings: readonly [CoverLanding, ...CoverLanding[]]) => {
      const open = new URLSearchParams(location.search).has(cover[0])
      const beneath = beneathOf.current.get(location.key)
      if (open && landings.some(({ pathname, params }) => entryUrl(pathname, params) === beneath)) {
        beneathOf.current.delete(location.key)
        navigate(-1)
        return
      }
      const [{ pathname, params }] = landings
      const query = params.toString()
      navigate(query ? `${pathname}?${query}` : pathname, { replace: true })
    },
    [cover, location.key, location.search, navigate]
  )

  return useMemo(() => ({ close, closeTo }), [close, closeTo])
}

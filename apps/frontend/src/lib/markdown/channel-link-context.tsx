import { createContext, useContext, useMemo, type ReactNode } from "react"
import { type StreamType } from "@threahq/types"
import { isLinkableStreamType, streamLabel } from "@/lib/streams"

interface ChannelLinkContextValue {
  getChannelUrl: (slug: string) => string | null
  getChannelUrlById: (id: string) => string | null
  getChannelChipById: (id: string) => { type: StreamType; label: string } | null
}

const ChannelLinkContext = createContext<ChannelLinkContextValue | null>(null)

interface ChannelLinkProviderProps {
  workspaceId: string
  streams: ReadonlyArray<{ id: string; type: StreamType; slug: string | null; displayName?: string | null }>
  children: ReactNode
}

export function ChannelLinkProvider({ workspaceId, streams, children }: ChannelLinkProviderProps) {
  const value = useMemo<ChannelLinkContextValue>(() => {
    const slugToUrl = new Map<string, string>()
    const idToUrl = new Map<string, string>()
    const idToChip = new Map<string, { type: StreamType; label: string }>()
    for (const stream of streams) {
      if (isLinkableStreamType(stream.type)) {
        const url = `/w/${workspaceId}/s/${stream.id}`
        idToUrl.set(stream.id, url)
        idToChip.set(stream.id, { type: stream.type, label: streamLabel(stream) })
        if (stream.slug) slugToUrl.set(stream.slug, url)
      }
    }
    return {
      getChannelUrl: (slug: string) => slugToUrl.get(slug) ?? null,
      getChannelUrlById: (id: string) => idToUrl.get(id) ?? null,
      getChannelChipById: (id: string) => idToChip.get(id) ?? null,
    }
  }, [workspaceId, streams])

  return <ChannelLinkContext.Provider value={value}>{children}</ChannelLinkContext.Provider>
}

export function useChannelUrl(): (slug: string) => string | null {
  const context = useContext(ChannelLinkContext)
  if (!context) {
    return () => null
  }
  return context.getChannelUrl
}

export function useChannelUrlById(): (id: string) => string | null {
  const context = useContext(ChannelLinkContext)
  if (!context) {
    return () => null
  }
  return context.getChannelUrlById
}

export function useChannelChipById(): (id: string) => { type: StreamType; label: string } | null {
  const context = useContext(ChannelLinkContext)
  if (!context) {
    return () => null
  }
  return context.getChannelChipById
}

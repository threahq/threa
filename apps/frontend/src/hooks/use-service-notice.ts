import { useQuery } from "@tanstack/react-query"

async function fetchServiceNotice(): Promise<string | null> {
  const response = await fetch("/service-status.json", {
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error("Could not load service status")

  const status: { message?: unknown } | null = await response.json()
  if (status?.message === null || typeof status?.message === "string") return status.message

  throw new Error("Invalid service status")
}

export function useServiceNotice(enabled: boolean) {
  return useQuery({
    queryKey: ["service-status"],
    queryFn: fetchServiceNotice,
    enabled,
    networkMode: "always",
    staleTime: 0,
    retry: false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    refetchInterval: 60_000,
  })
}

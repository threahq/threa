import { useQuery } from "@tanstack/react-query"

import { parseServiceNotice, SERVICE_NOTICE_PUBLIC_PATH } from "../../service-notice/contract"

async function fetchServiceNotice() {
  const response = await fetch(SERVICE_NOTICE_PUBLIC_PATH, {
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) throw new Error("Could not load service status")

  const status = parseServiceNotice(await response.json())
  if (status) return status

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

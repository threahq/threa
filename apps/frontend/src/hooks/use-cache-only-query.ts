import { useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query"

export function useCacheOnlyQuery<TData, TSelected = TData | null>(
  queryKey: QueryKey,
  select?: (data: TData | null) => TSelected
): TSelected | undefined {
  const queryClient = useQueryClient()
  const { data } = useQuery<TData | null, Error, TSelected>({
    queryKey,
    queryFn: () => queryClient.getQueryData<TData>(queryKey) ?? null,
    enabled: false,
    staleTime: Infinity,
    select,
  })
  return data
}

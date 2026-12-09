import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { toast } from "sonner"
import { aiUsageApi } from "@/api"
import type { UpdateAIBudgetInput, AIBudgetResponse, SetAIUserLimitsInput } from "@threahq/types"

export const aiUsageKeys = {
  all: ["ai-usage"] as const,
  usage: (workspaceId: string, timezone: string) => [...aiUsageKeys.all, "usage", workspaceId, timezone] as const,
  recentUsage: (workspaceId: string) => [...aiUsageKeys.all, "recent", workspaceId] as const,
  budget: (workspaceId: string, timezone: string) => [...aiUsageKeys.all, "budget", workspaceId, timezone] as const,
  userLimits: (workspaceId: string) => [...aiUsageKeys.all, "user-limits", workspaceId] as const,
}

export function useAIUsage(workspaceId: string, timezone: string | null) {
  return useQuery({
    queryKey: aiUsageKeys.usage(workspaceId, timezone ?? "unresolved"),
    queryFn: () => aiUsageApi.getUsage(workspaceId, timezone!),
    enabled: !!workspaceId && timezone !== null,
  })
}

export function useAIBudget(workspaceId: string, timezone: string | null) {
  return useQuery({
    queryKey: aiUsageKeys.budget(workspaceId, timezone ?? "unresolved"),
    queryFn: () => aiUsageApi.getBudget(workspaceId, timezone!),
    enabled: !!workspaceId && timezone !== null,
  })
}

export function useUpdateAIBudget(workspaceId: string, timezone: string | null) {
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (input: UpdateAIBudgetInput) => {
      if (timezone === null) throw new Error("Cannot update the budget before the reporting timezone resolves")
      return aiUsageApi.updateBudget(workspaceId, timezone, input)
    },
    showResult: (data: AIBudgetResponse) => {
      queryClient.setQueryData(aiUsageKeys.budget(workspaceId, timezone ?? "unresolved"), data)
      queryClient.invalidateQueries({
        queryKey: [...aiUsageKeys.all, "budget", workspaceId],
        predicate: (query) => query.queryKey[query.queryKey.length - 1] !== timezone,
      })
    },
    onError: () => toast.error("Could not save AI budget"),
  })
}

export function useAIUserLimits(workspaceId: string) {
  return useQuery({
    queryKey: aiUsageKeys.userLimits(workspaceId),
    queryFn: () => aiUsageApi.listUserLimits(workspaceId),
    enabled: !!workspaceId,
  })
}

export function useSetAIUserLimits(workspaceId: string) {
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: ({ userId, input }: { userId: string; input: SetAIUserLimitsInput }) =>
      aiUsageApi.setUserLimits(workspaceId, userId, input),
    resultShownBy: "refetch: onSuccess invalidates the user limits",
    onSuccess: () => queryClient.invalidateQueries({ queryKey: aiUsageKeys.userLimits(workspaceId) }),
  })
}

export function useResetAIUserLimits(workspaceId: string) {
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (userId: string) => aiUsageApi.resetUserLimits(workspaceId, userId),
    resultShownBy: "refetch: onSuccess invalidates the user limits",
    onSuccess: () => queryClient.invalidateQueries({ queryKey: aiUsageKeys.userLimits(workspaceId) }),
  })
}

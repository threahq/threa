import { createContext, useContext, useEffect, useCallback, useMemo, type ReactNode } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { toast } from "sonner"
import { preferencesApi } from "@/api"
import { workspaceKeys } from "@/hooks/use-workspaces"
import { useWorkspaceUserPreferences } from "@/stores/workspace-store"
import { db } from "@/db"
import { useAccountScopeOptional } from "@/auth/account-scope"
import { applyPreferencesToDOM, getResolvedTheme } from "@/lib/apply-preferences"
import type {
  UserPreferences,
  UpdateUserPreferencesInput,
  AccessibilityPreferences,
  WorkspaceBootstrap,
} from "@threahq/types"

const APPEARANCE_STORAGE_KEY = "threa-appearance"

function cacheAppearanceToLocalStorage(prefs: UserPreferences, accountId: string | null) {
  const appearance = {
    theme: prefs.theme,
    fontSize: prefs.accessibility.fontSize,
    fontFamily: prefs.accessibility.fontFamily,
    reducedMotion: prefs.accessibility.reducedMotion,
    highContrast: prefs.accessibility.highContrast,
    messageDisplay: prefs.messageDisplay,
  }
  const serialized = JSON.stringify(appearance)
  localStorage.setItem(APPEARANCE_STORAGE_KEY, serialized)
  if (accountId) {
    localStorage.setItem(`${APPEARANCE_STORAGE_KEY}:${accountId}`, serialized)
  }
}

interface SaveOptions {
  errorShownInPlace?: boolean
}

interface PreferencesContextValue {
  preferences: UserPreferences | null
  resolvedTheme: "light" | "dark"
  isLoading: boolean
  updatePreference: <K extends keyof UpdateUserPreferencesInput>(
    key: K,
    value: UpdateUserPreferencesInput[K],
    options?: SaveOptions
  ) => Promise<void>
  updatePreferences: (input: UpdateUserPreferencesInput) => Promise<void>
  updateAccessibility: (updates: Partial<AccessibilityPreferences>) => Promise<void>
  updateKeyboardShortcut: (actionId: string, keyBinding: string) => Promise<void>
  resetKeyboardShortcut: (actionId: string) => Promise<void>
  resetAllKeyboardShortcuts: () => Promise<void>
}

const PreferencesContext = createContext<PreferencesContextValue | null>(null)

interface PreferencesProviderProps {
  workspaceId: string
  children: ReactNode
}

export function PreferencesProvider({ workspaceId, children }: PreferencesProviderProps) {
  const queryClient = useQueryClient()

  const idbPrefs = useWorkspaceUserPreferences(workspaceId)
  const preferences = (idbPrefs as UserPreferences | undefined) ?? null

  const resolvedTheme = useMemo(() => {
    if (!preferences) return "light"
    return getResolvedTheme(preferences.theme)
  }, [preferences])

  const accountId = useAccountScopeOptional()?.activeWorkosUserId ?? null

  useEffect(() => {
    if (!preferences) return
    applyPreferencesToDOM(preferences)
    cacheAppearanceToLocalStorage(preferences, accountId)
  }, [preferences, accountId])

  useEffect(() => {
    if (!preferences || preferences.theme !== "system") return

    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)")
    const handleChange = () => {
      applyPreferencesToDOM(preferences)
    }

    mediaQuery.addEventListener("change", handleChange)
    return () => mediaQuery.removeEventListener("change", handleChange)
  }, [preferences])

  const mutation = useActionMutation({
    mutationFn: (input: UpdateUserPreferencesInput) => preferencesApi.update(workspaceId, input),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: workspaceKeys.bootstrap(workspaceId) })

      // eslint-disable-next-line threa/bootstrap-cache-read -- rollback snapshot of the entry this mutation patches
      const previousBootstrap = queryClient.getQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId))

      if (previousBootstrap?.userPreferences) {
        const newPreferences: UserPreferences = {
          ...previousBootstrap.userPreferences,
          ...input,
          accessibility:
            input.accessibility !== undefined
              ? { ...previousBootstrap.userPreferences.accessibility, ...input.accessibility }
              : previousBootstrap.userPreferences.accessibility,
          keyboardShortcuts:
            input.keyboardShortcuts !== undefined
              ? input.keyboardShortcuts
              : previousBootstrap.userPreferences.keyboardShortcuts,
          updatedAt: new Date().toISOString(),
        }

        queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), {
          ...previousBootstrap,
          userPreferences: newPreferences,
        })

        db.userPreferences.put({
          ...newPreferences,
          id: workspaceId,
          workspaceId,
          _cachedAt: Date.now(),
        })
      }

      return { previousBootstrap }
    },
    onError: (_err, _input, context) => {
      if (context?.previousBootstrap) {
        queryClient.setQueryData(workspaceKeys.bootstrap(workspaceId), context.previousBootstrap)
        if (context.previousBootstrap.userPreferences) {
          db.userPreferences.put({
            ...context.previousBootstrap.userPreferences,
            id: workspaceId,
            workspaceId,
            _cachedAt: Date.now(),
          })
        }
      }
    },
    showResult: (newPreferences) => {
      queryClient.setQueryData<WorkspaceBootstrap>(workspaceKeys.bootstrap(workspaceId), (old) => {
        if (!old) return old
        return { ...old, userPreferences: newPreferences }
      })
    },
  })

  const { mutateAsync } = mutation

  const save = useCallback(
    async (input: UpdateUserPreferencesInput, options?: SaveOptions) => {
      try {
        await mutateAsync(input)
      } catch (error) {
        if (!options?.errorShownInPlace) toast.error("Failed to save settings")
        throw error
      }
    },
    [mutateAsync]
  )

  const updatePreference = useCallback(
    async <K extends keyof UpdateUserPreferencesInput>(
      key: K,
      value: UpdateUserPreferencesInput[K],
      options?: SaveOptions
    ) => {
      await save({ [key]: value } as UpdateUserPreferencesInput, options)
    },
    [save]
  )

  const updatePreferences = useCallback(
    async (input: UpdateUserPreferencesInput) => {
      await save(input)
    },
    [save]
  )

  const updateAccessibility = useCallback(
    async (updates: Partial<AccessibilityPreferences>) => {
      await save({ accessibility: updates })
    },
    [save]
  )

  const updateKeyboardShortcut = useCallback(
    async (actionId: string, keyBinding: string) => {
      const currentShortcuts = { ...(preferences?.keyboardShortcuts ?? {}) }
      currentShortcuts[actionId] = keyBinding
      await save({ keyboardShortcuts: currentShortcuts })
    },
    [save, preferences?.keyboardShortcuts]
  )

  const resetKeyboardShortcut = useCallback(
    async (actionId: string) => {
      const currentShortcuts = { ...(preferences?.keyboardShortcuts ?? {}) }
      delete currentShortcuts[actionId]
      await save({ keyboardShortcuts: currentShortcuts })
    },
    [save, preferences?.keyboardShortcuts]
  )

  const resetAllKeyboardShortcuts = useCallback(async () => {
    await save({ keyboardShortcuts: {} })
  }, [save])

  const value = useMemo<PreferencesContextValue>(
    () => ({
      preferences,
      resolvedTheme,
      isLoading: mutation.isPending,
      updatePreference,
      updatePreferences,
      updateAccessibility,
      updateKeyboardShortcut,
      resetKeyboardShortcut,
      resetAllKeyboardShortcuts,
    }),
    [
      preferences,
      resolvedTheme,
      mutation.isPending,
      updatePreference,
      updatePreferences,
      updateAccessibility,
      updateKeyboardShortcut,
      resetKeyboardShortcut,
      resetAllKeyboardShortcuts,
    ]
  )

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>
}

export function usePreferences(): PreferencesContextValue {
  const context = useContext(PreferencesContext)
  if (!context) {
    throw new Error("usePreferences must be used within a PreferencesProvider")
  }
  return context
}

export function usePreferencesOptional(): PreferencesContextValue | null {
  return useContext(PreferencesContext)
}

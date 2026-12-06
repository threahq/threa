import { useFeatureFlag } from "./use-feature-flags"

/**
 * Whether `openFilesFor` should keep to the plain file input: the handle-keeping picker only serves
 * large uploads, and touch devices keep the input for its camera and gallery choices.
 */
export function usePrefersFileInput(workspaceId: string | undefined, touch: boolean): boolean {
  const largeUploads = useFeatureFlag(workspaceId ?? "", "largeUploads") === "on"
  return touch || !largeUploads
}

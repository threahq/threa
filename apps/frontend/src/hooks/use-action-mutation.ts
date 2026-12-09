import { useMutation, type DefaultError, type UseMutationOptions, type UseMutationResult } from "@tanstack/react-query"

type OnSuccess<TData, TError, TVariables, TOnMutateResult> = NonNullable<
  UseMutationOptions<TData, TError, TVariables, TOnMutateResult>["onSuccess"]
>

type ResultPath<TData, TError, TVariables, TOnMutateResult> =
  | {
      showResult: OnSuccess<TData, TError, TVariables, TOnMutateResult>
      resultShownBy?: never
      onSuccess?: never
    }
  | {
      onMutate: NonNullable<UseMutationOptions<TData, TError, TVariables, TOnMutateResult>["onMutate"]>
      onSuccess?: OnSuccess<TData, TError, TVariables, TOnMutateResult>
      showResult?: never
      resultShownBy?: never
    }
  | {
      resultShownBy: string
      onSuccess?: OnSuccess<TData, TError, TVariables, TOnMutateResult>
      showResult?: never
    }

export type ActionMutationOptions<TData, TError, TVariables, TOnMutateResult> = Omit<
  UseMutationOptions<TData, TError, TVariables, TOnMutateResult>,
  "onSuccess"
> &
  ResultPath<TData, TError, TVariables, TOnMutateResult>

export function useActionMutation<TData = unknown, TError = DefaultError, TVariables = void, TOnMutateResult = unknown>(
  options: ActionMutationOptions<TData, TError, TVariables, TOnMutateResult>
): UseMutationResult<TData, TError, TVariables, TOnMutateResult> {
  const { showResult, resultShownBy: _resultShownBy, onSuccess, ...rest } = options
  return useMutation({ ...rest, onSuccess: showResult ?? onSuccess })
}

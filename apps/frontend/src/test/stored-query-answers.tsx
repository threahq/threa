import { QueryClient, QueryClientProvider, type QueryKey } from "@tanstack/react-query"
import { render, waitFor } from "@testing-library/react"
import { expect } from "vitest"
import { db } from "@/db"
import { usePersistStoredQueryAnswers } from "@/hooks/use-stored-query-answer"

export function QueryAnswerPersister() {
  usePersistStoredQueryAnswers()
  return null
}

export async function storedQueryAnswers(): Promise<unknown[]> {
  return (await db.queryAnswers.toArray()).map((row) => row.data)
}

export async function forgetStoredQueryAnswers(): Promise<void> {
  await db.queryAnswers.clear()
}

export async function answeredInAnEarlierSession(answers: Array<[QueryKey, unknown]>): Promise<void> {
  const earlier = new QueryClient()
  const { unmount } = render(
    <QueryClientProvider client={earlier}>
      <QueryAnswerPersister />
    </QueryClientProvider>
  )
  for (const [queryKey, data] of answers) {
    await earlier.prefetchQuery({ queryKey, queryFn: () => data, meta: { storeAnswer: true } })
  }
  await waitFor(async () => expect(await db.queryAnswers.count()).toBe(answers.length))
  unmount()
}

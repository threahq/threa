import { act, renderHook } from "@testing-library/react"
import { expect, it, vi } from "vitest"
import { useBoardPaging } from "./use-board-paging"

const HOUR = 3_600_000
const NEWEST = Date.parse("2026-06-22T12:00:00.000Z")

type Pages = Parameters<typeof useBoardPaging>[0]["pages"]

function setup({ placeHours = -Infinity, aheadHours = 0 } = {}) {
  const scroller = document.createElement("div")
  const scrollerRef = { current: scroller }
  const ahead = { hours: aheadHours }
  const readAheadMs = () => NEWEST - ahead.hours * HOUR
  const fetchNextPage = vi.fn()
  const pagesOf = (count: number, state: Partial<Pages> = {}) =>
    ({
      data: {
        pageParams: [],
        pages: Array.from({ length: count }, (_, page) => ({
          posts: [
            {
              conversation: {
                id: `page-${page + 1}`,
                lastActivityAt: new Date(NEWEST - (page + 1) * HOUR).toISOString(),
              },
            },
          ],
        })),
      },
      hasNextPage: true,
      isFetching: false,
      isFetchNextPageError: false,
      fetchNextPage,
      ...state,
    }) as unknown as Pages
  const placeMs = NEWEST - placeHours * HOUR
  const { rerender } = renderHook(
    ({ pages, cached }) =>
      useBoardPaging({
        pages,
        cachedIds: new Set(Array.from({ length: cached }, (_, page) => `page-${page + 1}`)),
        view: "all",
        placeMs,
        scrollerRef,
        readAheadMs,
      }),
    { initialProps: { pages: pagesOf(1), cached: 1 } }
  )
  return {
    fetchNextPage,
    load: (count: number, state?: Partial<Pages>, cached = count) => rerender({ pages: pagesOf(count, state), cached }),
    scrollTo: (hours: number) => {
      ahead.hours = hours
      act(() => void scroller.dispatchEvent(new Event("scroll")))
    },
  }
}

it("should fetch page after page until the remembered place is reached, then stop", () => {
  const { fetchNextPage, load } = setup({ placeHours: 3 })
  expect(fetchNextPage).toHaveBeenCalledTimes(1)
  load(2)
  expect(fetchNextPage).toHaveBeenCalledTimes(2)
  load(3)
  expect(fetchNextPage).toHaveBeenCalledTimes(2)
})

it("should fetch the next page once the card two screens down is older than what is loaded", () => {
  const { fetchNextPage, scrollTo, load } = setup()
  expect(fetchNextPage).not.toHaveBeenCalled()
  scrollTo(0.5)
  expect(fetchNextPage).not.toHaveBeenCalled()
  scrollTo(1.5)
  expect(fetchNextPage).toHaveBeenCalledTimes(1)
  load(1, { isFetching: true })
  scrollTo(1.6)
  expect(fetchNextPage).toHaveBeenCalledTimes(1)
})

it("should wait for a fetched page to be on this device before asking for another", () => {
  const { fetchNextPage, scrollTo, load } = setup()
  scrollTo(9)
  load(2, {}, 1)
  scrollTo(9.1)
  expect(fetchNextPage).toHaveBeenCalledTimes(1)
  load(2)
  expect(fetchNextPage).toHaveBeenCalledTimes(2)
})

it("should not try again by itself after a failure", () => {
  const { fetchNextPage, scrollTo, load } = setup({ placeHours: 5 })
  load(1, { isFetchNextPageError: true })
  scrollTo(5)
  expect(fetchNextPage).toHaveBeenCalledTimes(1)
  load(2)
  expect(fetchNextPage).toHaveBeenCalledTimes(2)
})

it("should stop after 20 pages until the feed is used", () => {
  const { fetchNextPage, scrollTo, load } = setup({ placeHours: 100 })
  for (let count = 2; count <= 30; count++) load(count)
  expect(fetchNextPage).toHaveBeenCalledTimes(20)
  scrollTo(1)
  expect(fetchNextPage).toHaveBeenCalledTimes(21)
})

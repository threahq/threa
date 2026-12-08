import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "function View() { useLayoutEffect(() => { handle.current?.scrollToIndex(5, { align: 'start' }) }, []) }",
    flagged: true,
    why: "an on-open scrollToIndex layout effect",
  },
  {
    code: "function View() { useEffect(() => { el.scrollTop = el.scrollHeight }, [count]) }",
    flagged: true,
    why: "a scrollTop assignment",
  },
  {
    code: "function View() { React.useEffect(() => { requestAnimationFrame(() => row?.scrollIntoView()) }) }",
    flagged: true,
    why: "scrollIntoView inside a frame callback, through React.useEffect",
  },
  {
    code: "function View() { useEffect(() => { scrollToMessage(id) }, [id]) }",
    flagged: true,
    why: "a destructured scrollToMessage",
  },
  {
    code: "function useScroll() { const pinToBottom = useCallback(() => { el.scrollTop += 10 }, []); useEffect(() => { pinToBottom() }, [pinToBottom]) }",
    flagged: true,
    why: "an effect calling a same-file useCallback helper that positions",
  },
  {
    code: "function settle(el) { el.scrollTo({ top: 0 }) }\nfunction View() { useEffect(() => { const id = requestAnimationFrame(() => settle(el)); return () => cancelAnimationFrame(id) }) }",
    flagged: true,
    why: "an effect calling a same-file function declaration that positions",
  },
  {
    code: "function useScroll() { const pinToBottom = () => { el.scrollTop = 0 }; useEffect(() => { observer.observe(el, pinToBottom) }, []) }",
    flagged: true,
    why: "a helper passed as a callback from the effect",
  },
  {
    code: "function View() { useEffect(() => { setOpen(true) }, []); return <button onClick={() => el.scrollIntoView()}>go</button> }",
    flagged: false,
    why: "a scroll in an event handler, not an effect",
  },
  {
    code: "function View() { useEffect(() => { const top = el.scrollTop; record(top) }, []) }",
    flagged: false,
    why: "reading scrollTop without positioning",
  },
  {
    code: "function View() { const pinToBottom = () => { el.scrollTop = 0 }; useEffect(() => { const handlers = { pinToBottom: 1 }; log(handlers, other.pinToBottom) }, []) }",
    flagged: false,
    why: "a helper's name as an object key or member property is not a call",
  },
  {
    code: "function View() { useEffect(() => { carousel.scrollNext() }, [tick]) }",
    flagged: false,
    why: "a carousel step is not a scroll-container position",
  },
]

test("flags effects that position a scroll container", () => {
  const { actual, expected } = lintCases("no-scroll-positioning-effect", CASES, { filename: "case.tsx" })

  expect(actual).toEqual(expected)
})

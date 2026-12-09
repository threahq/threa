import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "function Outer() { function Inner() { return <span /> }; return <Inner /> }",
    flagged: true,
    why: "a function declaration inside a component",
  },
  {
    code: "function Outer() { const Inner = () => <span />; return <Inner /> }",
    flagged: true,
    why: "an arrow component inside a component",
  },
  {
    code: "const Outer = memo(function Outer() { const Inner = () => <span />; return <Inner /> })",
    flagged: true,
    why: "a component inside a memo-wrapped named function expression",
  },
  {
    code: "const Outer = forwardRef((props, ref) => { const Inner = () => <span />; return <Inner ref={ref} /> })",
    flagged: true,
    why: "a component inside a forwardRef-wrapped arrow",
  },
  {
    code: "const Outer = React.memo(React.forwardRef(function Outer() { function Inner() { return <i /> }; return <Inner /> }))",
    flagged: true,
    why: "a component inside React.memo(React.forwardRef(...))",
  },
  {
    code: "function Outer() { const Inner = memo(() => <span />); return <Inner /> }",
    flagged: true,
    why: "a memo-wrapped child inside a component",
  },
  {
    code: "function Outer() { const Inner = useCallback(() => <span />, []); return <Inner /> }",
    flagged: true,
    why: "a useCallback-wrapped child inside a component",
  },
  {
    code: "function Outer() { const Inner = useMemo(() => () => <span />, []); return <Inner /> }",
    flagged: true,
    why: "a component returned from useMemo inside a component",
  },
  {
    code: "function Outer({ on }) { const Inner = () => (on ? <b /> : null); return <Inner /> }",
    flagged: true,
    why: "a child that returns JSX from a conditional",
  },
  {
    code: "function Outer({ on }) { function Inner() { return on && <b /> }; return <Inner /> }",
    flagged: true,
    why: "a child that returns JSX from a logical expression",
  },
  {
    code: "function Outer({ on }) { const Inner = () => <b />; return on ? <Inner /> : null }",
    flagged: true,
    why: "a parent that returns JSX only from a conditional",
  },
  {
    code: "function useRow() { const Row = () => <div />; return Row }",
    flagged: true,
    why: "a component defined inside a hook",
  },
  {
    code: "const useRow = () => { function Row() { return <div /> }; return Row }",
    flagged: true,
    why: "a component defined inside an arrow hook",
  },
  {
    code: "function Inner() { return <span /> }\nfunction Outer() { return <Inner /> }",
    flagged: false,
    why: "both components at module scope",
  },
  {
    code: "const Inner = memo(function Inner() { return <span /> })\nconst Outer = memo(() => <Inner />)",
    flagged: false,
    why: "memo-wrapped components at module scope",
  },
  {
    code: "function Outer() { const renderRow = () => <span />; return <div>{renderRow()}</div> }",
    flagged: false,
    why: "a lowercase render helper is not a component",
  },
  {
    code: "function Outer() { const Content = useMemo(() => <span />, []); return <div>{Content}</div> }",
    flagged: false,
    why: "a memoized element is a value, not a component",
  },
  {
    code: "function useRows() { const renderRow = useCallback(() => <div />, []); return renderRow }",
    flagged: false,
    why: "a hook returning a lowercase render callback",
  },
  {
    code: "function createSelectorContext() { function Provider({ children }) { return <>{children}</> }; return { Provider } }",
    flagged: false,
    why: "a factory building a component is legal",
  },
  {
    code: "test('renders', () => { function Harness() { return <div /> }; render(<Harness />) })",
    flagged: false,
    why: "a test harness inside an anonymous test callback",
  },
]

test("flags components defined inside components or hooks", () => {
  const { actual, expected } = lintCases("no-nested-component-definitions", CASES, { filename: "case.tsx" })

  expect(actual).toEqual(expected)
})

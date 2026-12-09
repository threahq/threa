import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "function View() { return <button onClick={() => navigate('/x')}>go</button> }",
    flagged: true,
    why: "navigate() in a button onClick",
  },
  {
    code: "function View() { return <Button onClick={() => { router.push('/x') }}>go</Button> }",
    flagged: true,
    why: "router.push in a Button onClick",
  },
  {
    code: "function View({ id }) { const { openPanel } = usePanel(); return <Button onClick={() => openPanel(id)}>open</Button> }",
    flagged: true,
    why: "a panel navigator in a Button onClick",
  },
  {
    code: "function View({ s, m }) { const panel = usePanel(); return <button onClick={() => panel.openAtMessage(s, m)}>open</button> }",
    flagged: true,
    why: "a member panel navigator in a button onClick",
  },
  {
    code: "function View() { function handleClick() { navigate('/x') }; return <button onClick={handleClick}>go</button> }",
    flagged: true,
    why: "a named function declaration handler that navigates",
  },
  {
    code: "function View() { const handleClick = useCallback(() => navigate('/x'), []); return <Button onClick={handleClick}>go</Button> }",
    flagged: true,
    why: "a useCallback handler that navigates",
  },
  {
    code: "function View() { const goHome = () => navigate('/'); return <Button onClick={() => { track(); goHome() }}>go</Button> }",
    flagged: true,
    why: "an inline handler calling a local navigator",
  },
  {
    code: "function View() { return <DropdownMenuItem onClick={() => navigate('/x')}>go</DropdownMenuItem> }",
    flagged: true,
    why: "navigate() in a menu item onClick",
  },
  {
    code: "function View() { return <button onClick={() => setOpen(true)}>open</button> }",
    flagged: false,
    why: "an action",
  },
  {
    code: "function View() { const handleClick = () => setOpen(true); return <button onClick={handleClick}>open</button> }",
    flagged: false,
    why: "a named handler that only acts",
  },
  {
    code: "function View({ onOpen }) { return <button onClick={onOpen}>open</button> }",
    flagged: false,
    why: "a handler prop cannot be resolved in this file",
  },
  {
    code: "function View() { return <button onClick={() => { const later = () => navigate('/x'); schedule(later) }}>go</button> }",
    flagged: false,
    why: "navigation inside a nested function belongs to its own event",
  },
  {
    code: "function View() { return <Link to='/x' onClick={() => navigate('/x')}>go</Link> }",
    flagged: false,
    why: "a link intercepting its own click is left alone",
  },
  {
    code: "function View() { return <AlertDialogAction onClick={() => navigate('/x')}>go</AlertDialogAction> }",
    flagged: false,
    why: "a dialog action redirect is left alone",
  },
]

test("flags navigation in a button's onClick", () => {
  const { actual, expected } = lintCases("no-button-navigation", CASES, { filename: "case.tsx" })

  expect(actual).toEqual(expected)
})

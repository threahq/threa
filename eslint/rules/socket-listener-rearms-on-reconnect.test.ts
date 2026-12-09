import { expect, test } from "bun:test"
import { lintCases, type LintCase } from "../lib/lint-cases"

const CASES: LintCase[] = [
  {
    code: "let active = null\nfunction ensureListener(socket) { if (active === socket) return; active = socket; socket.on('link_preview:dismissed', fanOut) }",
    flagged: true,
    why: "a module-level listener with no enclosing hook",
  },
  {
    code: "function useThing() { const socket = useSocket(); useEffect(() => { socket.on('thing:updated', apply); return () => socket.off('thing:updated', apply) }, [socket]) }",
    flagged: true,
    why: "a raw socket listener in a hook that never re-reads on reconnect",
  },
  {
    code: "function useThing() { const s = useSocket(); useSocketReconnectCount(); useEffect(() => { s?.on(`thing:updated`, apply) }, [s]) }",
    flagged: true,
    why: "calling useSocketReconnectCount without keying an effect on it",
  },
  {
    code: "function useThing() { const reconnectCount = useSocketReconnectCount(); const socket = useSocket(); useEffect(() => { socket.on('thing:updated', apply) }, [socket]) }",
    flagged: true,
    why: "the reconnect count bound but listed in no effect's deps",
  },
  {
    code: "function useThing() { const { socket } = useCtx(); useEffect(() => { socket.on('thing:updated', apply) }, [socket]) }\n// INV-53-allow: a marker on an unrelated line does not count\nexport const later = 1",
    flagged: true,
    why: "an allow marker that is not on the listener's line or the line above",
  },
  {
    code: "function useThing() { const socket = useSocket(); const syncEngine = useOptionalSyncEngine(); useEffect(() => { const eventSource = syncEngine?.getLiveEventSource() ?? socket; eventSource?.on('thing:updated', apply) }, [socket, syncEngine]) }",
    flagged: false,
    why: "the gated live source, with the accepted `?? socket` fallback for a missing sync engine",
  },
  {
    code: "function useThing() { const engine = useSyncEngine(); useEffect(() => { engine.getLiveEventSource()?.on('thing:updated', apply) }, [engine]) }",
    flagged: false,
    why: "a listener bound on getLiveEventSource() directly",
  },
  {
    code: "function useThing() { const socket = useSocket(); const reconnectCount = useSocketReconnectCount(); useEffect(() => { socket.on('thing:updated', apply) }, [socket]); useEffect(() => { readAgain() }, [reconnectCount]) }",
    flagged: false,
    why: "a hook that re-reads in an effect keyed on the reconnect count",
  },
  {
    code: "function Listener() { const socket = useSocket(); const reconnectCount = useSocketReconnectCount(); React.useLayoutEffect(() => { socket.on('thing:updated', apply) }, [socket, reconnectCount]); return null }",
    flagged: false,
    why: "a component whose subscribing effect is keyed on the reconnect count",
  },
  {
    code: "function Listener() { const socket = useSocket(); useEffect(() => {\n    // INV-53-allow: the backend re-emits this nudge until it is handled\n    socket.on('e2e:rewrap_needed', handle)\n  }, [socket]); return null }",
    flagged: false,
    why: "an INV-53-allow marker on the line above",
  },
  {
    code: "function useDictation() { const socket = useSocket(); useEffect(() => { socket.on('voice:transcript:delta', apply) }, [socket]) }",
    flagged: false,
    why: "voice sessions are bound to their own start ack",
  },
  {
    code: "function useThing() { const socket = useSocket(); useEffect(() => { socket.io.on('reconnect:attempt', note); socket.on('connect', note); emitter.on(name, note) }, [socket]) }",
    flagged: false,
    why: "manager events, unnamespaced events and dynamic event names are not domain events",
  },
]

test("flags domain socket listeners that miss what happened during a disconnect", () => {
  const { actual, expected } = lintCases("socket-listener-rearms-on-reconnect", CASES, { filename: "case.tsx" })

  expect(actual).toEqual(expected)
})

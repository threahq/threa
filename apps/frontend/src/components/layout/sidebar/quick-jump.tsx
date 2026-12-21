import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react"
import { useNavigate } from "react-router-dom"
import { useStreamPick } from "./stream-pick"
import { usePreferences } from "@/contexts"
import {
  QUICK_JUMP_ACTION_ID,
  QUICK_JUMP_SLOT_COUNT,
  getEffectiveKeyBinding,
  isMac,
  isModifierKey,
  matchesBindingModifiers,
  parseKeyBinding,
  quickJumpSlotFromEvent,
} from "@/lib/keyboard-shortcuts"

interface QuickJumpRowSlot {
  slot: number
  keyshortcut: string
}

const QuickJumpContext = createContext<Map<string, QuickJumpRowSlot> | null>(null)

export function useQuickJumpSlot(streamId: string): QuickJumpRowSlot | null {
  return useContext(QuickJumpContext)?.get(streamId) ?? null
}

const REVEAL_DELAY_MS = 180

function buildSlots(ids: string[], binding: string): Map<string, QuickJumpRowSlot> {
  const parsed = parseKeyBinding(binding)
  const modifiers: string[] = []
  if (parsed.mod) modifiers.push(isMac() ? "Meta" : "Control")
  if (parsed.ctrl) modifiers.push("Control")
  if (parsed.shift) modifiers.push("Shift")
  if (parsed.alt) modifiers.push("Alt")

  const slots = new Map<string, QuickJumpRowSlot>()
  ids.forEach((id, index) => {
    const slot = index + 1
    slots.set(id, { slot, keyshortcut: [...modifiers, String(slot)].join("+") })
  })
  return slots
}

interface SidebarQuickJumpProviderProps {
  workspaceId: string
  order: string[]
  children: ReactNode
}

export function SidebarQuickJumpProvider({ workspaceId, order, children }: SidebarQuickJumpProviderProps) {
  const navigate = useNavigate()
  const pick = useStreamPick()
  const { preferences } = usePreferences()
  const binding = getEffectiveKeyBinding(QUICK_JUMP_ACTION_ID, preferences?.keyboardShortcuts ?? {})

  const orderRef = useRef(order)
  orderRef.current = order
  const heldOrderRef = useRef<string[] | null>(null)
  const [slots, setSlots] = useState<Map<string, QuickJumpRowSlot> | null>(null)

  useEffect(() => {
    if (!binding) return

    let revealTimer: ReturnType<typeof setTimeout> | undefined
    const disarm = () => {
      clearTimeout(revealTimer)
      heldOrderRef.current = null
      setSlots((current) => (current === null ? current : null))
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (!matchesBindingModifiers(event, binding)) {
        disarm()
        return
      }

      const slot = quickJumpSlotFromEvent(event, binding)
      if (slot !== null) {
        const streamId = (heldOrderRef.current ?? orderRef.current)[slot - 1]
        if (!streamId || event.defaultPrevented) return
        event.preventDefault()
        disarm()
        if (!pick(streamId)) navigate(`/w/${workspaceId}/s/${streamId}`)
        return
      }

      if (!isModifierKey(event.key)) {
        disarm()
        return
      }
      if (heldOrderRef.current) return

      const held = orderRef.current.slice(0, QUICK_JUMP_SLOT_COUNT)
      heldOrderRef.current = held
      revealTimer = setTimeout(() => setSlots(buildSlots(held, binding)), REVEAL_DELAY_MS)
    }

    const handleKeyUp = (event: KeyboardEvent) => {
      if (!matchesBindingModifiers(event, binding)) disarm()
    }

    window.addEventListener("keydown", handleKeyDown)
    window.addEventListener("keyup", handleKeyUp)
    window.addEventListener("blur", disarm)
    document.addEventListener("visibilitychange", disarm)
    return () => {
      disarm()
      window.removeEventListener("keydown", handleKeyDown)
      window.removeEventListener("keyup", handleKeyUp)
      window.removeEventListener("blur", disarm)
      document.removeEventListener("visibilitychange", disarm)
    }
  }, [binding, navigate, pick, workspaceId])

  return <QuickJumpContext.Provider value={slots}>{children}</QuickJumpContext.Provider>
}

export function QuickJumpCap({ slot }: { slot: number }) {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-control bg-muted-foreground/15 font-mono text-[11px] font-semibold leading-none text-muted-foreground"
    >
      {slot}
    </span>
  )
}

export function createQuickJumpCollector() {
  const order: string[] = []
  const seen = new Set<string>()
  return {
    get ids() {
      return order.slice(0, QUICK_JUMP_SLOT_COUNT)
    },
    order,
    add(streamId: string) {
      if (seen.has(streamId)) return
      seen.add(streamId)
      order.push(streamId)
    },
  }
}

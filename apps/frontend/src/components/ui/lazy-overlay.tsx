import * as React from "react"
import { flushSync } from "react-dom"
import { DropdownMenu, DropdownMenuTrigger } from "./dropdown-menu"
import { HoverCard, HoverCardTrigger } from "./hover-card"
import { Popover, PopoverTrigger } from "./popover"
import { Tooltip, TooltipTrigger } from "./tooltip"

type TriggerElement = React.ReactElement<React.HTMLAttributes<HTMLElement>>
type Replay = (trigger: HTMLElement) => void | (() => void)

function chain<E extends React.SyntheticEvent>(own: ((event: E) => void) | undefined, lazy: (event: E) => void) {
  return (event: E) => {
    own?.(event)
    if (!event.defaultPrevented) lazy(event)
  }
}

function useArmedTrigger(open = false) {
  const [armed, setArmed] = React.useState(open)
  if (open && !armed) setArmed(true)
  const triggerNode = React.useRef<HTMLElement | null>(null)
  const triggerRef = React.useCallback((node: HTMLElement | null) => {
    triggerNode.current = node
  }, [])
  const pendingReplay = React.useRef<Replay | null>(null)

  React.useLayoutEffect(() => {
    const replay = pendingReplay.current
    pendingReplay.current = null
    if (!armed || !replay) return
    if (!triggerNode.current) {
      console.error("Lazy overlay trigger does not forward its ref to a DOM node; the arming interaction is lost")
      return
    }
    return replay(triggerNode.current)
  }, [armed])

  const arm = (replay: Replay) => {
    pendingReplay.current = replay
    flushSync(() => setArmed(true))
  }
  return { armed, triggerRef, arm }
}

const HOVER_POLL_FRAMES = 30

const refocus: Replay = (trigger) => {
  trigger.focus()
}

function useHoverArmedTrigger(trigger: TriggerElement) {
  const { armed, triggerRef, arm } = useArmedTrigger()
  const entered = React.useRef(false)
  const markEntered = () => {
    entered.current = true
  }
  if (armed) return { triggerRef, markEntered, bareProps: null }

  const bareProps = {
    onPointerEnter: chain(trigger.props.onPointerEnter, (event: React.PointerEvent<HTMLElement>) => {
      if (event.pointerType === "touch") return
      const init: PointerEventInit = {
        bubbles: true,
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        clientX: event.clientX,
        clientY: event.clientY,
      }
      arm((node) => {
        let frames = 0
        const tick = () => {
          if (!node.matches(":hover")) {
            if (++frames < HOVER_POLL_FRAMES) frame = requestAnimationFrame(tick)
            return
          }
          if (!entered.current) {
            node.parentElement?.dispatchEvent(new PointerEvent("pointerout", { ...init, relatedTarget: node }))
          }
          node.dispatchEvent(new PointerEvent("pointermove", init))
        }
        let frame = requestAnimationFrame(tick)
        return () => cancelAnimationFrame(frame)
      })
    }),
    onFocus: chain(trigger.props.onFocus, (event: React.FocusEvent<HTMLElement>) => {
      if (event.currentTarget.matches(":focus-visible")) arm(refocus)
    }),
  }
  return { triggerRef, markEntered, bareProps }
}

interface LazyTooltipProps {
  trigger: TriggerElement
  delayDuration?: number
  children: React.ReactNode
}

export function LazyTooltip({ trigger, delayDuration, children }: LazyTooltipProps) {
  const { triggerRef, markEntered, bareProps } = useHoverArmedTrigger(trigger)
  if (bareProps) return React.cloneElement(trigger, bareProps)
  return (
    <Tooltip delayDuration={delayDuration}>
      <TooltipTrigger asChild ref={triggerRef} onPointerEnter={markEntered}>
        {trigger}
      </TooltipTrigger>
      {children}
    </Tooltip>
  )
}

interface LazyHoverCardProps {
  trigger: TriggerElement
  openDelay?: number
  closeDelay?: number
  children: React.ReactNode
}

export function LazyHoverCard({ trigger, openDelay, closeDelay, children }: LazyHoverCardProps) {
  const { triggerRef, markEntered, bareProps } = useHoverArmedTrigger(trigger)
  if (bareProps) return React.cloneElement(trigger, bareProps)
  return (
    <HoverCard openDelay={openDelay} closeDelay={closeDelay}>
      <HoverCardTrigger asChild ref={triggerRef} onPointerEnter={markEntered}>
        {trigger}
      </HoverCardTrigger>
      {children}
    </HoverCard>
  )
}

interface LazyOpenableProps {
  trigger: TriggerElement
  open: boolean
  onOpenChange: (open: boolean) => void
  children: React.ReactNode
}

export function LazyDropdownMenu({ trigger, open, onOpenChange, children }: LazyOpenableProps) {
  const { armed, triggerRef, arm } = useArmedTrigger(open)
  if (!armed) {
    return React.cloneElement(trigger, {
      "aria-haspopup": "menu",
      "aria-expanded": false,
      onPointerDown: chain(trigger.props.onPointerDown, (event: React.PointerEvent<HTMLElement>) => {
        if (event.button !== 0 || event.ctrlKey) return
        event.preventDefault()
        onOpenChange(true)
      }),
      onFocus: chain(trigger.props.onFocus, () => arm(refocus)),
    })
  }
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild ref={triggerRef}>
        {trigger}
      </DropdownMenuTrigger>
      {children}
    </DropdownMenu>
  )
}

export function LazyPopover({ trigger, open, onOpenChange, children }: LazyOpenableProps) {
  const { armed, triggerRef } = useArmedTrigger(open)
  if (!armed) {
    return React.cloneElement(trigger, {
      "aria-haspopup": "dialog",
      "aria-expanded": false,
      onClick: chain(trigger.props.onClick, () => onOpenChange(true)),
    })
  }
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild ref={triggerRef}>
        {trigger}
      </PopoverTrigger>
      {children}
    </Popover>
  )
}

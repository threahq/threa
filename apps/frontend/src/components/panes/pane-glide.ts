import { useLayoutEffect, useRef, type RefObject } from "react"

export const PANE_TRANSITION_MS = 240
export const PANE_EASING = "cubic-bezier(0.2, 0.7, 0.2, 1)"

const GLIDE = "pane-glide"
const PROGRESS = "--pane-glide"
const GLIDING = "data-pane-gliding"
const FOLD = "data-pane-fold"
const TOUCH = 2

interface Box {
  left: number
  top: number
  width: number
  height: number
}

const px = (value: number) => `${value}px`
const togo = (at: number) => `calc(${px(at)} * (1 - var(${PROGRESS})))`
const touches = (a: number, b: number) => Math.abs(a - b) <= TOUCH
const sameBox = (a: Box, b: Box) =>
  touches(a.left, b.left) && touches(a.top, b.top) && touches(a.width, b.width) && touches(a.height, b.height)
const overlap = (a: Box, b: Box) =>
  Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left)) *
  Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top))
const isPane = (element: Element) => element.hasAttribute("data-panel-tab")
const isDivider = (element: Element) => element.getAttribute("role") === "separator"
const inGlide = (element: Element) => element.hasAttribute(GLIDING) || element.hasAttribute(FOLD)

function boxOf(element: Element, origin: DOMRect): Box {
  const rect = element.getBoundingClientRect()
  return { left: rect.left - origin.left, top: rect.top - origin.top, width: rect.width, height: rect.height }
}

const driver = (host: Element) => host.getAnimations().find((animation) => animation.id === GLIDE)

function release(child: Element) {
  if (!(child instanceof HTMLElement) || !child.hasAttribute(GLIDING)) return
  child.removeAttribute(GLIDING)
  child.style.removeProperty(PROGRESS)
  child.style.zIndex = ""
  for (const property of ["transform", "width", "height", "boxShadow"] as const) {
    if (child.style[property].includes(PROGRESS)) child.style[property] = ""
  }
}

function settle(host: HTMLElement) {
  for (const child of [...host.children]) {
    if (child.hasAttribute(FOLD)) child.remove()
    else release(child)
  }
}

function measure(host: HTMLElement): Map<Element, Box> {
  driver(host)?.cancel()
  settle(host)
  const origin = host.getBoundingClientRect()
  const boxes = new Map<Element, Box>()
  for (const child of host.children) {
    if (child.hasAttribute("data-focused-pane")) continue
    if (getComputedStyle(child).visibility === "hidden") continue
    boxes.set(child, boxOf(child, origin))
  }
  return boxes
}

const CLOSED = 0
const ADDED = 1
const MOVING = 2
const LIFTED = 3

const RISE = `calc(2 * min(var(${PROGRESS}), 1 - var(${PROGRESS})))`
const LIFT = `0 calc(12px * ${RISE}) calc(32px * ${RISE}) rgba(0, 0, 0, calc(0.24 * ${RISE}))`

function across(divider: Box, panes: readonly (readonly [Box, Box])[]): Box | null {
  const upright = divider.height > divider.width
  const [place, size, start, length] = upright
    ? (["left", "width", "top", "height"] as const)
    : (["top", "height", "left", "width"] as const)
  for (const trailing of [true, false]) {
    for (const [here, there] of panes) {
      if (divider[start] + divider[length] <= here[start] || here[start] + here[length] <= divider[start]) continue
      if (!touches(divider[place], here[place] + (trailing ? 0 : here[size]))) continue
      const moved = { ...divider, [place]: there[place] + (trailing ? 0 : there[size]) }
      const alongside = touches(divider[start], here[start]) && touches(divider[length], here[length])
      return alongside ? { ...moved, [start]: there[start], [length]: there[length] } : moved
    }
  }
  return null
}

function opening(pane: Box, dividers: readonly (readonly [Box, Box])[]): Box {
  const sides = { left: pane.left, top: pane.top, right: pane.left + pane.width, bottom: pane.top + pane.height }
  const from = { ...sides }
  for (const [here, there] of dividers) {
    const upright = here.height > here.width
    const [start, length, place, size] = upright
      ? (["top", "height", "left", "width"] as const)
      : (["left", "width", "top", "height"] as const)
    const [before, after] = upright ? (["left", "right"] as const) : (["top", "bottom"] as const)
    if (here[start] + here[length] <= pane[start] || pane[start] + pane[length] <= here[start]) continue
    if (touches(here[place] + here[size], sides[before])) from[before] = there[place] + there[size]
    else if (touches(here[place], sides[after])) from[after] = there[place]
  }
  return {
    left: Math.min(from.left, from.right),
    top: Math.min(from.top, from.bottom),
    width: Math.max(0, from.right - from.left),
    height: Math.max(0, from.bottom - from.top),
  }
}

function travel(element: Element, from: Box, to: Box, layer?: number) {
  if (!(element instanceof HTMLElement)) return
  element.style.setProperty(PROGRESS, "inherit")
  element.style.transform = `translate(${togo(from.left - to.left)}, ${togo(from.top - to.top)})`
  element.style.width = `calc(${px(to.width)} + ${togo(from.width - to.width)})`
  element.style.height = `calc(${px(to.height)} + ${togo(from.height - to.height)})`
  if (isPane(element)) {
    const lifted = layer === undefined && overlap(from, to) === 0
    element.style.zIndex = String(layer ?? (lifted ? LIFTED : MOVING))
    if (lifted) element.style.boxShadow = LIFT
  }
  element.setAttribute(GLIDING, "")
}

function keep(host: HTMLElement, node: HTMLElement, at: Box) {
  node.setAttribute(FOLD, "")
  node.setAttribute("aria-hidden", "true")
  node.setAttribute("inert", "")
  Object.assign(node.style, {
    position: "absolute",
    gridArea: "auto",
    left: px(at.left),
    top: px(at.top),
    width: px(at.width),
    height: px(at.height),
    pointerEvents: "none",
  })
  host.appendChild(node)
}

function fold(
  host: HTMLElement,
  pane: HTMLElement,
  from: Box,
  scrolls: WeakMap<Element, { top: number; left: number }>
) {
  const marks = ["data-testid", "id", "data-stream-scroller", "data-message-id"]
  for (const marked of [pane, ...pane.querySelectorAll(marks.map((mark) => `[${mark}]`).join(","))]) {
    for (const mark of marks) marked.removeAttribute(mark)
  }
  for (const attribute of ["data-panel-tab", "data-front-panel"]) pane.removeAttribute(attribute)
  pane.style.zIndex = String(CLOSED)
  keep(host, pane, from)
  for (const scroller of pane.querySelectorAll("*")) {
    const offset = scrolls.get(scroller)
    if (offset) {
      scroller.scrollTop = offset.top
      scroller.scrollLeft = offset.left
    }
  }
}

export function paneLanding(element: Element): Promise<void> | null {
  const host = element.closest("[data-panel-tab]")?.parentElement
  if (!host || typeof host.getAnimations !== "function") return null
  const pane = element.closest("[data-panel-tab]")!
  const land = async (running: Animation): Promise<void> => {
    await running.finished.catch(() => undefined)
    const next = driver(host)
    if (next && pane.hasAttribute(GLIDING)) return land(next)
  }
  const running = driver(host)
  return running && pane.hasAttribute(GLIDING) ? land(running) : null
}

export const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches

export function usePaneGlide(host: RefObject<HTMLDivElement | null>, glide: boolean) {
  const boxes = useRef(new Map<Element, Box>())
  const scrolls = useRef(new WeakMap<Element, { top: number; left: number }>())

  useLayoutEffect(() => {
    const element = host.current
    if (!element) return
    const remember = (event: Event) => {
      const scroller = event.target
      if (scroller instanceof Element)
        scrolls.current.set(scroller, { top: scroller.scrollTop, left: scroller.scrollLeft })
    }
    element.addEventListener("scroll", remember, true)
    return () => element.removeEventListener("scroll", remember, true)
  }, [host])

  useLayoutEffect(() => {
    const element = host.current
    if (!element || typeof element.animate !== "function") return
    if (typeof CSS === "undefined" || typeof CSS.registerProperty !== "function") return
    for (const child of element.children) if (child.hasAttribute("data-focused-pane")) release(child)
    const running = driver(element)
    if (!glide && running) {
      void running.finished.then(
        () => {
          if (!driver(element)) boxes.current = measure(element)
        },
        () => undefined
      )
      return
    }
    const before = boxes.current
    const now = measure(element)
    boxes.current = now
    if (!glide || before.size === 0) return

    const staying = [...now].flatMap(([child, box]) => {
      const was = before.get(child)
      return was && isPane(child) ? [[was, box] as const] : []
    })
    const added: [Element, Box][] = []
    const dividers: (readonly [Box, Box])[] = []
    for (const [child, box] of now) {
      const was = before.get(child)
      if (was) {
        if (isDivider(child)) dividers.push([box, was])
        if (!sameBox(was, box)) travel(child, was, box)
        continue
      }
      if (isDivider(child)) {
        const replaces = [...before].some(([other, stood]) => !other.isConnected && sameBox(stood, box))
        const from = replaces
          ? null
          : across(
              box,
              staying.map(([stood, stands]) => [stands, stood] as const)
            )
        dividers.push([box, from ?? box])
        if (from && !sameBox(from, box)) travel(child, from, box)
        continue
      }
      if (isPane(child)) added.push([child, box])
    }
    for (const [child, was] of before) {
      if (now.has(child) || child.isConnected || !(child instanceof HTMLElement)) continue
      if ([...now.values()].some((box) => sameBox(was, box))) continue
      if (isPane(child)) fold(element, child, was, scrolls.current)
      const to = isDivider(child) ? across(was, staying) : null
      if (!to || sameBox(was, to)) continue
      keep(element, child, to)
      travel(child, was, to)
    }
    const moving = [...element.children].some(inGlide)
    for (const [child, box] of added) {
      const from = opening(box, dividers)
      if (!sameBox(from, box)) travel(child, from, box, ADDED)
      else if (moving && child instanceof HTMLElement) {
        child.style.zIndex = String(ADDED)
        child.setAttribute(GLIDING, "")
      }
    }
    if (![...element.children].some(inGlide)) return
    element
      .animate([{ [PROGRESS]: "0" }, { [PROGRESS]: "1" }], {
        duration: PANE_TRANSITION_MS,
        easing: PANE_EASING,
        id: GLIDE,
      })
      .finished.then(
        () => settle(element),
        () => undefined
      )
  })
}

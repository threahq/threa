import { execFileSync } from "child_process"
import { test, expect, type Browser, type Page, type Route } from "@playwright/test"
import { createChannelViaApi, devLogin, expectApiOk, loginAndCreateWorkspaceViaApi, waitForScrollIdle } from "./helpers"
import { testDatabaseUrl } from "./global-setup"

test.describe.configure({ timeout: 300_000 })

const PART_SIZES = [3, 3, 3, 16, 3, 1, 1]
const GAP_SIZES = [16, 16, 16, 16, 16, 1]
const PARTS = PART_SIZES.length
const LONG_PART = 4
const DAY_MS = 24 * 3600 * 1000
const FINGER_REST_MS = 100
const FILLER = "Synthetic filler so every message has some height in the timeline."
const AROUND = /\/streams\/[^/]+\/events\/around\?/
const HISTORY = /\/streams\/[^/]+\/events(\/around)?\?/

interface Seed {
  email: string
  name: string
  workspaceId: string
  streamId: string
  marker: string
}

function backdate(workspaceId: string, rows: Array<{ id: string; at: string }>, titles: Record<string, string>): void {
  const script = `
    import { SQL } from "bun"
    const db = new SQL(process.env.SEED_DATABASE_URL)
    const ws = process.env.SEED_WORKSPACE
    const rows = JSON.parse(process.env.SEED_ROWS)
    const titles = JSON.parse(process.env.SEED_TITLES)
    await db.begin(async (tx) => {
      await tx\`UPDATE messages m SET created_at = r.at FROM jsonb_to_recordset(\${rows}::jsonb) AS r(id text, at timestamptz)
        WHERE m.workspace_id = \${ws} AND m.id = r.id\`
      await tx\`UPDATE stream_events e SET created_at = r.at FROM jsonb_to_recordset(\${rows}::jsonb) AS r(id text, at timestamptz)
        WHERE e.workspace_id = \${ws} AND e.message_id = r.id\`
      await tx\`UPDATE conversations c SET created_at = x.first_at, last_activity_at = x.last_at,
          topic_summary = t.title, topic_summary_revision = c.topic_summary_revision + 1
        FROM (
          SELECT c2.id, min(r.at) AS first_at, max(r.at) AS last_at
          FROM conversations c2
          CROSS JOIN LATERAL unnest(c2.message_ids) AS member(message_id)
          JOIN jsonb_to_recordset(\${rows}::jsonb) AS r(id text, at timestamptz) ON r.id = member.message_id
          WHERE c2.workspace_id = \${ws}
          GROUP BY c2.id
        ) x
        JOIN jsonb_each_text(\${titles}::jsonb) AS t(id, title) ON t.id = x.id
        WHERE c.workspace_id = \${ws} AND c.id = x.id\`
    })
    await db.close()
  `
  execFileSync("bun", ["-e", script], {
    env: {
      ...process.env,
      SEED_DATABASE_URL: testDatabaseUrl(),
      SEED_WORKSPACE: workspaceId,
      SEED_ROWS: JSON.stringify(rows),
      SEED_TITLES: JSON.stringify(titles),
    },
    stdio: "pipe",
  })
}

let seeded: Promise<Seed> | null = null

function seedOnce(browser: Browser): Promise<Seed> {
  seeded ??= (async () => {
    const context = await browser.newContext()
    const page = await context.newPage()
    const { testId, email, name, workspaceId } = await loginAndCreateWorkspaceViaApi(page, "part-stepper")
    const streamId = await createChannelViaApi(page, workspaceId, `part-stepper-${testId}`, "public")
    const marker = `[${testId}]`
    const conversations: { early?: string; stepped?: string; between?: string } = {}
    const rows: Array<{ id: string; at: string }> = []
    const post = async (key: "early" | "stepped" | "between", content: string, day: number, slot: number) => {
      const existing = conversations[key]
      const send = () =>
        page.request.post(`/api/workspaces/${workspaceId}/messages`, {
          data: {
            streamId,
            content: `${content} ${marker}\n\n${FILLER}`,
            conversation: existing ? { intent: "existing", conversationId: existing } : { intent: "new" },
          },
        })
      let res = await send()
      await expect
        .poll(async () => (res.status() === 429 ? (res = await send()).status() : res.status()), {
          intervals: [5_000],
          timeout: 120_000,
        })
        .not.toBe(429)
      await expectApiOk(res, `post ${content}`)
      const body = (await res.json()) as { message: { id: string }; conversationId?: string }
      conversations[key] ??= body.conversationId
      const midday = Date.UTC(2026, 0, 1, 10) + day * DAY_MS + slot * 60_000
      rows.push({ id: body.message.id, at: new Date(midday).toISOString() })
    }
    for (let i = 1; i <= 2; i++) await post("early", `Early message ${i}`, 0, i)
    for (let part = 1; part <= PARTS; part++) {
      for (let i = 1; i <= PART_SIZES[part - 1]!; i++) {
        await post("stepped", `Stepped part ${part} message ${i}`, part, i)
      }
      for (let i = 1; i <= (GAP_SIZES[part - 1] ?? 0); i++) {
        await post("between", `Between ${part} message ${i}`, part, 20 + i)
      }
    }
    backdate(workspaceId, rows, {
      [conversations.early!]: `Early topic ${testId}`,
      [conversations.stepped!]: `Stepped topic ${testId}`,
      [conversations.between!]: `Between topic ${testId}`,
    })
    await context.close()
    return { email, name, workspaceId, streamId, marker }
  })()
  return seeded
}

const scrollerSelector = (seed: Seed) => `[data-stream-scroller="${seed.streamId}"]`
const scroller = (page: Page, seed: Seed) => page.locator(scrollerSelector(seed))
const panel = (page: Page) => page.getByTestId("conversation-overlay-panel")
const stepper = (page: Page) => panel(page).getByRole("group", { name: /^Parts of Stepped topic/ })

interface Screen {
  parts: number[]
  starts: number[]
  gaps: number[]
  topRow: { id: string; top: number } | null
}

async function onScreen(page: Page, seed: Seed): Promise<Screen> {
  return scroller(page, seed).evaluate((el, marker) => {
    const box = el.getBoundingClientRect()
    const composer = Number.parseFloat(getComputedStyle(el).getPropertyValue("--composer-height")) || 0
    const bottom = box.bottom - composer
    const parts = new Set<number>()
    const starts = new Set<number>()
    const gaps = new Set<number>()
    let topRow: { id: string; top: number } | null = null
    for (const row of Array.from(el.querySelectorAll<HTMLElement>("[data-message-id]"))) {
      const rect = row.getBoundingClientRect()
      if (rect.bottom <= box.top || rect.top >= bottom || !row.innerText.includes(marker)) continue
      if (topRow === null || rect.top < topRow.top) topRow = { id: row.dataset.messageId!, top: Math.round(rect.top) }
      const part = row.innerText.match(/Stepped part (\d+) message (\d+)/)
      if (part) parts.add(Number(part[1]))
      if (part?.[2] === "1" && rect.top >= box.top) starts.add(Number(part[1]))
      const gap = row.innerText.match(/Between (\d+) message/)
      if (gap) gaps.add(Number(gap[1]))
    }
    const sorted = (set: Set<number>) => [...set].sort((a, b) => a - b)
    return { parts: sorted(parts), starts: sorted(starts), gaps: sorted(gaps), topRow }
  }, seed.marker)
}

async function readStepper(page: Page) {
  const group = stepper(page)
  return {
    label: (await group.getByTestId("part-position").locator("span[aria-hidden]").innerText()).trim(),
    busy: (await group.getAttribute("aria-busy")) === "true",
    failed: (await group.locator('span[aria-hidden="true"]', { hasText: "Couldn't load" }).count()) > 0,
  }
}

type LabelSampler = { seen: string[]; observer: MutationObserver }
type DriftSampler = { drift: number; until: number; done: Promise<number> }
type Samplers = { __stepperLabels?: LabelSampler; __topRowDrift?: DriftSampler }

async function sampleStepperLabels(page: Page): Promise<(ms: number) => Promise<string[]>> {
  await stepper(page).evaluate((group) => {
    const read = () => group.querySelector('[data-testid="part-position"] span[aria-hidden]')?.textContent?.trim()
    const seen = [read() ?? ""]
    const observer = new MutationObserver(() => {
      const label = read() ?? ""
      if (label !== seen.at(-1)) seen.push(label)
    })
    observer.observe(group, { subtree: true, childList: true, characterData: true })
    ;(window as Samplers).__stepperLabels = { seen, observer }
  })
  return (ms) =>
    page.evaluate(
      (ms) =>
        new Promise<string[]>((resolve) =>
          setTimeout(() => {
            const { seen, observer } = (window as Samplers).__stepperLabels!
            observer.disconnect()
            resolve(seen)
          }, ms)
        ),
      ms
    )
}

async function stepperLabelsFor(page: Page, ms: number): Promise<string[]> {
  return (await sampleStepperLabels(page))(ms)
}

async function sampleTopRowDrift(
  page: Page,
  seed: Seed,
  row: { id: string; top: number }
): Promise<(ms: number) => Promise<number>> {
  await scroller(page, seed).evaluate((el, row) => {
    const sampler = { drift: 0, until: Infinity } as DriftSampler
    sampler.done = new Promise<number>((resolve) => {
      const sample = () => {
        const rect = el.querySelector(`[data-message-id="${row.id}"]`)?.getBoundingClientRect()
        sampler.drift = Math.max(sampler.drift, rect ? Math.abs(Math.round(rect.top) - row.top) : 9999)
        if (performance.now() < sampler.until) requestAnimationFrame(sample)
        else resolve(sampler.drift)
      }
      sample()
    })
    ;(window as Samplers).__topRowDrift = sampler
  }, row)
  return (ms) =>
    page.evaluate((ms) => {
      const sampler = (window as Samplers).__topRowDrift!
      sampler.until = performance.now() + ms
      return sampler.done
    }, ms)
}

async function settled(page: Page): Promise<void> {
  await expect(stepper(page)).toHaveAttribute("aria-busy", "false", { timeout: 30_000 })
}

async function landingOn(page: Page, seed: Seed, part: number) {
  const [state, screen] = await Promise.all([readStepper(page), onScreen(page, seed)])
  return {
    ...state,
    partOnScreen: screen.parts.includes(part),
    startOnScreen: screen.starts.includes(part),
  }
}

async function expectLandedOn(page: Page, seed: Seed, part: number): Promise<void> {
  const landed = { label: `${part} of ${PARTS}`, busy: false, failed: false, partOnScreen: true, startOnScreen: true }
  await settled(page)
  expect(await landingOn(page, seed, part), `on part ${part} as the stepper settles`).toEqual(landed)
  expect(await stepperLabelsFor(page, 1_000), `naming part ${part} throughout the next second`).toEqual([landed.label])
  expect(await landingOn(page, seed, part), `still on part ${part} a second later`).toEqual(landed)
}

async function scrollByHand(page: Page, seed: Seed, deltaY: number, phone: boolean): Promise<void> {
  const box = (await scroller(page, seed).boundingBox())!
  const scrollTop = () => scroller(page, seed).evaluate((el) => el.scrollTop)
  const before = await scrollTop()
  const x = box.x + box.width / 3
  const y = box.y + box.height / 2
  if (phone) {
    const cdp = await page.context().newCDPSession(page)
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", at: number) =>
      cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y: at }] })
    const direction = Math.sign(deltaY)
    await touch("touchStart", y)
    for (let moved = 20; moved <= Math.abs(deltaY); moved += 20) await touch("touchMove", y - direction * moved)
    await touch("touchMove", y - deltaY)
    await page.waitForTimeout(FINGER_REST_MS)
    await touch("touchEnd", y - deltaY)
    await cdp.detach()
  } else {
    await page.mouse.move(x, y)
    await page.mouse.wheel(0, deltaY)
  }
  await expect.poll(scrollTop, { message: "the hand scroll should move the timeline" }).not.toBe(before)
  await waitForScrollIdle(page, scrollerSelector(seed))
}

async function tapTimeline(page: Page, seed: Seed, phone: boolean): Promise<void> {
  const box = (await scroller(page, seed).boundingBox())!
  const x = box.x + box.width / 3
  const y = box.y + box.height / 2
  if (phone) await page.touchscreen.tap(x, y)
  else await page.mouse.click(x, y)
}

async function openPanel(page: Page, seed: Seed, phone: boolean): Promise<void> {
  await devLogin(page, seed.email, seed.name)
  await page.goto(`/w/${seed.workspaceId}/s/${seed.streamId}?convOverlay=on`)
  await expect(scroller(page, seed).getByText(`Stepped part ${PARTS} message 1`)).toBeVisible({ timeout: 30_000 })
  await expect(panel(page)).toBeVisible()
  if (phone) await panel(page).getByRole("button", { name: "Show conversations in view" }).tap()
}

async function openAndFocus(page: Page, seed: Seed, phone: boolean): Promise<void> {
  await openPanel(page, seed, phone)
  const row = panel(page)
    .getByRole("button", { name: new RegExp(`Stepped topic`), pressed: false })
    .first()
  if (phone) await row.tap()
  else await row.click()
  await expect(stepper(page)).toBeVisible()
  if (phone) {
    await panel(page).getByRole("button", { name: "Collapse conversations panel" }).tap()
    await expect(stepper(page)).toBeVisible()
  }
  await waitForScrollIdle(page, scrollerSelector(seed))
  await expectLandedOn(page, seed, PARTS)
}

async function press(page: Page, direction: "Previous" | "Next", phone: boolean): Promise<void> {
  const button = stepper(page).getByRole("button", { name: `${direction} part` })
  await expect(button).toBeEnabled()
  if (phone) await button.tap()
  else await button.click()
}

async function stepTo(page: Page, seed: Seed, from: number, to: number, phone: boolean): Promise<void> {
  for (let part = from; part !== to; ) {
    part += to < from ? -1 : 1
    await press(page, to < from ? "Previous" : "Next", phone)
    await expectLandedOn(page, seed, part)
  }
}

function holdHistory(page: Page) {
  let open: () => void = () => {}
  const gate = new Promise<void>((resolve) => (open = resolve))
  return {
    install: () =>
      page.route(HISTORY, async (route: Route) => {
        await gate
        await route.continue().catch(() => {})
      }),
    release: () => open(),
  }
}

function viewKept(before: Screen, after: Screen): boolean {
  return (
    before.topRow !== null &&
    after.topRow?.id === before.topRow.id &&
    Math.abs(after.topRow.top - before.topRow.top) <= 2
  )
}

function screenPart(screen: Screen): number {
  return screen.starts.length > 0 ? Math.max(...screen.starts) : Math.max(...screen.parts, ...screen.gaps)
}

async function pressUntilWaiting(page: Page, seed: Seed, from: number, phone: boolean): Promise<number> {
  for (let part = from; part > 1; part--) {
    await press(page, "Previous", phone)
    if ((await readStepper(page)).busy) return part
    await expectLandedOn(page, seed, part - 1)
  }
  throw new Error("no step waited on history")
}

async function expectApart(page: Page): Promise<void> {
  const jump = page.getByRole("button", { name: "Jump to latest" })
  await expect(jump).toBeVisible()
  const boxes = {
    jump: (await jump.boundingBox())!,
    panel: (await panel(page).boundingBox())!,
    previous: (await stepper(page).getByRole("button", { name: "Previous part" }).boundingBox())!,
    next: (await stepper(page).getByRole("button", { name: "Next part" }).boundingBox())!,
  }
  const overlaps = (a: typeof boxes.jump, b: typeof boxes.jump) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
  expect({
    overlap: overlaps(boxes.jump, boxes.panel),
    jumpTarget: boxes.jump.height >= 40,
    previousTarget: boxes.previous.height >= 40 && boxes.previous.width >= 40,
    nextTarget: boxes.next.height >= 40 && boxes.next.width >= 40,
  }).toEqual({ overlap: false, jumpTarget: true, previousTarget: true, nextTarget: true })
}

for (const surface of [
  { name: "desktop", viewport: { width: 1440, height: 900 }, phone: false },
  { name: "phone", viewport: { width: 390, height: 844 }, phone: true },
]) {
  test.describe(`Conversation part stepper on ${surface.name}`, () => {
    test.use({ viewport: surface.viewport, hasTouch: surface.phone, isMobile: surface.phone })

    test("should visit every part once each way when stepping across history loads", async ({ page, browser }) => {
      const seed = await seedOnce(browser)
      await openAndFocus(page, seed, surface.phone)

      await stepTo(page, seed, PARTS, 1, surface.phone)
      await expect(stepper(page).getByRole("button", { name: "Previous part" })).toBeDisabled()
      if (surface.phone) await expectApart(page)

      await stepTo(page, seed, 1, PARTS, surface.phone)
      await expect(stepper(page).getByRole("button", { name: "Next part" })).toBeDisabled()
    })

    test("should land on the part above when Previous is pressed after scrolling by hand into a gap", async ({
      page,
      browser,
    }) => {
      const seed = await seedOnce(browser)
      await openAndFocus(page, seed, surface.phone)
      await stepTo(page, seed, PARTS, 5, surface.phone)

      for (let i = 0; i < 30; i++) {
        const screen = await onScreen(page, seed)
        if (screen.parts.length === 0 && screen.gaps.includes(5)) break
        await scrollByHand(page, seed, 200, surface.phone)
      }
      expect((await onScreen(page, seed)).parts).toEqual([])
      expect(await readStepper(page)).toEqual({ label: `5 of ${PARTS}`, busy: false, failed: false })

      await press(page, "Previous", surface.phone)
      await expectLandedOn(page, seed, 5)
    })

    test("should go to the top of a long part from inside it while the top of its first message is cut off", async ({
      page,
      browser,
    }) => {
      const seed = await seedOnce(browser)
      await openAndFocus(page, seed, surface.phone)
      await stepTo(page, seed, PARTS, LONG_PART, surface.phone)

      const cut = await scroller(page, seed).evaluate((el, text) => {
        const row = Array.from(el.querySelectorAll<HTMLElement>("[data-message-id]")).find((candidate) =>
          candidate.innerText.includes(text)
        )!
        const rect = row.getBoundingClientRect()
        return Math.round(rect.top - el.getBoundingClientRect().top + rect.height / 2)
      }, `Stepped part ${LONG_PART} message 1 `)
      await scrollByHand(page, seed, cut, surface.phone)
      const inside = await onScreen(page, seed)
      expect({ parts: inside.parts, starts: inside.starts }).toEqual({ parts: [LONG_PART], starts: [] })
      expect(await readStepper(page)).toEqual({ label: `${LONG_PART} of ${PARTS}`, busy: false, failed: false })

      await press(page, "Previous", surface.phone)
      await expectLandedOn(page, seed, LONG_PART)
    })

    test("should keep the landed part through typing, modifier keys and a tap that does not scroll the timeline", async ({
      page,
      browser,
    }) => {
      const seed = await seedOnce(browser)
      await openAndFocus(page, seed, surface.phone)
      await stepTo(page, seed, PARTS, PARTS - 1, surface.phone)
      const landed = await onScreen(page, seed)
      expect(landed.starts).toEqual([PARTS - 1, PARTS])

      const composer = page.locator('[data-composer-card="true"]').last()
      if (surface.phone) await composer.tap({ timeout: 10_000 })
      else await composer.click({ timeout: 10_000 })
      await expect(page.getByRole("textbox", { name: "Message input" }).last()).toBeFocused()
      await page.keyboard.type("not sent")
      await page.keyboard.press("Shift")
      const row = scroller(page, seed).getByText(`Between ${PARTS - 1} message 1`)
      if (surface.phone) await row.tap()
      else await row.click()
      expect(await stepperLabelsFor(page, 1_000)).toEqual([`${PARTS - 1} of ${PARTS}`])

      expect({ stepper: await readStepper(page), viewKept: viewKept(landed, await onScreen(page, seed)) }).toEqual({
        stepper: { label: `${PARTS - 1} of ${PARTS}`, busy: false, failed: false },
        viewKept: true,
      })
    })

    test("should leave the view where the person scrolled it when a pending step's history arrives", async ({
      page,
      browser,
    }) => {
      const seed = await seedOnce(browser)
      await openAndFocus(page, seed, surface.phone)
      const history = holdHistory(page)
      await history.install()

      const from = await pressUntilWaiting(page, seed, PARTS, surface.phone)
      await scrollByHand(page, seed, 300, surface.phone)
      await settled(page)
      const scrolled = await onScreen(page, seed)
      const labels = await sampleStepperLabels(page)
      const arrived = page.waitForResponse(AROUND, { timeout: 15_000 })
      history.release()
      await arrived
      expect(await labels(1_000)).toEqual([`${screenPart(scrolled)} of ${PARTS}`])
      await waitForScrollIdle(page, scrollerSelector(seed))

      expect({ stepper: await readStepper(page), viewKept: viewKept(scrolled, await onScreen(page, seed)) }).toEqual({
        stepper: { label: `${screenPart(scrolled)} of ${PARTS}`, busy: false, failed: false },
        viewKept: true,
      })
      expect(screenPart(scrolled)).toBeGreaterThanOrEqual(from)
      await page.unrouteAll({ behavior: "ignoreErrors" })
    })

    test("should leave the view where the person has it when they tap the timeline while a step waits on history", async ({
      page,
      browser,
    }) => {
      const seed = await seedOnce(browser)
      await openAndFocus(page, seed, surface.phone)
      const history = holdHistory(page)
      await history.install()

      const from = await pressUntilWaiting(page, seed, PARTS, surface.phone)
      const before = await onScreen(page, seed)
      await tapTimeline(page, seed, surface.phone)
      await expect(stepper(page)).toHaveAttribute("aria-busy", "false", { timeout: 5_000 })
      const [labelsSince, driftSince] = await Promise.all([
        sampleStepperLabels(page),
        sampleTopRowDrift(page, seed, before.topRow!),
      ])
      const arrived = page.waitForResponse(AROUND, { timeout: 15_000 })
      history.release()
      await arrived
      const [labels, drift] = await Promise.all([labelsSince(1_000), driftSince(1_000)])

      expect({ labels, viewKept: drift <= 2, stepper: await readStepper(page) }).toEqual({
        labels: [`${from} of ${PARTS}`],
        viewKept: true,
        stepper: { label: `${from} of ${PARTS}`, busy: false, failed: false },
      })
      await page.unrouteAll({ behavior: "ignoreErrors" })
    })

    test("should land a step that waits on history when the person taps the composer meanwhile", async ({
      page,
      browser,
    }) => {
      const seed = await seedOnce(browser)
      await openAndFocus(page, seed, surface.phone)
      const history = holdHistory(page)
      await history.install()

      const from = await pressUntilWaiting(page, seed, PARTS, surface.phone)
      const composer = page.locator('[data-composer-card="true"]').last()
      if (surface.phone) await composer.tap({ timeout: 10_000 })
      else await composer.click({ timeout: 10_000 })
      await expect(page.getByRole("textbox", { name: "Message input" }).last()).toBeFocused()
      history.release()

      await expectLandedOn(page, seed, from - 1)
      await page.unrouteAll({ behavior: "ignoreErrors" })
    })

    test("should keep the label when a step cannot load, and land when the same press is retried", async ({
      page,
      browser,
    }) => {
      const seed = await seedOnce(browser)
      await openAndFocus(page, seed, surface.phone)
      await page.route(HISTORY, (route: Route) => route.abort())

      let from = PARTS
      for (; from > 1; from--) {
        await press(page, "Previous", surface.phone)
        await settled(page)
        if ((await readStepper(page)).failed) break
        await expectLandedOn(page, seed, from - 1)
      }
      expect(await landingOn(page, seed, from)).toEqual({
        label: `${from} of ${PARTS}`,
        busy: false,
        failed: true,
        partOnScreen: true,
        startOnScreen: true,
      })

      await page.unrouteAll({ behavior: "ignoreErrors" })
      await press(page, "Previous", surface.phone)
      await expectLandedOn(page, seed, from - 1)
    })

    test("should end on the last target after rapid presses", async ({ page, browser }) => {
      const seed = await seedOnce(browser)
      await openAndFocus(page, seed, surface.phone)
      await page.route(AROUND, (route: Route) => {
        setTimeout(() => void route.continue().catch(() => {}), 1_500)
      })

      for (let i = 0; i < 5; i++) await press(page, "Previous", surface.phone)
      await expectLandedOn(page, seed, PARTS - 5)

      for (let i = 0; i < 3; i++) await press(page, "Next", surface.phone)
      await expectLandedOn(page, seed, PARTS - 2)
      await page.unrouteAll({ behavior: "ignoreErrors" })
    })
  })

  test.describe(`Conversation panel jumps on ${surface.name}`, () => {
    test.use({ viewport: surface.viewport, hasTouch: surface.phone, isMobile: surface.phone })

    for (const origin of ["row", "strip"] as const) {
      test(`should leave the view where the person scrolled it when a ${origin} jump's history arrives`, async ({
        page,
        browser,
      }) => {
        const seed = await seedOnce(browser)
        await openPanel(page, seed, surface.phone)
        await waitForScrollIdle(page, scrollerSelector(seed))
        const history = holdHistory(page)
        await history.install()

        const target =
          origin === "row"
            ? panel(page).getByRole("button", { name: /^Early topic/ })
            : panel(page).getByRole("slider", { name: "Stream map" })
        if (origin === "row") {
          if (surface.phone) await target.tap()
          else await target.click()
        } else {
          const box = (await target.boundingBox())!
          if (surface.phone) await page.touchscreen.tap(box.x + box.width / 2, box.y + 16)
          else await page.mouse.click(box.x + box.width / 2, box.y + 16)
        }
        await expect(target).toHaveAttribute("aria-busy", "true")
        if (surface.phone) await panel(page).getByRole("button", { name: "Collapse conversations panel" }).tap()
        await scrollByHand(page, seed, -300, surface.phone)
        const scrolled = await onScreen(page, seed)
        const driftSince = await sampleTopRowDrift(page, seed, scrolled.topRow!)
        const arrived = page.waitForResponse(AROUND, { timeout: 15_000 })
        history.release()
        await arrived
        const drift = await driftSince(1_000)
        if (surface.phone) await panel(page).getByRole("button", { name: "Show conversations in view" }).tap()

        expect({
          viewKept: drift <= 2,
          busy: await target.getAttribute("aria-busy"),
          failed: await panel(page)
            .getByText(/Couldn't load/)
            .count(),
        }).toEqual({ viewKept: true, busy: "false", failed: 0 })
        await page.unrouteAll({ behavior: "ignoreErrors" })
      })
    }
  })
}

import { expect, test } from "bun:test"
import { chromium } from "@playwright/test"
import { existsSync, statSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const dist = fileURLToPath(new URL("../dist", import.meta.url))
const origin = "http://public-site.test"

const pages = ["/", "/about/", "/encryption/", "/404.html", "/guide/", "/developers/"]
// 320 is the narrowest phone still in use; 360 is the most common Android width.
const widths = [320, 360]

test("should lay pages out no wider than a phone screen", async () => {
  const browser = await chromium.launch()
  const page = await browser.newPage()
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url())
    if (url.origin !== origin) return route.abort()
    const file = join(dist, decodeURIComponent(url.pathname))
    const target = existsSync(file) && statSync(file).isDirectory() ? join(file, "index.html") : file
    return existsSync(target) ? route.fulfill({ path: target }) : route.fulfill({ status: 404 })
  })

  const failures: string[] = []
  for (const path of pages) {
    for (const width of widths) {
      await page.setViewportSize({ width, height: 800 })
      const response = await page.goto(origin + path, { waitUntil: "load" })
      if (response?.status() !== 200) failures.push(`${path} did not load`)
      const scrollWidth = await page.evaluate(async () => {
        await document.fonts.ready
        return document.documentElement.scrollWidth
      })
      if (scrollWidth > width) failures.push(`${path} at ${width}px is ${scrollWidth}px wide`)
    }
  }
  await browser.close()

  expect(failures).toEqual([])
}, 60_000)

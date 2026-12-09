#!/usr/bin/env bun

import { readdirSync } from "fs"
import { join } from "path"
import { chromium } from "@playwright/test"

const dir = import.meta.dir
const pages = readdirSync(dir).filter((f) => f.endsWith(".html"))

const browser = await chromium.launch({ channel: "chrome" })
try {
  for (const file of pages) {
    const page = await browser.newPage({ viewport: { width: 900, height: 200 }, deviceScaleFactor: 2 })
    await page.goto(`file://${join(dir, file)}`)
    await page.screenshot({ path: join(dir, file.replace(/\.html$/, ".png")), fullPage: true })
    await page.close()
    console.log(`rendered ${file}`)
  }
} finally {
  await browser.close()
}

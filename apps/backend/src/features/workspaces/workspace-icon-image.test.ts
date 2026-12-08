import { afterAll, describe, expect, it } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import sharp from "sharp"
import { processWorkspaceIcon } from "./workspace-icon-image"

type Rgb = [number, number, number]

interface Decoded {
  width: number
  height: number
  channels: number
  at: (x: number, y: number) => Rgb
  pixels: () => Rgb[]
}

async function decode(webp: Buffer | undefined): Promise<Decoded> {
  const { data, info } = await sharp(webp).raw().toBuffer({ resolveWithObject: true })
  const at = (x: number, y: number): Rgb => {
    const i = (y * info.width + x) * info.channels
    return [data[i], data[i + 1], data[i + 2]]
  }
  return {
    width: info.width,
    height: info.height,
    channels: info.channels,
    at,
    pixels: () =>
      Array.from({ length: info.width * info.height }, (_, i) => at(i % info.width, Math.floor(i / info.width))),
  }
}

function near(actual: Rgb, expected: Rgb, tolerance = 12): boolean {
  return actual.every((value, i) => Math.abs(value - expected[i]) <= tolerance)
}

function svg(markup: string): Buffer {
  return Buffer.from(markup)
}

async function png(markup: string): Promise<Buffer> {
  return sharp(svg(markup)).png().toBuffer()
}

async function tile256(input: Buffer): Promise<Decoded> {
  return decode((await processWorkspaceIcon(input)).get(256))
}

function twoBars(fill: string): Promise<Buffer> {
  return png(
    `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="300">` +
      `<rect x="150" y="120" width="100" height="60" fill="${fill}"/>` +
      `<rect x="350" y="120" width="100" height="60" fill="${fill}"/></svg>`
  )
}

describe("processWorkspaceIcon", () => {
  const tempDirs: string[] = []
  afterAll(async () => {
    await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })))
  })

  it("should return opaque 256 and 64 px tiles when given any accepted image", async () => {
    const tiles = await processWorkspaceIcon(await twoBars("#202020"))
    const decoded = await Promise.all([256, 64].map((size) => decode(tiles.get(size))))
    expect(decoded.map(({ width, height, channels }) => ({ width, height, channels }))).toEqual([
      { width: 256, height: 256, channels: 3 },
      { width: 64, height: 64, channels: 3 },
    ])
  })

  it("should fill the tile edge to edge with the pixels intact when the image is an opaque square", async () => {
    const quadrants = await png(
      `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200">` +
        `<rect width="100" height="100" fill="#ff0000"/><rect x="100" width="100" height="100" fill="#00ff00"/>` +
        `<rect y="100" width="100" height="100" fill="#0000ff"/><rect x="100" y="100" width="100" height="100" fill="#ffff00"/></svg>`
    )
    const tile = await tile256(quadrants)
    expect({
      topLeft: near(tile.at(1, 1), [255, 0, 0]),
      topRight: near(tile.at(254, 1), [0, 255, 0]),
      bottomLeft: near(tile.at(1, 254), [0, 0, 255]),
      bottomRight: near(tile.at(254, 254), [255, 255, 0]),
    }).toEqual({ topLeft: true, topRight: true, bottomLeft: true, bottomRight: true })
  })

  it("should not load external files or URLs when the SVG references them", async () => {
    const dir = await mkdtemp(join(tmpdir(), "workspace-icon-"))
    tempDirs.push(dir)
    const secret = join(dir, "secret.png")
    await writeFile(
      secret,
      await sharp({ create: { width: 32, height: 32, channels: 3, background: { r: 255, g: 0, b: 255 } } })
        .png()
        .toBuffer()
    )
    const tile = await tile256(
      svg(
        `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="64" height="64">` +
          `<rect width="64" height="64" fill="#000000"/>` +
          `<image href="file://${secret}" xlink:href="file://${secret}" width="64" height="64"/>` +
          `<image href="http://127.0.0.1:9/x.png" xlink:href="http://127.0.0.1:9/x.png" width="64" height="64"/></svg>`
      )
    )
    expect(tile.pixels().some((pixel) => near(pixel, [255, 0, 255], 60))).toBe(false)
  })

  it("should refuse with WORKSPACE_ICON_INVALID when the image is a TIFF", async () => {
    const tiff = await sharp({ create: { width: 32, height: 32, channels: 3, background: "#ff0000" } })
      .tiff()
      .toBuffer()
    await expect(processWorkspaceIcon(tiff)).rejects.toMatchObject({ status: 400, code: "WORKSPACE_ICON_INVALID" })
  })

  it("should refuse with WORKSPACE_ICON_INVALID when nothing is visible", async () => {
    const empty = await sharp({
      create: { width: 32, height: 32, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer()
    await expect(processWorkspaceIcon(empty)).rejects.toMatchObject({ status: 400, code: "WORKSPACE_ICON_INVALID" })
  })
})

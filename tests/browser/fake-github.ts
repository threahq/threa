import { makePng } from "./synthetic-png"

/**
 * A stand-in for the slice of GitHub's REST API an emoji pack import reads: one public repository whose
 * `emoji/` folder holds synthetic PNGs. Each blob answers later than the one before it, so the review's live
 * fill stays visible for seconds however many the backend downloads at once.
 */

const OWNER = "octo-example"
const REPO = "emoji-pack"
const BRANCH = "main"
const FOLDER = "emoji"
const BLOB_DELAY_STEP_MS = 300

const COLOURS = [
  [239, 68, 68, 255],
  [249, 115, 22, 255],
  [234, 179, 8, 255],
  [34, 197, 94, 255],
  [6, 182, 212, 255],
  [59, 130, 246, 255],
  [139, 92, 246, 255],
  [236, 72, 153, 255],
] as const

const NAMES = ["alpha_wave", "beta_blob", "cat_nod", "dog_wag", "echo_spin", "fox_hop", "gem_glow", "hat_tip"]

const images = NAMES.map((name, index) => ({
  name,
  path: `${FOLDER}/${name}.png`,
  sha: index.toString(16).padStart(40, "0"),
  content: makePng(COLOURS[index], COLOURS[(index + 3) % COLOURS.length]),
}))

export const FAKE_GITHUB_PACK = {
  url: `https://github.com/${OWNER}/${REPO}/tree/${BRANCH}/${FOLDER}`,
  repository: `${OWNER}/${REPO}`,
  names: NAMES,
  /** Each image's path in the repository, which names its row in the review. */
  paths: images.map((image) => image.path),
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "x-ratelimit-remaining": "5000" } })
}

const notFound = () => json({ message: "Not Found", status: "404" }, 404)

export async function handleFakeGithubRequest(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url)
  if (pathname === "/healthz") return new Response("ok")

  const repoPrefix = `/repos/${OWNER}/${REPO}`
  if (pathname === repoPrefix) return json({ name: REPO, default_branch: BRANCH })
  if (pathname === `${repoPrefix}/git/trees/${BRANCH}`) {
    return json({
      sha: "f".repeat(40),
      truncated: false,
      tree: [
        { path: "README.md", type: "blob", sha: "e".repeat(40), size: 12 },
        { path: FOLDER, type: "tree", sha: "d".repeat(40) },
        ...images.map((image) => ({ path: image.path, type: "blob", sha: image.sha, size: image.content.length })),
      ],
    })
  }

  const blobPrefix = `${repoPrefix}/git/blobs/`
  if (pathname.startsWith(blobPrefix)) {
    const index = images.findIndex((candidate) => candidate.sha === pathname.slice(blobPrefix.length))
    if (index === -1) return notFound()
    const image = images[index]
    await new Promise((resolve) => setTimeout(resolve, (index + 1) * BLOB_DELAY_STEP_MS))
    return json({
      sha: image.sha,
      size: image.content.length,
      encoding: "base64",
      content: image.content.toString("base64"),
    })
  }
  return notFound()
}

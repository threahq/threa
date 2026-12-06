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

/**
 * Repositories a pack's maintainer goes on to change. One holds its first files until `PUT` on its `movePath`
 * moves it to the second set: the first image as it was, the second with other content, the third gone, the
 * fourth as it was and a fifth added. Each test names its own, so moving one leaves the others where they are.
 */
const MOVING_REPO_PREFIX = "emoji-pack-moving-"
const MOVE_PREFIX = "/__fake/moved/"
const movedRepos = new Set<string>()
const [alpha, beta, cat, dog, echo] = images
const betaChanged = { ...beta, sha: "b".repeat(40), content: makePng(COLOURS[7], COLOURS[0]) }
const BEFORE_MOVE = [alpha, beta, cat, dog]
const AFTER_MOVE = [alpha, betaChanged, dog, echo]

export function fakeGithubMovingPack(id: string) {
  const repo = `${MOVING_REPO_PREFIX}${id}`
  return {
    url: `https://github.com/${OWNER}/${repo}/tree/${BRANCH}/${FOLDER}`,
    repository: `${OWNER}/${repo}`,
    movePath: `${MOVE_PREFIX}${repo}`,
    unchanged: alpha,
    changed: beta,
    gone: cat,
    leftOut: dog,
    added: echo,
  }
}

/** A pack too big to read at a glance: three `star_` images among tiles, so a filter can pick out just those. */
const BIG_REPO = "emoji-pack-big"
const BIG_PICKED = ["star_amber", "star_blue", "star_coral"]
const BIG_NAMES = [
  ...Array.from({ length: 27 }, (_, index) => `tile_${String(index + 1).padStart(2, "0")}`),
  ...BIG_PICKED,
].sort()
const bigImages = BIG_NAMES.map((name, index) => ({
  name,
  path: `${FOLDER}/${name}.png`,
  sha: (0x100 + index).toString(16).padStart(40, "0"),
  content: makePng(COLOURS[index % COLOURS.length], COLOURS[(index + 5) % COLOURS.length]),
}))

export const FAKE_GITHUB_BIG_PACK = {
  url: `https://github.com/${OWNER}/${BIG_REPO}/tree/${BRANCH}/${FOLDER}`,
  repository: `${OWNER}/${BIG_REPO}`,
  names: BIG_NAMES,
  picked: BIG_PICKED,
}

/** A link to the one image of the first pack's first file. */
export const FAKE_GITHUB_IMAGE = {
  url: `https://github.com/${OWNER}/${REPO}/blob/${BRANCH}/${images[0].path}`,
  name: images[0].name,
  path: images[0].path,
}

function filesOf(repo: string): typeof images | null {
  if (repo === REPO) return images
  if (repo === BIG_REPO) return bigImages
  if (!repo.startsWith(MOVING_REPO_PREFIX)) return null
  return movedRepos.has(repo) ? AFTER_MOVE : BEFORE_MOVE
}

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "x-ratelimit-remaining": "5000" } })
}

const notFound = () => json({ message: "Not Found", status: "404" }, 404)

export async function handleFakeGithubRequest(request: Request): Promise<Response> {
  const { pathname } = new URL(request.url)
  if (pathname === "/healthz") return new Response("ok")
  if (request.method === "PUT" && pathname.startsWith(MOVE_PREFIX)) {
    movedRepos.add(pathname.slice(MOVE_PREFIX.length))
    return new Response(null, { status: 204 })
  }

  const [, repo, rest] = new RegExp(`^/repos/${OWNER}/([^/]+)(/.*)?$`).exec(pathname) ?? []
  const files = repo ? filesOf(repo) : null
  if (!files) return notFound()
  if (!rest) return json({ name: repo, default_branch: BRANCH })
  if (rest === `/git/trees/${BRANCH}`) {
    return json({
      sha: "f".repeat(40),
      truncated: false,
      tree: [
        { path: "README.md", type: "blob", sha: "e".repeat(40), size: 12 },
        { path: FOLDER, type: "tree", sha: "d".repeat(40) },
        ...files.map((image) => ({ path: image.path, type: "blob", sha: image.sha, size: image.content.length })),
      ],
    })
  }

  const blobPrefix = "/git/blobs/"
  if (rest.startsWith(blobPrefix)) {
    const index = files.findIndex((candidate) => candidate.sha === rest.slice(blobPrefix.length))
    if (index === -1) return notFound()
    const image = files[index]
    // Only the pack whose fill the specs watch answers slowly.
    if (repo === REPO) await new Promise((resolve) => setTimeout(resolve, (index + 1) * BLOB_DELAY_STEP_MS))
    return json({
      sha: image.sha,
      size: image.content.length,
      encoding: "base64",
      content: image.content.toString("base64"),
    })
  }
  return notFound()
}

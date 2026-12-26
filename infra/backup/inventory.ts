export type Part = { key: string; size: number; last_modified: string }

export function inventory(prefix: string, pageSize = 1000): Part[] {
  const bucket = process.env.TF_VAR_backup_bucket
  if (!bucket || !process.env.CLOUDFLARE_ACCOUNT_ID) throw Error("Set TF_VAR_backup_bucket and CLOUDFLARE_ACCOUNT_ID")
  const parts: Part[] = []
  let after = ""
  while (true) {
    const p = Bun.spawnSync([
      "cf",
      "r2",
      "objects",
      "list",
      "--bucket-name",
      bucket,
      "--cf-r2-jurisdiction",
      "eu",
      "--per-page",
      String(pageSize),
      "--prefix",
      prefix,
      ...(after ? ["--start-after", after] : []),
    ])
    if (p.exitCode !== 0) throw Error("R2 inventory unavailable, check cf login")
    const page = JSON.parse(p.stdout.toString())
    if (!Array.isArray(page)) throw Error("Unexpected R2 inventory")
    for (const part of page) {
      if (!part.key.startsWith(prefix) || part.key <= after) throw Error("Unexpected R2 listing order")
      parts.push(part)
      after = part.key
    }
    if (page.length < pageSize && !p.stderr.toString().includes('"is_truncated":true')) return parts
    if (!page.length) throw Error("R2 inventory incomplete")
  }
}

if (import.meta.main) {
  const prefix = process.argv[2] + "/"
  for (const { key } of inventory(prefix)) {
    const name = key.slice(prefix.length)
    if (/^(roles|railway|control_plane)\.age\.\d{5}$/.test(name)) console.log(name)
  }
}

type Part = { key: string; size: number; last_modified: string }

export function latestBackup(objects: Part[], now: number) {
  const groups = new Map<string, { parts: Set<string>; bytes: number; finished?: string }>()
  for (const { key, size, last_modified } of objects) {
    const match = key.match(
      /^v1\/(\d{8}T\d{6}Z-[a-f0-9]{16})\/(complete\.age|(?:railway|control_plane|roles)\.age\.\d{5})$/
    )
    if (!match || size <= 0) continue
    const [, id, name] = match
    const group = groups.get(id) ?? { parts: new Set<string>(), bytes: 0 }
    group.parts.add(name)
    group.bytes += size
    if (name === "complete.age") group.finished = last_modified
    groups.set(id, group)
  }
  for (const id of [...groups.keys()].sort().reverse()) {
    const group = groups.get(id)!
    if (!group.finished || !["control_plane", "railway", "roles"].every((k) => group.parts.has(k + ".age.00000")))
      continue
    const started = id.slice(0, 15).replace(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)/, "$1-$2-$3T$4:$5:$6Z")
    const ageHours = (now - Date.parse(started)) / 3600000
    return {
      healthy: ageHours >= 0 && ageHours < 18,
      id: "v1/" + id,
      started,
      finished: group.finished,
      ageHours,
      bytes: group.bytes,
      objects: group.parts.size,
    }
  }
  throw Error("No completed backup in the last three UTC dates")
}

if (import.meta.main) {
  const bucket = process.env.TF_VAR_backup_bucket
  if (!bucket || !process.env.CLOUDFLARE_ACCOUNT_ID) throw Error("Set TF_VAR_backup_bucket and CLOUDFLARE_ACCOUNT_ID")
  const now = Date.now()
  const objects = [0, 1, 2].flatMap((day) => {
    const prefix = "v1/" + new Date(now - day * 86400000).toISOString().slice(0, 10).replaceAll("-", "")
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
      "1000",
      "--prefix",
      prefix,
    ])
    if (p.exitCode !== 0) throw Error("R2 inventory unavailable, check cf login")
    const items = JSON.parse(p.stdout.toString())
    if (!Array.isArray(items) || items.length >= 1000) throw Error("R2 inventory incomplete")
    return items
  })
  const status = latestBackup(objects, now)
  console.log(JSON.stringify(status))
  if (!status.healthy) process.exitCode = 2
}

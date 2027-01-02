import { inventory, type Part } from "./inventory"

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
    if (!group.finished) continue
    for (const archive of ["control_plane", "railway", "roles"]) {
      if (!group.parts.has(archive + ".age.00000")) throw Error("Missing archive part")
    }
    for (const name of group.parts) {
      if (name === "complete.age") continue
      const index = Number(name.slice(-5))
      const previous = name.slice(0, -5) + String(index - 1).padStart(5, "0")
      if (index && !group.parts.has(previous)) throw Error("Missing archive part")
    }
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
  const now = Date.now()
  const objects = [0, 1, 2].flatMap((day) => {
    const prefix = "v1/" + new Date(now - day * 86400000).toISOString().slice(0, 10).replaceAll("-", "")
    return inventory(prefix)
  })
  const status = latestBackup(objects, now)
  console.log(JSON.stringify(status))
  if (!status.healthy) process.exitCode = 2
}

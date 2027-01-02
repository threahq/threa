import { z } from "zod"

export function instantSchema({ offset = false }: { offset?: boolean } = {}) {
  const accepted = z.union([z.iso.datetime({ offset }), z.iso.datetime({ offset, precision: -1 })])
  return z.stringFormat("datetime", (value) => accepted.safeParse(value).success, "Invalid ISO datetime")
}

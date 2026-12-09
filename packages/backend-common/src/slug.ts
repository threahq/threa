import limax from "limax"

const MAX_SLUG_LENGTH = 50

export function generateSlug(name: string): string {
  return limax(name, { tone: false }).slice(0, MAX_SLUG_LENGTH)
}

export async function generateUniqueSlug(
  baseName: string,
  checkExists: (slug: string) => Promise<boolean>
): Promise<string> {
  let baseSlug = generateSlug(baseName)

  if (baseSlug.length === 0) {
    baseSlug = "workspace"
  }

  const maxSuffixLength = 6
  const maxBaseLength = MAX_SLUG_LENGTH - maxSuffixLength
  const truncatedBase = baseSlug.slice(0, maxBaseLength)

  let slug = baseSlug
  let suffix = 0

  while (await checkExists(slug)) {
    suffix++
    slug = `${truncatedBase}-${suffix}`
  }

  return slug
}

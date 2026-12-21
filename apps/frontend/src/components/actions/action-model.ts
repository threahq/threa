import type { ComponentType } from "react"
import { FileText, Type } from "@/components/icons"
import { toast } from "sonner"
import { stripMarkdown } from "@/lib/markdown"

export interface ActionDefinition<Context> {
  id: string
  label: string | ((context: Context) => string)
  icon: ComponentType<{ className?: string }>
  separatorBefore?: boolean | ((context: Context) => boolean)
  variant?: "destructive"
  groupId?: string
  when: (context: Context) => boolean
  disabled?: (context: Context) => boolean
  getHref?: (context: Context) => string | undefined
  action?: (context: Context) => void | Promise<void>
}

export type GroupedItems<Item> = { kind: "single"; action: Item } | { kind: "group"; members: Item[] }

export type GroupedAction<Context> = GroupedItems<ActionDefinition<Context>>

export function resolveActionLabel<Context>(action: ActionDefinition<Context>, context: Context): string {
  return typeof action.label === "function" ? action.label(context) : action.label
}

export function hasSeparatorBefore<Context>(action: ActionDefinition<Context>, context: Context): boolean {
  return typeof action.separatorBefore === "function" ? action.separatorBefore(context) : !!action.separatorBefore
}

export function filterVisibleActions<Context>(
  actions: ActionDefinition<Context>[],
  context: Context
): ActionDefinition<Context>[] {
  return actions.filter((action) => action.when(context))
}

export function groupVisibleActions<Item extends { groupId?: string }>(actions: Item[]): GroupedItems<Item>[] {
  const items: GroupedItems<Item>[] = []
  let i = 0
  while (i < actions.length) {
    const action = actions[i]
    if (!action.groupId) {
      items.push({ kind: "single", action })
      i++
      continue
    }

    const members: Item[] = [action]
    let j = i + 1
    while (j < actions.length && actions[j].groupId === action.groupId) {
      members.push(actions[j])
      j++
    }
    if (members.length === 1) {
      items.push({ kind: "single", action })
    } else {
      items.push({ kind: "group", members })
    }
    i = j
  }
  return items
}

export async function copyToClipboard(text: string): Promise<void> {
  await navigator.clipboard.writeText(text)
}

async function copyAsMarkdown(markdown: string): Promise<void> {
  try {
    await copyToClipboard(markdown)
    toast.success("Copied as Markdown") // INV-63-allow: clipboard copy from a closing menu has no inline anchor
  } catch {
    toast.error("Failed to copy")
  }
}

async function copyAsPlainText(markdown: string): Promise<void> {
  try {
    await copyToClipboard(stripMarkdown(markdown))
    toast.success("Copied as plain text") // INV-63-allow: clipboard copy from a closing menu has no inline anchor
  } catch {
    toast.error("Failed to copy")
  }
}

export const COPY_CONTENT_ENTRIES = [
  { id: "copy-as-markdown", label: "Copy as Markdown", icon: FileText, groupId: "copy", copy: copyAsMarkdown },
  { id: "copy-as-plain-text", label: "Copy as Plain text", icon: Type, groupId: "copy", copy: copyAsPlainText },
] as const

export function copyContentActions<Context>(options: {
  getMarkdown: (context: Context) => string
  when?: (context: Context) => boolean
  disabled?: (context: Context) => boolean
  separatorBefore?: boolean
}): ActionDefinition<Context>[] {
  const when = options.when ?? (() => true)
  return COPY_CONTENT_ENTRIES.map(({ copy, ...entry }, index) => ({
    ...entry,
    separatorBefore: index === 0 ? options.separatorBefore : undefined,
    when,
    disabled: options.disabled,
    action: (context: Context) => copy(options.getMarkdown(context)),
  }))
}

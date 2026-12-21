import { BotIcon, MemoryIcon, OverflowIcon, Paperclip, type LucideIcon, ConversationIcon } from "@/components/icons"
import type { AIUsageCategory } from "@threahq/types"

export const categoryMeta: Record<AIUsageCategory, { label: string; icon: LucideIcon }> = {
  memory: { label: "Memory (GAM)", icon: MemoryIcon },
  conversation: { label: "Conversation tracking", icon: ConversationIcon },
  agents: { label: "Agents & personas", icon: BotIcon },
  attachments: { label: "Attachments", icon: Paperclip },
  other: { label: "Other", icon: OverflowIcon },
}

export const categoryColor: Record<AIUsageCategory, string> = {
  memory: "hsl(var(--chart-1))",
  conversation: "hsl(var(--chart-2))",
  agents: "hsl(var(--chart-3))",
  attachments: "hsl(var(--chart-4))",
  other: "hsl(var(--chart-5))",
}

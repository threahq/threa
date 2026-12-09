import type { ReactNode } from "react"
import { Link } from "react-router-dom"
import type { ActorHrefPointer } from "@threahq/prosemirror"
import { cn } from "@/lib/utils"
import { InAppLinkChip } from "@/components/in-app-link/in-app-link-chip"
import { chipBase, commandValueStyle, triggerStyles } from "./chip-styles"
import { useMentionType, useMentionClick, useIsMentionOnlyBot, useIsCurrentUser } from "./mention-context"
import { useChannelUrl, useChannelUrlById } from "./channel-link-context"
import { EMOJI_PATTERN, useEmojiLookup } from "./emoji-context"
import { EmojiText, withEmojiImages } from "@/components/workspace-emoji"
import { useIsKnownCommand, useCommandArgs, NO_ARGS, type CommandArgNames } from "./command-list-context"
import { StreamChip } from "./stream-chip"
import { CHANNEL_PATTERN, MENTION_PATTERN, isValidSlug } from "@threahq/types"
import { COMMAND_TOKEN, scanCommandArgs } from "./command-args"

interface TriggerChipProps {
  type: "mention" | "channel" | "command" | "command-flag"
  text: string
  value?: string
}

const mentionOnlyStyle =
  "bg-amber-500/10 text-amber-600 dark:text-amber-400 underline decoration-dashed underline-offset-2"
const mentionOnlyTitle = "Personal bot: you can mention it, but only its owner can invoke it. It won't respond to you."

function StreamChipLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="no-underline">
      {children}
    </Link>
  )
}

function TriggerChip({ type, text, value }: TriggerChipProps) {
  const getMentionType = useMentionType()
  const getChannelUrl = useChannelUrl()
  const onMentionClick = useMentionClick()
  const isMentionOnlyBot = useIsMentionOnlyBot()

  if (type === "channel") {
    const url = getChannelUrl(text)
    if (!url) return `#${text}`
    return (
      <StreamChipLink to={url}>
        <InAppLinkChip prefix="#" label={text} />
      </StreamChipLink>
    )
  }

  const mentionType = type === "mention" ? getMentionType(text) : null

  let style: string
  let prefix: string

  switch (type) {
    case "command":
      style = triggerStyles.command
      prefix = "/"
      break
    case "command-flag":
      style = triggerStyles.commandFlag
      prefix = "/"
      break
    default:
      if (!mentionType) return `@${text}`
      style = triggerStyles[mentionType]
      prefix = "@"
  }

  const isClickable = onMentionClick && (mentionType === "user" || mentionType === "me")

  if (isClickable) {
    return (
      <button
        type="button"
        onClick={() => onMentionClick(text, mentionType)}
        className={cn(chipBase, "cursor-pointer hover:underline", style)}
      >
        {prefix}
        {text}
      </button>
    )
  }

  const mentionOnly = mentionType === "bot" && isMentionOnlyBot(text)
  return (
    <span
      className={cn(chipBase, mentionOnly ? mentionOnlyStyle : style)}
      title={mentionOnly ? mentionOnlyTitle : undefined}
    >
      {prefix}
      {text}
      {value !== undefined && <span className={commandValueStyle}> {value}</span>}
    </span>
  )
}

export function PointerMentionChip({ pointer, slug }: { pointer: ActorHrefPointer; slug: string }) {
  const getChannelUrlById = useChannelUrlById()
  const onMentionClick = useMentionClick()
  const isMentionOnlyBot = useIsMentionOnlyBot()
  const isCurrentUser = useIsCurrentUser()

  if (pointer.kind === "channel") {
    const chip = <StreamChip id={pointer.id} slug={slug} />
    const url = getChannelUrlById(pointer.id)
    return url ? <StreamChipLink to={url}>{chip}</StreamChipLink> : chip
  }

  const displayType = pointer.mentionType === "user" && isCurrentUser(pointer.id) ? "me" : pointer.mentionType
  const style = triggerStyles[displayType]
  const isClickable = onMentionClick && pointer.mentionType === "user"

  if (isClickable) {
    return (
      <button
        type="button"
        onClick={() => onMentionClick(slug, displayType, pointer.id)}
        className={cn(chipBase, "cursor-pointer hover:underline", style)}
      >
        @{slug}
      </button>
    )
  }

  const mentionOnly = pointer.mentionType === "bot" && isMentionOnlyBot(pointer.id)
  return (
    <span
      className={cn(chipBase, mentionOnly ? mentionOnlyStyle : style)}
      title={mentionOnly ? mentionOnlyTitle : undefined}
    >
      @{slug}
    </span>
  )
}

const COMMAND_PATTERN = new RegExp(`^(\\s*)${COMMAND_TOKEN}`)

type ToEmoji = (shortcode: string) => string | null
type IsKnownCommand = (name: string) => boolean
type CommandArgs = (name: string) => CommandArgNames

export function renderMentions(
  text: string,
  toEmoji: ToEmoji,
  isKnownCommand: IsKnownCommand = () => false,
  commandArgs: CommandArgs = () => NO_ARGS
): ReactNode[] {
  const result: ReactNode[] = []
  let processText = text
  let keyIndex = 0

  let args: CommandArgNames = NO_ARGS
  const commandMatch = processText.match(COMMAND_PATTERN)
  if (commandMatch && isKnownCommand(commandMatch[2])) {
    const [whole, space, name, , taken] = commandMatch
    if (space) {
      result.push(space)
    }
    args = commandArgs(name)
    const value = taken && args.values.has(taken.toLowerCase()) ? taken : undefined
    result.push(<TriggerChip key={`cmd-${keyIndex++}`} type="command" text={name} value={value} />)
    processText = processText.slice(value ? whole.length : space.length + 1 + name.length)
  }

  type TriggerMatch =
    | {
        index: number
        length: number
        type: "mention" | "channel" | "command" | "command-flag"
        slug: string
        value?: string
      }
    | { index: number; length: number; type: "emoji"; shortcode: string; emoji: string }
  const triggers: TriggerMatch[] = []

  for (const span of scanCommandArgs(processText, args)) {
    triggers.push({
      index: span.from,
      length: span.to - span.from,
      type: "command-flag",
      slug: span.name,
      value: span.value,
    })
  }

  const mentionPattern = new RegExp(MENTION_PATTERN.source, MENTION_PATTERN.flags)
  let match
  while ((match = mentionPattern.exec(processText)) !== null) {
    if (isValidSlug(match[1])) {
      triggers.push({ index: match.index, length: match[0].length, type: "mention", slug: match[1] })
    }
  }

  const channelPattern = new RegExp(CHANNEL_PATTERN.source, CHANNEL_PATTERN.flags)
  while ((match = channelPattern.exec(processText)) !== null) {
    if (isValidSlug(match[1])) {
      triggers.push({ index: match.index, length: match[0].length, type: "channel", slug: match[1] })
    }
  }

  const emojiPattern = new RegExp(EMOJI_PATTERN.source, EMOJI_PATTERN.flags)
  while ((match = emojiPattern.exec(processText)) !== null) {
    const shortcode = match[1]
    const emoji = toEmoji(shortcode)
    if (emoji) {
      triggers.push({ index: match.index, length: match[0].length, type: "emoji", shortcode, emoji })
    }
  }

  triggers.sort((a, b) => a.index - b.index)

  let lastIndex = 0
  for (const trigger of triggers) {
    if (trigger.index < lastIndex) continue

    if (trigger.index > lastIndex) {
      result.push(withEmojiImages(processText.slice(lastIndex, trigger.index), `${keyIndex++}-text`))
    }

    if (trigger.type === "emoji") {
      result.push(
        <span key={`${keyIndex++}-emoji-${trigger.shortcode}`} title={`:${trigger.shortcode}:`}>
          <EmojiText>{trigger.emoji}</EmojiText>
        </span>
      )
    } else {
      result.push(
        <TriggerChip
          key={`${keyIndex++}-${trigger.type}-${trigger.slug}`}
          type={trigger.type}
          text={trigger.slug}
          value={trigger.value}
        />
      )
    }
    lastIndex = trigger.index + trigger.length
  }

  if (lastIndex < processText.length) {
    result.push(withEmojiImages(processText.slice(lastIndex), `${keyIndex++}-text`))
  }

  return result.length > 0 ? result : [text]
}

export function ProcessedChildren({ children }: { children: ReactNode }): ReactNode {
  const toEmoji = useEmojiLookup()
  const isKnownCommand = useIsKnownCommand()
  const commandArgs = useCommandArgs()
  return processChildrenForMentions(children, toEmoji, isKnownCommand, commandArgs)
}

export function processChildrenForMentions(
  children: ReactNode,
  toEmoji: ToEmoji,
  isKnownCommand: IsKnownCommand = () => false,
  commandArgs: CommandArgs = () => NO_ARGS
): ReactNode {
  if (typeof children === "string") {
    const rendered = renderMentions(children, toEmoji, isKnownCommand, commandArgs)
    return rendered.length === 1 && typeof rendered[0] === "string" ? rendered[0] : <>{rendered}</>
  }

  if (Array.isArray(children)) {
    return children.map((child, index) => (
      <span key={index}>{processChildrenForMentions(child, toEmoji, isKnownCommand, commandArgs)}</span>
    ))
  }

  return children
}

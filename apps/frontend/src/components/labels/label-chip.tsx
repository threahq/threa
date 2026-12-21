import type { CSSProperties, ReactNode } from "react"
import { Tag } from "@/components/icons"
import { cn } from "@/lib/utils"
import { hexToRgba } from "@/lib/labels"
import { SlotEmoji } from "@/components/workspace-emoji"

export interface LabelChipLabel {
  color: string
  emoji: string | null
  name: string
}

export function LabelGlyph({
  label,
  className,
  style,
  fallback = "dot",
}: {
  label: LabelChipLabel
  className?: string
  style?: CSSProperties
  fallback?: "dot" | "tag"
}) {
  const emptyMark =
    fallback === "tag" ? (
      <Tag className="h-3 w-3" />
    ) : (
      <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: label.color }} />
    )
  const mark = label.emoji ? <SlotEmoji emoji={label.emoji} /> : emptyMark
  return (
    <span
      className={cn(
        "flex h-4 w-4 shrink-0 items-center justify-center rounded-inline text-[11px] leading-none",
        className
      )}
      style={{ ...style, backgroundColor: hexToRgba(label.color, 0.15), color: label.color }}
      aria-hidden
    >
      {mark}
    </span>
  )
}

export function LabelChip({ label, className }: { label: LabelChipLabel; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 rounded-inline border px-2.5 py-0.5 text-xs font-medium text-foreground",
        className
      )}
      style={{ backgroundColor: hexToRgba(label.color, 0.12), borderColor: hexToRgba(label.color, 0.3) }}
    >
      <LabelGlyph label={label} />
      <span className="truncate">{label.name}</span>
    </span>
  )
}

const STACK_SIZES = {
  sm: { glyph: "h-3.5 w-3.5", px: 14, overlap: 3.5 },
  md: { glyph: "h-4 w-4", px: 16, overlap: 4 },
} as const
type StackSize = keyof typeof STACK_SIZES
const CUT_GAP = 1.5
const FAN_GAP = 2
const FAN_TILT_DEG = 7
const GLYPH_RADIUS = 4

function rem(px: number): string {
  return `${px / 16}rem`
}

function fanTravel(size: StackSize): number {
  return STACK_SIZES[size].overlap + FAN_GAP
}

export function labelFanReach(count: number, size: StackSize): string {
  return rem(((count - 1) / 2) * fanTravel(size))
}

function cutoutMask(px: number, overlap: number, travel: number): string {
  const side = px + CUT_GAP * 2
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${px + travel} ${px}">` +
    `<mask id="m"><rect width="100%" height="100%" fill="white"/>` +
    `<rect x="${travel + px - overlap - CUT_GAP}" y="${-CUT_GAP}" width="${side}" height="${side}" rx="${GLYPH_RADIUS + CUT_GAP}" fill="black"/></mask>` +
    `<rect width="100%" height="100%" mask="url(#m)"/></svg>`
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`
}

export function LabelGlyphStack({
  labels,
  size,
  className,
}: {
  labels: readonly (LabelChipLabel & { id: string })[]
  size: StackSize
  className?: string
}) {
  const { glyph, px, overlap } = STACK_SIZES[size]
  const travel = fanTravel(size)
  const pitch = px - overlap
  const last = labels.length - 1
  const pivotX = (px + last * pitch) / 2
  const pivotY = px / 2 + travel / ((FAN_TILT_DEG * Math.PI) / 180)
  const pivotFrom = (index: number) => `${rem(pivotX - index * pitch)} ${rem(pivotY)}`
  const cutout: CSSProperties = {
    maskImage: cutoutMask(px, overlap, travel),
    maskSize: `${rem(px + travel)} ${rem(px)}`,
    maskRepeat: "no-repeat",
  }

  const chain = labels.reduceRight<ReactNode>(
    (rest, label, index) =>
      rest === null ? (
        <LabelGlyph label={label} className={glyph} />
      ) : (
        <span className="label-fan-joint flex items-center" style={{ "--label-fan-order": index } as CSSProperties}>
          <LabelGlyph label={label} className={cn(glyph, "label-fan-cut")} style={cutout} />
          <span
            className="label-fan-rest flex items-center"
            style={{ marginLeft: rem(-overlap), transformOrigin: pivotFrom(index + 1) }}
          >
            {rest}
          </span>
        </span>
      ),
    null
  )

  return (
    <span
      className={cn("label-fan-hand flex items-center", className)}
      style={
        {
          "--label-fan-travel": rem(travel),
          "--label-fan-tilt": `${FAN_TILT_DEG}deg`,
          "--label-fan-lean": `${(-last / 2) * FAN_TILT_DEG}deg`,
          transformOrigin: pivotFrom(0),
        } as CSSProperties
      }
    >
      {chain}
    </span>
  )
}

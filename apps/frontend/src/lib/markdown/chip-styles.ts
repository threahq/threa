export const chipBase = "inline px-1 py-px rounded-inline font-medium"

export const commandChipStyle = "bg-muted text-primary font-mono font-bold"

export const commandFlagChipStyle = "bg-muted text-primary font-mono"

export const commandValueStyle = "text-foreground font-normal"

export const triggerStyles = {
  user: "bg-[hsl(200_70%_50%/0.1)] text-[hsl(200_70%_50%)]",
  persona: "bg-primary/10 text-primary",
  bot: "bg-green-500/10 text-green-600 dark:text-green-400",
  broadcast: "bg-foreground/10 text-foreground font-semibold",
  channel: "bg-muted text-foreground",
  command: commandChipStyle,
  commandFlag: commandFlagChipStyle,
  me: "bg-[hsl(200_70%_50%/0.15)] text-primary font-semibold",
}

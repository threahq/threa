/**
 * Levels the Claude Code TUI accepts as `/effort <level>` (verified against v2.1.199; `ultracode` = xhigh +
 * workflows). A spawn's `--thinking` omits `ultracode`, which has no launch flag.
 */
export const THINKING_LEVELS = ["low", "medium", "high", "xhigh", "max", "ultracode"] as const

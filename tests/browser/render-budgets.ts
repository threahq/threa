export const RENDER_BUDGETS = {
  "type 5 characters": { baseline: 1254, tolerance: 0.1 },
  "incoming message in the open stream": { baseline: 599, tolerance: 0.15 },
  "message in another stream": { baseline: 234, tolerance: 0.25 },
  "switch stream (warm)": { baseline: 4144, tolerance: 0.1 },
  "drop a pane beside the open stream": { baseline: 5400, tolerance: 0.1 },
  "drop a pane: renders before the glide's first frame": { baseline: 1439, tolerance: 0.1 },
  "close the dropped pane": { baseline: 1742, tolerance: 0.15 },
} as const

export const ENCRYPTED_RENDER_BUDGETS = {
  "open encrypted scratchpad (cold)": { baseline: 4829, tolerance: 0.25 },
  "type 5 characters (encrypted)": { baseline: 2364, tolerance: 0.1 },
  "send (encrypted)": { baseline: 1490, tolerance: 0.15 },
} as const

export interface RenderBudget {
  baseline: number
  tolerance: number
}

import type { MultimodalVisionInput, MultimodalVisionExpected } from "./cases"

export interface VisionMessage {
  content: string
}

export interface MultimodalVisionOutput {
  input: MultimodalVisionInput
  messages: VisionMessage[]
  responded: boolean
  error?: string
}

export type { MultimodalVisionInput, MultimodalVisionExpected }

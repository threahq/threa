export interface DocEditInput {
  conversationHistory?: Array<{ role: "user" | "assistant"; content: string }>
  message: string
  decoyDoc?: { title: string; body: string }
  openDoc?: "seeded" | "decoy"
}

export interface DocSectionChange {
  blockId: string
  before: string | null
  after: string
}

export interface DocEditOutput {
  input: DocEditInput
  wrote: boolean
  writeCount: number
  personaUpdateCount: number
  decoyPersonaUpdateCount: number
  decoyTouchedSections: DocSectionChange[]
  createdDocCount: number
  titleChanged: boolean
  touchedSections: DocSectionChange[]
  removedBlockIds: string[]
  reasons: string[]
  error?: string
}

export interface DocEditExpected {
  shouldWrite: boolean
  touchedSectionMustMatch?: RegExp
  maxTouchedSections?: number
  replaceableLine?: RegExp
  decoy?: "untouched" | RegExp
}

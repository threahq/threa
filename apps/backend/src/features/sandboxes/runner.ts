export interface SandboxFile {
  path: string
  data: Uint8Array
}

export interface SandboxApiAccess {
  token: string
  workspaceId: string
}

export interface SandboxExecOptions {
  timeoutSec: number
  maxOutputBytes: number
  signal?: AbortSignal
  api?: () => Promise<SandboxApiAccess>
}

export interface SandboxExecResult {
  stdout: string
  stderr: string
  exitCode: number
  timedOut: boolean
  truncated: boolean
}

export interface SandboxRunner {
  readonly kind: string
  create(params: { internet: boolean; workspaceId: string; streamId: string }): Promise<string>
  alive(sandboxId: string): Promise<boolean>
  writeFiles(sandboxId: string, files: SandboxFile[]): Promise<void>
  exec(sandboxId: string, command: string, options: SandboxExecOptions): Promise<SandboxExecResult>
  destroy(sandboxId: string): Promise<void>
}

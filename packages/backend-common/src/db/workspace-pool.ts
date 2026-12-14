import { Client, Pool, type PoolClient, type PoolConfig, type QueryResult } from "pg"
import { currentDbScope } from "./db-scope"

const NO_WORKSPACE = ""

type ConnectCallback = (
  err: Error | undefined,
  client: PoolClient | undefined,
  done: (release?: unknown) => void
) => void

export class MissingDbScopeError extends Error {
  constructor() {
    super(
      "Checked out a workspace database connection outside any database scope: wrap the entry point in withWorkspaceScope(workspaceId, ...) or, for work that spans workspaces, withSystemScope(...)"
    )
    this.name = "MissingDbScopeError"
  }
}

export interface DbRoles {
  workspace: string
  system: string
}

export interface WorkspacePoolOptions {
  roles: DbRoles
  onMissingScope?: (error: MissingDbScopeError) => void
}

const rawQuery = Client.prototype.query as (this: PoolClient, text: string, values: unknown[]) => Promise<QueryResult>

export class WorkspacePool extends Pool {
  private readonly roles: DbRoles
  private readonly onMissingScope: ((error: MissingDbScopeError) => void) | undefined
  private readonly binding = new WeakMap<PoolClient, string>()

  constructor(config: PoolConfig, options: WorkspacePoolOptions) {
    super(config)
    this.roles = options.roles
    this.onMissingScope = options.onMissingScope
  }

  override connect(): Promise<PoolClient>
  override connect(callback: ConnectCallback): void
  override connect(callback?: ConnectCallback): Promise<PoolClient> | void {
    const checkout = this.checkout()
    if (!callback) return checkout
    checkout.then(
      (client) => callback(undefined, client, (release) => client.release(release as Error | boolean | undefined)),
      (err: Error) => callback(err, undefined, () => {})
    )
  }

  private async checkout(): Promise<PoolClient> {
    const [role, workspaceId] = this.scopeBinding()
    const client = await super.connect()
    const binding = `${role}/${workspaceId}`
    if (this.binding.get(client) === binding) return client
    try {
      await rawQuery.call(client, "SELECT set_config('role', $1, false), set_config('app.workspace_id', $2, false)", [
        role,
        workspaceId,
      ])
    } catch (error) {
      client.release(error as Error)
      throw error
    }
    this.binding.set(client, binding)
    return client
  }

  private scopeBinding(): [role: string, workspaceId: string] {
    const scope = currentDbScope()
    if (scope?.kind === "system") return [this.roles.system, NO_WORKSPACE]
    if (scope?.kind === "workspace") return [this.roles.workspace, scope.workspaceId]
    const error = new MissingDbScopeError()
    if (!this.onMissingScope) throw error
    this.onMissingScope(error)
    return [this.roles.workspace, NO_WORKSPACE]
  }
}

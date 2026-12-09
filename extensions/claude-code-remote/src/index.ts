import { hostname } from "node:os"
import { ThreaClient, readConfigFile, wireLifecycle } from "@threahq/remote-session"
import { channelActivation, launchedWithSettings, readParentCommand } from "./channel-detect"
import { ChannelServer } from "./channel-server"
import { CONFIG_PATH, loadChannelConfig } from "./config"
import { StopHookListener } from "./stop-hook-listener"

function logStderr(message: string): void {
  process.stderr.write(`[threa-channel] ${message}\n`)
}

async function openStopHooks(parentCommand: string): Promise<StopHookListener | undefined> {
  const socket = process.env.THREA_CHANNEL_HOOK_SOCKET
  const settings = process.env.THREA_CHANNEL_HOOK_SETTINGS
  if (!socket) return undefined
  if (!settings || !launchedWithSettings(parentCommand, settings)) {
    logStderr(`Claude was not launched with the stop-hook settings (${settings ?? "<unset>"}) — turns close on reply`)
    return undefined
  }
  try {
    return await StopHookListener.listen(socket, logStderr)
  } catch (error) {
    logStderr(
      `stop hook: cannot listen on ${socket} (${error instanceof Error ? error.message : String(error)}) — turns close on reply`
    )
    return undefined
  }
}

async function main(): Promise<void> {
  const result = loadChannelConfig({
    env: process.env,
    cwd: process.cwd(),
    hostname: hostname(),
    file: readConfigFile(CONFIG_PATH, logStderr),
  })
  if ("error" in result) {
    logStderr(result.error)
    process.exit(1)
  }

  const serverKey = process.env.THREA_CHANNEL_SERVER_KEY
  const parentCommand = readParentCommand(process.ppid)
  const activation = channelActivation(parentCommand, serverKey)

  const client = new ThreaClient(result.config)
  const stopHooks = activation.active ? await openStopHooks(parentCommand) : undefined
  const server = new ChannelServer(
    result.config,
    client,
    undefined,
    activation.active ? serverKey : undefined,
    undefined,
    stopHooks
  )

  await server.connectStdio()

  wireLifecycle(server, process, { logPrefix: "[threa-channel]" })

  if (!activation.active) {
    const detail =
      activation.reason === "no-server-key"
        ? `registration carries no THREA_CHANNEL_SERVER_KEY — add "env": {"THREA_CHANNEL_SERVER_KEY": "<registered server name>"} to this server's MCP registration to enable channel mode`
        : `--dangerously-load-development-channels server:${serverKey} absent from: ${parentCommand || "<unreadable>"}`
    process.stderr.write(
      `[threa-channel] parent Claude session did not load this server as a channel (${detail}) — ` +
        `serving as a plain MCP server; no scratchpad linked\n`
    )
    return
  }

  await server.start()
}

if (import.meta.main) {
  main().catch((error) => {
    process.stderr.write(`[threa-channel] fatal: ${error instanceof Error ? error.message : String(error)}\n`)
    process.exit(1)
  })
}

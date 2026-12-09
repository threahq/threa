import { BROKER_PORT, startBroker } from "./broker"

const { THREA_SANDBOX_TOKEN: token, THREA_WORKSPACE_ID: workspaceId, THREA_API_UPSTREAM: upstream } = process.env
if (!token || !workspaceId || !upstream) {
  process.stderr.write("THREA_SANDBOX_TOKEN, THREA_WORKSPACE_ID and THREA_API_UPSTREAM are required\n")
  process.exit(2)
}

startBroker({ token, workspaceId, upstream, port: BROKER_PORT }).on("listening", () => process.stdout.write("ready\n"))

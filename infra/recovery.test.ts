import { expect, test } from "bun:test"
import { createRailwayContext, project } from "railway/iac"
import recovery from "../.railway/recovery"

test("Railway renders all backup schedules on the selected volume and refuses other projects", async () => {
  const env = {
    PG_VOLUME: "fixture-data",
    PG_SERVICE: "fixture-db",
    BACKUP_SERVICE: "fixture-backup",
    SOURCE_REPO: "example/chat",
    RAILWAY_PROJECT_ID: "project",
    RAILWAY_ENVIRONMENT_ID: "environment",
  }
  const original = new Map(Object.keys(env).map((key) => [key, process.env[key]]))
  try {
    Object.assign(process.env, env)
    const render = async (projectId: string) =>
      recovery(createRailwayContext({ projectId, environmentId: "environment" }), project)
    await expect(render("wrong")).rejects.toThrow("linked Railway project")
    const graph = await render("project")
    expect(graph.variables).toEqual({ managed: false })
    expect(graph.resources).toContainEqual(
      expect.objectContaining({
        name: "fixture-db",
        volumeAttachments: {
          "fixture-data": expect.objectContaining({
            mountPath: "/var/lib/postgresql/data",
            backupSchedules: ["DAILY", "WEEKLY", "MONTHLY"],
          }),
        },
      })
    )
  } finally {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

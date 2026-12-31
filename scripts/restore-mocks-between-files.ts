import { mock } from "bun:test"

Bun.plugin({
  name: "restore-mocks-between-files",
  setup(build) {
    build.onLoad({ filter: /\.test\.ts$/ }, async ({ path, loader }) => {
      mock.restore()
      return { contents: await Bun.file(path).text(), loader }
    })
  },
})

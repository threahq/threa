import { describe, it, expect } from "vitest"
import { pagePaneAt, pagePathOf, pagePatternOf, pageTitleOf } from "./page-panes"

describe("pagePaneAt", () => {
  it("should name the pane of a workspace page, its params and trailing slash included", () => {
    expect([
      pagePaneAt("/w/ws/activity"),
      pagePaneAt("/w/ws/activity/unread/"),
      pagePaneAt("/w/ws/labels/label_1"),
    ]).toEqual(["page:activity", "page:activity/unread", "page:labels/label_1"])
  })
})

describe("page pane ids", () => {
  it("should read a page pane's path, route and title", () => {
    expect([pagePathOf("page:saved/done"), pagePatternOf("page:saved/done"), pageTitleOf("page:saved/done")]).toEqual([
      "/saved/done",
      "/saved/:tab?",
      "Saved",
    ])
  })
})

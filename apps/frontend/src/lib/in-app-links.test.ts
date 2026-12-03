import { describe, it, expect } from "vitest"
import { classifyDraftLink } from "./in-app-links"

const ORIGIN = "https://app.threa.io"

describe("classifyDraftLink", () => {
  it("classifies stream, message, and memo links at this origin", () => {
    expect(classifyDraftLink(`${ORIGIN}/w/ws_1/s/stream_1`, ORIGIN)).toEqual({
      kind: "stream",
      url: `${ORIGIN}/w/ws_1/s/stream_1`,
      workspaceId: "ws_1",
      streamId: "stream_1",
    })
    expect(classifyDraftLink(`${ORIGIN}/w/ws_1/s/stream_1?m=msg_1`, ORIGIN)).toEqual({
      kind: "message",
      url: `${ORIGIN}/w/ws_1/s/stream_1?m=msg_1`,
      workspaceId: "ws_1",
      streamId: "stream_1",
      messageId: "msg_1",
    })
    expect(classifyDraftLink(`${ORIGIN}/w/ws_1/memos/memo_1`, ORIGIN)).toEqual({
      kind: "memo",
      url: `${ORIGIN}/w/ws_1/memos/memo_1`,
      workspaceId: "ws_1",
      memoId: "memo_1",
    })
  })

  it("classifies a conversation board-panel link at this origin", () => {
    expect(classifyDraftLink(`${ORIGIN}/w/ws_1/board?panel=conv:conv_1`, ORIGIN)).toEqual({
      kind: "conversation",
      url: `${ORIGIN}/w/ws_1/board?panel=conv:conv_1`,
      workspaceId: "ws_1",
      conversationId: "conv_1",
    })
    // A message deep-link on the same conversation panel still classifies as the conversation.
    expect(classifyDraftLink(`${ORIGIN}/w/ws_1/board?panel=conv:conv_1&m=msg_9`, ORIGIN)).toMatchObject({
      kind: "conversation",
      conversationId: "conv_1",
    })
  })

  it("classifies a delegation link at this origin", () => {
    expect(classifyDraftLink(`${ORIGIN}/w/ws_1/delegations/dlg_1`, ORIGIN)).toEqual({
      kind: "delegation",
      url: `${ORIGIN}/w/ws_1/delegations/dlg_1`,
      workspaceId: "ws_1",
      delegationId: "dlg_1",
    })
    // A trailing segment isn't a delegation permalink → falls through to a web chip.
    expect(classifyDraftLink(`${ORIGIN}/w/ws_1/delegations/dlg_1/edit`, ORIGIN)).toMatchObject({
      kind: "web",
      host: "app.threa.io",
    })
  })

  it("treats a board URL without a conversation panel as a web link", () => {
    expect(classifyDraftLink(`${ORIGIN}/w/ws_1/board`, ORIGIN)).toMatchObject({ kind: "web", host: "app.threa.io" })
    expect(classifyDraftLink(`${ORIGIN}/w/ws_1/board?panel=stream:stream_1`, ORIGIN)).toMatchObject({
      kind: "web",
      host: "app.threa.io",
    })
  })

  it("treats external and same-origin non-resource URLs as web links", () => {
    expect(classifyDraftLink("https://example.com/post", ORIGIN)).toEqual({
      kind: "web",
      url: "https://example.com/post",
      host: "example.com",
    })
    // Same origin but not an in-app resource → web chip on our own host.
    expect(classifyDraftLink(`${ORIGIN}/w/ws_1/settings`, ORIGIN)).toMatchObject({ kind: "web", host: "app.threa.io" })
  })

  it("strips a www. prefix from the web host", () => {
    expect(classifyDraftLink("https://www.example.com/x", ORIGIN)).toMatchObject({ kind: "web", host: "example.com" })
  })

  it("rejects non-http(s) URLs", () => {
    expect(classifyDraftLink("mailto:a@b.com", ORIGIN)).toBeNull()
    expect(classifyDraftLink("not a url", ORIGIN)).toBeNull()
  })
})

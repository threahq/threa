import { describe, expect, test } from "bun:test"
import { callTransferReadyAckSchema, p2pPublicationSchema } from "./calls"

describe("p2pPublicationSchema", () => {
  test("should reject duplicate publication kinds", () => {
    const result = p2pPublicationSchema.safeParse({
      generation: 1,
      revision: 1,
      publications: [
        { kind: "mic", publicationId: "pub_one" },
        { kind: "mic", publicationId: "pub_two" },
      ],
    })

    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues).toEqual([
        expect.objectContaining({ path: ["publications"], message: "publications must be unique per kind" }),
      ])
    }
  })
})

describe("call transfer contracts", () => {
  test("should reject acknowledgements without exact generation identity", () => {
    const result = callTransferReadyAckSchema.safeParse({
      transferId: "callxfer_1",
      endpointId: "callep_1",
      endpointEpoch: 1,
      mediaIncarnation: "inc_1",
      membershipRevision: 2,
      trackRevision: 3,
      ownPublicationsReady: true,
      readyPublications: [],
    })

    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.issues).toEqual([expect.objectContaining({ path: ["generation"] })])
  })
})

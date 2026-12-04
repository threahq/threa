import { describe, expect, test } from "bun:test"
import { ATTACHMENT_SINGLE_REQUEST_MAX_BYTES } from "@threahq/types"
import {
  LARGE_UPLOAD_MAX_SIZE_BYTES,
  maxReservableSizeBytes,
  MULTIPART_PART_SIZE_BYTES as PART,
  MULTIPART_THRESHOLD_BYTES,
  multipartPartCount,
  multipartPartLength,
  shouldOfferMultipart,
} from "./multipart"

describe("multipart plan", () => {
  test("should split into equal parts when the size is an exact multiple", () => {
    const size = 3 * PART
    expect({
      count: multipartPartCount(size, PART),
      lengths: [1, 2, 3].map((n) => multipartPartLength(size, PART, n)),
    }).toEqual({ count: 3, lengths: [PART, PART, PART] })
  })

  test("should give the last part the remainder when the size is not a multiple", () => {
    const size = 2 * PART + 5
    expect({
      count: multipartPartCount(size, PART),
      lengths: [1, 2, 3].map((n) => multipartPartLength(size, PART, n)),
    }).toEqual({ count: 3, lengths: [PART, PART, 5] })
  })

  test("should offer multipart only when the file is over the threshold, flagged on, and not e2e", () => {
    expect({
      atThreshold: shouldOfferMultipart({ sizeBytes: MULTIPART_THRESHOLD_BYTES, e2e: false, flagOn: true }),
      oneByteOver: shouldOfferMultipart({ sizeBytes: MULTIPART_THRESHOLD_BYTES + 1, e2e: false, flagOn: true }),
      flagOff: shouldOfferMultipart({ sizeBytes: MULTIPART_THRESHOLD_BYTES + 1, e2e: false, flagOn: false }),
      e2e: shouldOfferMultipart({ sizeBytes: MULTIPART_THRESHOLD_BYTES + 1, e2e: true, flagOn: true }),
    }).toEqual({ atThreshold: false, oneByteOver: true, flagOff: false, e2e: false })
    expect(multipartPartCount(MULTIPART_THRESHOLD_BYTES + 1, PART)).toBe(3)
  })

  test("should allow the large limit only when flagged on and not e2e", () => {
    expect({
      on: maxReservableSizeBytes({ e2e: false, flagOn: true }),
      flagOff: maxReservableSizeBytes({ e2e: false, flagOn: false }),
      e2e: maxReservableSizeBytes({ e2e: true, flagOn: true }),
    }).toEqual({
      on: LARGE_UPLOAD_MAX_SIZE_BYTES,
      flagOff: ATTACHMENT_SINGLE_REQUEST_MAX_BYTES,
      e2e: ATTACHMENT_SINGLE_REQUEST_MAX_BYTES,
    })
  })
})

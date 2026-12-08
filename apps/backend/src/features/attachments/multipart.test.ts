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

  test("should offer multipart only when the file is over the threshold and not e2e", () => {
    expect({
      atThreshold: shouldOfferMultipart({ sizeBytes: MULTIPART_THRESHOLD_BYTES, e2e: false }),
      oneByteOver: shouldOfferMultipart({ sizeBytes: MULTIPART_THRESHOLD_BYTES + 1, e2e: false }),
      e2e: shouldOfferMultipart({ sizeBytes: MULTIPART_THRESHOLD_BYTES + 1, e2e: true }),
    }).toEqual({ atThreshold: false, oneByteOver: true, e2e: false })
    expect(multipartPartCount(MULTIPART_THRESHOLD_BYTES + 1, PART)).toBe(3)
  })

  test("should allow the large limit only when not e2e", () => {
    expect({
      plain: maxReservableSizeBytes({ e2e: false }),
      e2e: maxReservableSizeBytes({ e2e: true }),
    }).toEqual({ plain: LARGE_UPLOAD_MAX_SIZE_BYTES, e2e: ATTACHMENT_SINGLE_REQUEST_MAX_BYTES })
  })
})

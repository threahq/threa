import { describe, expect, test } from "bun:test"
import { renderPush } from "../render"
import { evaluatePush, foldOutcomes, type PushReport, type ReceiptCohort } from "./push"

const outcomes = (over: Partial<NonNullable<PushReport["outcomes"]>["since"]> = {}) => ({
  accepted: 0,
  rejected: 0,
  unreachable: 0,
  registrationGone: 0,
  workerFailed: 0,
  notSent: 0,
  retried: 0,
  ...over,
})

const cohort = (over: Partial<ReceiptCohort> = {}): ReceiptCohort => ({
  eligible: 0,
  confirmed: 0,
  created: 0,
  suppressed: 0,
  creationFailed: 0,
  excluded: {
    revoked: 0,
    not_accepted: 0,
    unarmed_send: 0,
    consent: 0,
    policy: 0,
    endpoint_unknown: 0,
    collapsed: 0,
    collapse_uncertain: 0,
  },
  ...over,
})

const report = (over: Partial<Omit<PushReport, "findings">> = {}): Omit<PushReport, "findings"> => ({
  outcomes: { since: outcomes(), prior: outcomes() },
  backlog: { pending: 0, retrying: 0, overdue: 0, oldestDueSec: null },
  receipts: { state: "measured", windowMs: 24 * 3_600_000, current: cohort(), baseline: cohort() },
  unavailable: [],
  ...over,
})

const receipts = (current: ReceiptCohort, baseline: ReceiptCohort = cohort()): PushReport["receipts"] => ({
  state: "measured",
  windowMs: 24 * 3_600_000,
  current,
  baseline,
})

const ids = (r: Omit<PushReport, "findings">) => evaluatePush(r).map((finding) => finding.id)

describe("evaluatePush", () => {
  test("should warn on a receipt shortfall only when the whole 95% interval is below the floor", () => {
    expect(evaluatePush(report({ receipts: receipts(cohort({ eligible: 60, confirmed: 15 })) }))).toEqual([
      {
        level: "warn",
        id: "push.receipts.shortfall",
        message:
          "push receipts: only 15/60 matured deliveries confirmed by the device (25%, 95% upper 37% < 50%); unconfirmed, not proven lost",
      },
    ])
    expect(ids(report({ receipts: receipts(cohort({ eligible: 60, confirmed: 26 })) }))).toEqual([])
  })

  test("should warn on a drop against the previous matured window only when both windows have a sample and the intervals separate", () => {
    const healthyBaseline = cohort({ eligible: 100, confirmed: 95 })
    expect(ids(report({ receipts: receipts(cohort({ eligible: 80, confirmed: 50 }), healthyBaseline) }))).toEqual([
      "push.receipts.drop",
    ])
    expect(ids(report({ receipts: receipts(cohort({ eligible: 80, confirmed: 70 }), healthyBaseline) }))).toEqual([])
    expect(
      ids(
        report({ receipts: receipts(cohort({ eligible: 80, confirmed: 50 }), cohort({ eligible: 10, confirmed: 10 })) })
      )
    ).toEqual([])
  })

  test("should warn on a provider rejection burst with a sample, and not on a handful of failures", () => {
    const burst = report({
      outcomes: {
        since: outcomes({ accepted: 30, rejected: 6, unreachable: 4 }),
        prior: outcomes({ accepted: 40 }),
      },
    })
    expect(evaluatePush(burst)).toEqual([
      {
        level: "warn",
        id: "push.transport",
        message:
          "push: 10/40 device deliveries ended in provider failure since baseline (25%: rejected 6, unreachable 4; prior 0/40)",
      },
    ])
    expect(ids(report({ outcomes: { since: outcomes({ accepted: 3, rejected: 5 }), prior: outcomes() } }))).toEqual([])
  })

  test("should say a missing schema is unavailable rather than report zeros", () => {
    const missing = report({
      outcomes: null,
      backlog: null,
      receipts: { state: "unavailable", reason: "schema not migrated" },
      unavailable: [
        { part: "outcomes", detail: "device outcomes and backlog: push_deliveries missing" },
        { part: "receipts", detail: "receipt cohorts: push_receipts or push_deliveries.sent_* missing" },
      ],
    })
    expect(ids(missing)).toEqual(["push.unavailable.outcomes", "push.unavailable.receipts"])
    expect(renderPush({ ...missing, findings: [] })).toEqual([
      "push      durable device deliveries (first-party ledger)",
      "  unavailable: device outcomes and backlog: push_deliveries missing",
      "  unavailable: receipt cohorts: push_receipts or push_deliveries.sent_* missing",
    ])
  })
})

describe("folding query rows", () => {
  test("should bucket terminal statuses by their recorded reason, not by whether an attempt preceded them", () => {
    expect(
      foldOutcomes([
        { win: "since", status: "accepted", reason: null, deliveries: "7", retried: "2" },
        { win: "since", status: "rejected", reason: "rejected", deliveries: "1", retried: "0" },
        { win: "since", status: "rejected", reason: "invalid_registration", deliveries: "1", retried: "0" },
        { win: "since", status: "failed", reason: "max_attempts", deliveries: "1", retried: "1" },
        { win: "since", status: "expired", reason: "retry_window_closed", deliveries: "2", retried: "2" },
        { win: "since", status: "expired", reason: "expired", deliveries: "3", retried: "0" },
        { win: "since", status: "failed", reason: "infrastructure", deliveries: "2", retried: "1" },
        { win: "since", status: "registration_gone", reason: null, deliveries: "4", retried: "0" },
        { win: "prior", status: "suppressed", reason: "prefs", deliveries: "5", retried: "0" },
      ])
    ).toEqual({
      since: outcomes({
        accepted: 7,
        rejected: 2,
        unreachable: 3,
        registrationGone: 4,
        workerFailed: 2,
        notSent: 3,
        retried: 6,
      }),
      prior: outcomes({ notSent: 5 }),
    })
  })
})

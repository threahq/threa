import { describe, it, expect } from "bun:test"
import { HttpError } from "./errors"
import { z } from "zod"
import { optionalQueryString, rawBodySchema, validateRequest } from "./validation"

const schema = z.object({
  name: z.string().min(1),
  age: z.number().int(),
})

describe("validateRequest", () => {
  it("throws an HttpError carrying status 400, code, and flattened field errors", () => {
    let thrown: unknown
    try {
      validateRequest(schema, { name: "", age: "old" })
    } catch (err) {
      thrown = err
    }

    expect(thrown).toBeInstanceOf(HttpError)
    const err = thrown as HttpError
    expect({ message: err.message, status: err.status, code: err.code, details: err.details }).toEqual({
      message: "Validation failed",
      status: 400,
      code: "VALIDATION_ERROR",
      details: {
        name: ["Too small: expected string to have >=1 characters"],
        age: ["Invalid input: expected number, received string"],
      },
    })
  })
})

describe("request input helpers", () => {
  it("keep a string query value, drop anything else, and read a non-Buffer raw body as empty", () => {
    const raw = Buffer.from("payload")

    expect({
      queryString: optionalQueryString.parse("abc"),
      queryEmpty: optionalQueryString.parse(""),
      queryAbsent: optionalQueryString.parse(undefined),
      queryRepeated: optionalQueryString.parse(["a", "b"]),
      rawBuffer: rawBodySchema.parse(raw) === raw,
      rawParsedJson: rawBodySchema.parse({ a: 1 }).length,
      rawAbsent: rawBodySchema.parse(undefined).length,
    }).toEqual({
      queryString: "abc",
      queryEmpty: "",
      queryAbsent: undefined,
      queryRepeated: undefined,
      rawBuffer: true,
      rawParsedJson: 0,
      rawAbsent: 0,
    })
  })
})

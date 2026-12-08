const WORD_ALTERNATIVE = /^[a-z']+(?: [a-z']+)*$/
const KEY_VALUE_SUFFIX = /^(?:\\b)?(?:\\s[*+]?|\s)*(?:\[[:=]+\]|[:=])/
const GROUP_QUANTIFIER = /^(?:s\?|\?|\\\?|\\\?\?)*/
const WORD_EDGE_BEFORE = /(?:^|\^|\\b|\\s[*+]?|\s)$/
const WORD_EDGE_AFTER = /^(?:$|\$|\\b|\\s|\s|\.)/
const CALL_SUFFIX = /^(?:\\s[*+]?|\s)*\\\(/

function closingParen(source, open) {
  let depth = 0
  let inClass = false
  for (let index = open; index < source.length; index++) {
    const char = source[index]
    if (char === "\\") {
      index++
    } else if (inClass) {
      if (char === "]") inClass = false
    } else if (char === "[") {
      inClass = true
    } else if (char === "(") {
      depth++
    } else if (char === ")") {
      depth--
      if (depth === 0) return index
    }
  }
  return -1
}

function splitAlternatives(body) {
  const alternatives = []
  let depth = 0
  let inClass = false
  let start = 0
  for (let index = 0; index < body.length; index++) {
    const char = body[index]
    if (char === "\\") {
      index++
    } else if (inClass) {
      if (char === "]") inClass = false
    } else if (char === "[") {
      inClass = true
    } else if (char === "(") {
      depth++
    } else if (char === ")") {
      depth--
    } else if (char === "|" && depth === 0) {
      alternatives.push(body.slice(start, index))
      start = index + 1
    }
  }
  alternatives.push(body.slice(start))
  return alternatives
}

function asWords(alternative) {
  return alternative
    .replace(/\\s[*+]?| [*+]/g, " ")
    .replace(/([A-Za-z])\?/g, "$1")
    .trim()
}

function isNaturalLanguageWord(alternative) {
  const words = asWords(alternative)
  return words.replace(/ /g, "").length >= 3 && WORD_ALTERNATIVE.test(words)
}

function groupBodyStart(source, open) {
  if (source[open + 1] !== "?") return open + 1
  if (source[open + 2] === ":") return open + 3
  if (source[open + 2] === "<" && source[open + 3] !== "=" && source[open + 3] !== "!") {
    const close = source.indexOf(">", open)
    return close === -1 ? -1 : close + 1
  }
  return -1
}

function naturalLanguageAlternation(source, flags) {
  let inClass = false
  for (let open = 0; open < source.length; open++) {
    const char = source[open]
    if (char === "\\") {
      open++
      continue
    }
    if (inClass) {
      if (char === "]") inClass = false
      continue
    }
    if (char === "[") inClass = true
    if (char !== "(") continue
    const bodyStart = groupBodyStart(source, open)
    const close = closingParen(source, open)
    if (bodyStart === -1 || close === -1) continue
    const words = splitAlternatives(source.slice(bodyStart, close)).filter((alternative) =>
      isNaturalLanguageWord(flags.includes("i") ? alternative.toLowerCase() : alternative)
    )
    if (words.length < 2) continue
    const rest = source.slice(close + 1)
    const after = rest.slice(rest.match(GROUP_QUANTIFIER)[0].length)
    const before = source.slice(0, open)
    const boundedBefore = before.endsWith("\\b")
    const boundedAfter = after.startsWith("\\b")
    if (!boundedBefore && !boundedAfter) continue
    if (!WORD_EDGE_BEFORE.test(before) || !WORD_EDGE_AFTER.test(after)) continue
    if (KEY_VALUE_SUFFIX.test(after) || CALL_SUFFIX.test(after)) continue
    return source.slice(open, close + 1)
  }
  return null
}

function staticString(node) {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked
  return null
}

export default {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow regexes that decide behavior from an alternation of natural-language words (INV-54)",
    },
    schema: [],
    messages: {
      naturalLanguage:
        "{{ group }} matches natural-language words, which works in one language only (INV-54). Route the decision to a model (generateDecisions or createAI).",
    },
  },
  create(context) {
    function check(node, source, flags) {
      if (typeof source !== "string") return
      const group = naturalLanguageAlternation(source, typeof flags === "string" ? flags : "")
      if (group) context.report({ node, messageId: "naturalLanguage", data: { group } })
    }

    function checkConstructor(node) {
      if (node.callee.type !== "Identifier" || node.callee.name !== "RegExp") return
      check(node, staticString(node.arguments[0]), staticString(node.arguments[1]))
    }

    return {
      Literal(node) {
        if (node.regex) check(node, node.regex.pattern, node.regex.flags)
      },
      NewExpression: checkConstructor,
      CallExpression: checkConstructor,
    }
  },
}

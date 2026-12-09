const DEPRECATED_TAG = /(?<![\w.@-])@deprecated\b/

export default {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow @deprecated tags: rename every caller and delete the old name instead (INV-49)",
    },
    schema: [],
    messages: {
      deprecated:
        "Do not mark code @deprecated (INV-49): move every caller to the replacement and delete the old name in the same change.",
    },
  },
  create(context) {
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (DEPRECATED_TAG.test(comment.value)) context.report({ loc: comment.loc, messageId: "deprecated" })
        }
      },
    }
  },
}

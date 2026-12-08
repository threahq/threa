import tsParser from "@typescript-eslint/parser"
import tsPlugin from "@typescript-eslint/eslint-plugin"
import { backendPackageLintConfig } from "../../eslint/threa-plugin.js"

export default backendPackageLintConfig({ packageDir: "packages/memory", parser: tsParser, tsPlugin })

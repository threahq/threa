import { copyFileSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { stringFlag, UsageError, type CommandContext, type CommandSpec } from "../output"

// From a checkout this file sits in packages/cli/src/commands and the skills in
// the repo's .agents/skills; the published build copies them beside cli.js.
const here = dirname(fileURLToPath(import.meta.url))

function skillSource(skill: string): string {
  return import.meta.url.endsWith(".ts")
    ? resolve(here, "../../../..", ".agents/skills", skill, "SKILL.md")
    : join(here, "skills", skill, "SKILL.md")
}

/** `<bin> skill install|print` for the agent skill that teaches `bin`. */
export function createSkillCommand<C = CommandContext>(skill: string, bin: string): CommandSpec<C> {
  const source = skillSource(skill)
  return {
    name: "skill",
    usage: `${bin} skill install [--target dir] | ${bin} skill print`,
    summary: `Install the ${skill} agent skill into ~/.claude/skills, or print it`,
    help:
      `${bin} skill install [flags]\n` +
      `${bin} skill print\n\n` +
      `install copies the ${skill} skill (how an agent uses this CLI well) into the global Claude Code\n` +
      "skills directory so every session on this machine can load it, in any project.\n" +
      "print writes the skill markdown to stdout — pipe it wherever a skills directory is not the target.\n\n" +
      "Flags:\n" +
      "  --target dir   install: destination skills directory (default ~/.claude/skills)\n" +
      "  --help         show this help",
    options: {
      target: { type: "string" },
    },
    run: async (_ctx, positionals, values) => {
      const sub = positionals[0]
      if (sub !== "install" && sub !== "print") {
        throw new UsageError(`skill supports two subcommands: install, print (got "${sub ?? ""}")`)
      }
      if (!existsSync(source)) {
        throw new UsageError(`Skill source not found at ${source}. Reinstall @threahq/cli.`)
      }
      if (sub === "print") {
        return { skill, source, content: readFileSync(source, "utf8") }
      }
      const targetRoot = stringFlag(values, "target") ?? join(homedir(), ".claude", "skills")
      const destination = join(targetRoot, skill, "SKILL.md")
      mkdirSync(dirname(destination), { recursive: true })
      copyFileSync(source, destination)
      return { installed: true, skill, source, destination }
    },
    render: (payload) => {
      const p = payload as { destination?: string; content?: string }
      if (typeof p.content === "string") return p.content
      return `installed ${skill} → ${p.destination ?? "?"}\nRe-run after updating the CLI to refresh it.`
    },
    noConfig: true,
  }
}

export const skillCommand = createSkillCommand("threa-cli", "threa")

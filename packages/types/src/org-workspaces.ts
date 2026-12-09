import { z } from "zod"
import { WORKSPACE_TIER_VALUES } from "./constants"
import { WORKSPACE_ROLE_SLUGS } from "./workspace-permissions"

const orgWorkspacePersonSchema = z
  .object({
    name: z.string().min(1),
    email: z
      .email()
      .transform((email) => email.toLowerCase())
      .nullable(),
    externalIdentity: z
      .object({
        provider: z.string().min(1),
        externalTeamId: z.string().min(1),
        externalUserId: z.string().min(1),
      })
      .strict()
      .nullable(),
  })
  .strict()
  .refine((person) => person.email !== null || person.externalIdentity !== null, {
    message: "A person needs an email or an external identity",
  })

export const orgWorkspaceEnsureSchema = z
  .object({
    workspaceId: z.string().min(1),
    name: z.string().min(1),
    slug: z.string().min(1),
    tier: z.enum(WORKSPACE_TIER_VALUES),
    people: z.array(orgWorkspacePersonSchema),
  })
  .strict()
export type OrgWorkspaceEnsureRequest = z.infer<typeof orgWorkspaceEnsureSchema>
export type OrgWorkspacePerson = OrgWorkspaceEnsureRequest["people"][number]

export const orgWorkspaceClaimSchema = z
  .object({
    workspaceId: z.string().min(1),
    workosUserId: z.string().min(1),
    email: z.email(),
    name: z.string().min(1),
    role: z.enum([WORKSPACE_ROLE_SLUGS.OWNER, WORKSPACE_ROLE_SLUGS.MEMBER]),
  })
  .strict()
export type OrgWorkspaceClaimRequest = z.infer<typeof orgWorkspaceClaimSchema>

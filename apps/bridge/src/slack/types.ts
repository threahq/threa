import { z } from "zod"

/**
 * The Web API response fields the bridge reads, per /reference/methods/<method>. Loose objects: a field Slack adds or
 * the bridge does not read passes through untouched, so a message keeps its blocks and attachments for the translator.
 */

const pageMetadata = z.looseObject({ next_cursor: z.string().optional() }).optional()

export const slackUserSchema = z.looseObject({
  id: z.string(),
  team_id: z.string(),
  name: z.string(),
  real_name: z.string().optional(),
  deleted: z.boolean().optional(),
  is_bot: z.boolean().optional(),
  is_restricted: z.boolean().optional(),
  is_ultra_restricted: z.boolean().optional(),
  tz: z.string().nullable().optional(),
  locale: z.string().optional(),
  /** Seconds since the epoch of the profile's last change. */
  updated: z.number(),
  profile: z.looseObject({ display_name: z.string().optional(), real_name: z.string().optional() }).optional(),
  /** Present for an Enterprise Grid user: the organization they belong to (/reference/objects/user-object). */
  enterprise_user: z.looseObject({ enterprise_id: z.string() }).optional(),
})
export type SlackUser = z.infer<typeof slackUserSchema>

export const slackConversationSchema = z.looseObject({
  id: z.string(),
  name: z.string().optional(),
  is_channel: z.boolean().optional(),
  is_group: z.boolean().optional(),
  is_private: z.boolean().optional(),
  is_ext_shared: z.boolean().optional(),
  is_archived: z.boolean().optional(),
})
export type SlackConversation = z.infer<typeof slackConversationSchema>

export const slackMessageSchema = z.looseObject({
  type: z.string(),
  ts: z.string(),
  user: z.string().optional(),
  text: z.string().optional(),
  subtype: z.string().optional(),
  bot_id: z.string().optional(),
  thread_ts: z.string().optional(),
  latest_reply: z.string().optional(),
  edited: z.looseObject({ user: z.string().optional(), ts: z.string() }).optional(),
})
export type SlackMessage = z.infer<typeof slackMessageSchema>

export const slackResponseSchemas = {
  "auth.test": z.looseObject({
    /** The team's URL, `https://<team>.slack.com/`: the base of every permalink. */
    url: z.string(),
    team_id: z.string(),
    user_id: z.string(),
    enterprise_id: z.string().nullable().optional(),
  }),
  "oauth.v2.access": z.looseObject({
    authed_user: z.looseObject({ id: z.string(), scope: z.string(), access_token: z.string() }),
    team: z.looseObject({ id: z.string() }).nullable(),
    enterprise: z.looseObject({ id: z.string() }).nullable(),
  }),
  "users.info": z.looseObject({ user: slackUserSchema }),
  "users.list": z.looseObject({ members: z.array(slackUserSchema), response_metadata: pageMetadata }),
  "users.conversations": z.looseObject({
    channels: z.array(slackConversationSchema),
    response_metadata: pageMetadata,
  }),
  "conversations.info": z.looseObject({ channel: slackConversationSchema }),
  "conversations.history": z.looseObject({ messages: z.array(slackMessageSchema), response_metadata: pageMetadata }),
  "conversations.replies": z.looseObject({ messages: z.array(slackMessageSchema), response_metadata: pageMetadata }),
  "conversations.members": z.looseObject({ members: z.array(z.string()), response_metadata: pageMetadata }),
  /** /reference/methods/apps.connections.open: a single-use `wss://` URL for one Socket Mode connection. */
  "apps.connections.open": z.looseObject({ url: z.string() }),
} as const

export type SlackMethod = keyof typeof slackResponseSchemas
export type SlackResponse<M extends SlackMethod> = z.infer<(typeof slackResponseSchemas)[M]>

/** One page of a cursor-paginated method; `nextCursor` is null on the last page (/apis/web-api/pagination). */
export interface SlackPage<T> {
  items: T[]
  nextCursor: string | null
}

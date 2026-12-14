# Threa Public API changelog

Generated from the version-change modules. Do not edit by hand.

## 2026-12-14

A key missing a scope an operation needs gets `403` with code `INSUFFICIENT_SCOPE`, `details.requiredScopes` listing the scopes the operation needs, and a `WWW-Authenticate: Bearer error="insufficient_scope", scope="..."` header, so a caller can tell a wrong id from a key that cannot do this and ask for the right scope. Pins before this version keep getting `404 NOT_FOUND` for a missing scope.

## 2026-12-06

Memos gain the `action_item` knowledge type: work a named person still owes. A memo's `knowledgeType` can now be `action_item`, and memos carry `ownerUserId`, the user who owes the work, and `dueAt`, both null unless an action item names them. `searchMemos` accepts `action_item` as a `knowledgeType` filter and an `ownerUserId` filter. Pins before this version see `context` instead of `action_item`, get neither field, and have an `ownerUserId` filter ignored like any field the request does not know.

Affected operations: getMemo, recallMemos, searchMemos

## 2026-10-29

Docs can be top-level, with no host stream: such a doc's `hostStreamId` is null. `createDoc` without `streamId` creates one, with an optional `visibility`, and `moveDoc` with a null `toStreamId` lifts a doc to the top level. Pins before this version never see a top-level doc in `listDocs`.

Affected operations: createDoc, getDoc, listDocs, moveDoc

## 2026-10-04

Streams gain the `guest_public` visibility: readable by guests, who cannot browse `public` channels. A stream's `visibility`, and a `private` shared-message slot's `sourceVisibility`, can now be `guest_public`. Pins before this version see `public` there instead.

Affected operations: archiveStream, completeBotInvocation, findMessagesByMetadata, getStream, listConversationMessages, listMessages, listStreams, searchMessages, sendMessage, unarchiveStream, updateMessage, updateStream

## 2026-10-01

A workspace can list people who have not claimed an account yet. Such a user may have no `email`, so `email` is optional on users. Pins before this version never see a user without an email.

Affected operations: listUsers

## 2026-08-21

Shared-message and quote references pin a source revision and optional span. `slots` keys carry the reference (`shared:<messageId>[@<version>[:<from>-<to>]]`), `ok` slots gain `version`, `currentRevision` and `range`, and `content` is the revision the reference names rather than the source as it now reads. Pins before this version still get one `shared:<messageId>` key per source, the whole-message slot at the highest version, without the pin fields; a reference to a span of a message is omitted for those pins, since that shape cannot say it is a fragment.

Affected operations: completeBotInvocation, findMessagesByMetadata, listConversationMessages, listMessages, searchMessages, sendMessage, updateMessage

## 2026-07-24

Message responses now include a top-level `slots` map hydrating cross-stream shared-message pointers (keyed `shared:<messageId>`, markdown content only). Pins before this version have the map stripped.

Affected operations: completeBotInvocation, findMessagesByMetadata, listConversationMessages, listMessages, searchMessages, sendMessage, updateMessage

## 2026-07-22

Threads can now anchor on cards: stream `parentMessageId` became `anchorId`, and current-version delegation completions put results directly in the card thread while 2026-07-12 retains its synthetic message anchor.

Affected operations: completeDelegation, getStream, listStreams, updateStream

## 2026-07-12

Initial versioned API.

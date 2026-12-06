---
title: How Threa remembers
summary: What Threa saves from conversations, when it saves it, who can see it, and how a memo moves from active to archived or superseded.
section: memory
order: 1
---

# How Threa remembers

Threa reads conversations after they settle and saves the lasting parts as memos, so decisions and findings don't stay buried in old messages. You can browse them on the [Memory](app:memory) page.

Memos are a summary on top of your messages, not the only record. Every message stays searchable whether or not it became a memo, and Ariadne can search for and find an earlier conversation even when nothing from it was saved.

What a memo adds is focus. As a workspace grows, the few messages that settled something get buried in the past under thousands that came after, and the older they get, the harder they are to find. A decision is often spread across a long back-and-forth: the question, a few options, a correction, the final call. A memo puts the outcome and its reasons into one entry that makes sense on its own, so a search finds it more reliably than the scattered messages, and nobody has to piece the conversation back together each time.

## What gets saved

Threa groups related messages into conversations and looks at each one as a whole. It saves a memo only when the participants produced something worth recalling later. Each memo has one of six knowledge types:

- Decision: a choice the participants made, with the reasons for it.
- Procedure: a sequence they worked out that reliably gets something done, such as a setup, a fix or a process.
- Learning: something they discovered or confirmed themselves, for example through debugging or an experiment.
- Reference: a stable fact they pinned down, such as an id, a value, a name or a location.
- Action item: work someone took on or was asked to do, with who owes it, what it is and the due date if one was set. Each one is its own memo.
- Context: lasting background on why something is the way it is.

When the conversation makes it clear, an action item names the person who owes it and its due date, and the memory page shows both on the memo. They are a suggestion read from the messages, not an assignment. Nobody is named when it is unclear who took the work on. An action item that names you also appears on the **Suggested** tab of your [Saved](/guide/saved-and-reminders) page.

An action item has no done checkbox. When later messages in the same stream show the work was done or dropped, the action item is retired and nothing replaces it. This works whether those messages continue the original conversation or start a new one, such as a short "that's sent" a few days later. When they show it was handed to someone else, a new action item for the new owner replaces it. A new conversation is checked against the stream's 20 newest open action items, so in a stream with more than that, an older one is retired only by messages that continue its own conversation.

Passing status ("it's broken right now"), reactions to news, plans for the evening and conversations that were only chat usually produce nothing. One conversation can produce up to five memos. A memo has a title, an abstract, key points, tags and links back to the messages it came from.

## When it happens

Saving is not immediate. A single message on its own waits until it is at least 10 minutes old, so replies have time to arrive. A conversation that is still going waits until it has been quiet for 30 minutes. One that has been resolved or has stalled is picked up on the next pass.

Afterwards the stream shows a line that reads "Saved to memory:" followed by the memo titles. Select a title to preview the memo without leaving the conversation.

If someone edits a message in a conversation, Threa looks at that conversation again. If someone deletes a message that a memo cites, a memo with no surviving source message is archived, and one that still has other sources is marked superseded.

## Who can see a memo

- Memos from a private scratchpad or an [aside](/guide/asides) are labelled **About you** and are visible only to you.
- Memos from channels, public scratchpads and direct messages are visible to the people who can open the conversation they came from.
- Encrypted conversations produce no memos.

Agents can save memos too. Those show a badge, either "AI-captured" or "Captured by" followed by the agent's name. See [Using memory in chat](/guide/memory-in-conversations).

## Memo states

- Active: shown by default on the Memory page.
- Archived: set aside but kept. You can restore it from the Memory page.
- Superseded: replaced by a newer memo, or retired because one of its source messages was deleted or, for an action item, because the work was done or dropped. When there is a replacement, the older memo links to it with "Replaced by a newer memo".

Whether a conversation is saved at all is set by **Automatic memory**. See [Turning automatic memory off](/guide/automatic-memory-toggle).

---
title: Conversations and topics
summary: How Threa groups messages into conversations, what statuses mean, and how to rename, split, move, hide or resolve a topic.
section: conversations
order: 9
---

# Conversations and topics

A busy channel or DM holds several discussions at once. Threa reads the messages and groups them into conversations, also called topics, each with a title. Conversations are what the [board](/guide/board) shows as cards. A conversation always stays inside one root stream, so it never mixes messages from two channels.

## Statuses

Every conversation is active, stalled or resolved.

- A conversation with no new activity for 24 hours goes from active to stalled.
- A conversation with no activity for 7 days becomes resolved.
- You can mark one resolved yourself and reopen it later.

New activity in a stalled or automatically resolved conversation makes it active again. A conversation you resolved yourself stays resolved until you reopen it.

A resolved conversation shows a check mark and a muted title, on its board card and in its panel. Stalled has no marker of its own.

## The conversation menu

Each board card and conversation panel has a **Conversation actions** menu (the three dots). Items that don't apply are left out. In scratchpads there is no **Split with AI…**, and the first item reads **Rename scratchpad…**.

- **Rename topic…** opens a dialog with a "Topic name" field. Save it with **Save**.
- **Regenerate title** asks Threa for a new title. It shows only when the current title was set by a person or predates automatic titles.
- **Mark resolved** or **Reopen**.
- **Copy link**.
- **Split with AI…** asks the model to regroup the conversation into smaller topics. It lists the proposed groups, and nothing changes until you press **Split into N conversations**. The first group keeps this conversation's title and the rest become new conversations. If the model finds the conversation focused, the dialog says "This conversation looks focused — no split suggested." and you close it. **Try again** appears only when the analysis fails.
- **Open an aside**, in streams that support asides. Not in encrypted or archived streams. See [Asides](/guide/asides).
- **Hide from board** or **Unhide from board**.

## Moving messages between topics

Grouping is automatic, and you can correct it from a message's menu.

- **Move to sub-topic…** re-files the message into another conversation under the same root.
- **New sub-topic** opens a thread under the message and creates a child conversation for it. It appears on board cards and in the conversation panel, and only for a message with no thread yet. See [Threads](/guide/threads).
- **Move to conversation…** and **Move messages to conversation…** appear in Timeline view while the Conversations panel is open. The second one works on several selected messages, which you can move to another conversation or split into a new one.
- **Reply in conversation** files your next send into that conversation, and **Show in conversation** opens the message's conversation in the side panel.

## Messages that are still settling

When Threa is unsure where a new message belongs, it places the message provisionally. The row is dimmed, and its menu leads with two items:

- **Keep here** confirms the placement.
- **Not this topic…** opens the picker to choose another topic.

A provisional placement also settles when you react to or save the message, and it settles by itself once it has been provisional for about 30 minutes.

## The Conversations panel

In channels and DMs on desktop, the **Conversations** button in the stream header opens and closes the panel. On mobile, **Conversations** is in the stream actions sheet. While the panel is open, the timeline marks each conversation with a coloured dot.

- The panel lists every conversation in the stream with its message count. Recent ones are listed one by one, and older ones are folded under their month. A month opens by itself when you scroll into it. A month you close stays closed while it is on screen.
- When a stream has more than a few conversations, a **Find a conversation** box narrows the list by title, ignoring case and accents. Escape clears it.
- Click a conversation to focus it and go to its first message. If that message is further back, the row shows progress while it loads. If it can't be reached, the row says so, and clicking it again tries again.
- With a conversation focused, **Previous part** and **Next part** step through each stretch of the stream where it was discussed.
- Beside the list, the **Stream map** shows the whole stream by day, coloured by conversation. Hover or drag along it to preview a day or a message, and click to go there. With the keyboard, use the arrow keys, Page Up, Page Down, Home and End.
- A conversation with messages you haven't read shows how many are new, and an @ when one mentions you. The map marks the same messages. Only messages the timeline has already loaded are counted, so scrolling further back can add to them.
- The arrow at the top folds the panel into a small pill. Tap the pill to open it again.
- On desktop, hover a message and use the **Correct conversation** button beside it. It opens a picker headed "This message belongs to…", with a **New conversation** option. On touch, use **Move to conversation…** from the message menu.

Before any conversation is detected, the panel says "No conversations detected yet".

In Board view the panel works the same way, with a few differences. Clicking a conversation scrolls to its card, or says "Not on the Board" when it has none. The map shows the Board's cards by day, without new or mention marks, and there is no stepping through parts.

## Timeline and Board

A channel or DM can be shown two ways: **Timeline**, the messages in order, or **Board**, its conversations as [board](/guide/board) cards. On desktop, switch with the **Timeline** and **Board** control in the stream header. In a narrow pane it moves into the stream actions menu. On mobile, tap the stream title and pick **Timeline** or **Board** at the top of the sheet. While a stream is shown as Board, a small "Board" tag sits beside its title.

- Each pane keeps its own view, and the choice is kept in the page address, so a reload keeps it. Switching back to Timeline returns you to where you were reading.
- A link to a message always opens the Timeline.
- The composer stays at the bottom in Board view. A message you send there goes into the stream's timeline and reaches a card once Threa files it into a conversation. A notice says "Sent to the timeline" with a **View in Timeline** link.
- Search and **Move messages…** need the Timeline, so they are hidden in Board view. The Conversations panel is still there.

The **Settle** keyboard shortcut (E) is a different feature. It acts on an Inbox row or the open stream, and it does not change a conversation's status. See [Keyboard shortcuts](/guide/keyboard-shortcuts).

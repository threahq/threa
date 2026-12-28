---
title: The board
summary: The cross-stream feed of conversations, with lenses, filters, saved views, hiding and a home setting.
section: conversations
order: 10
---

# The board

The [board](app:board) is one feed of the conversations from all your streams, with the most recent activity first. Each conversation is a card with its recent messages and a reply box, so you can catch up and answer without opening each channel. For how conversations are formed, see [Conversations and topics](/guide/conversations-and-topics).

Open it from the **Board** link in the sidebar's Quick links, or run **View Board** from the [quick switcher](/guide/quick-switcher-and-command-palette). The link returns you to the lens and filters you last used, and shows how many streams have unread messages. The views and filters described below sit in the board's header.

## The feed

Cards are grouped under Today, Yesterday, Earlier this week, This month and Older. A card has these controls:

- **Expand conversation** and **Collapse conversation** change how much of the card is shown.
- **Open conversation** opens the whole conversation in the side panel.
- The **Conversation actions** menu has **Rename topic…** (a scratchpad's own conversation shows **Rename scratchpad…**), **Regenerate title** when the title was set by hand or predates automatic titles, **Mark resolved** or **Reopen**, **Copy link**, **Split with AI…**, **Open an aside** where the stream allows one, and **Hide from board**. Split is not offered for scratchpads.
- The reply box ("Write a reply…") files your message into that conversation.

New activity joins above the card you are reading, and that card stays where it is on your screen. A button such as "3 new" appears at the top while there is something new further up. Click it to go there, or scroll up yourself; the number goes down as the cards come into view. A card that gets a new message while it is on your screen stays put and shows the message.

The board remembers your place. When you open a stream, switch to **Timeline** or restart Threa and then come back, you land on the card you were reading, with everything that arrived meanwhile above it. Each lens, view and set of filters has its own place, and so does each stream's Board view. If the card has moved up because of new activity, or is gone, you land on the one next to it.

Older conversations load by themselves as you scroll down. If they can't be loaded, choose **Retry** at the end of the feed. When filters match very little, the search for more pauses after a while; choose **Load more** to continue.

The round **New post** button at the bottom right opens a composer where you pick the stream to post in, or start a new scratchpad.

## Lenses

A lens is a base view. Open one from the **Lenses** list in the view menu beside the "Board" title. Its choice is kept in the page address as `board?lens=`.

- **All** shows everything, newest activity first.
- **Mine** shows conversations you are in or mentioned in.

## Filters

Two controls in the board's header narrow the feed. **Unread** is a toggle that also shows how many streams have unread messages. The filter icon opens the **Filter** menu, which holds the other filters below, and shows how many are on. In the pickers, a row can be included, or excluded with its ban icon.

- **Streams** picks individual channels, DMs and scratchpads, with a search box. Each list holds up to 50 streams.
- **Type** picks Channels, DMs, Scratchpads or System.
- **Labels** picks from your own [labels](/guide/labels). It appears once you have a label.
- **Unread** shows only conversations in streams that have unread messages for you. A channel counts as unread when only one of its threads is. Streams you have muted are left out. A card you have read stays in the view until you leave it or press **Clear from unread** on the card. When other filters or the Mine lens leave out some of those streams, the toggle shows both numbers: "Unread 1/3" means one of your three unread streams is in the view. If they leave out all of them, the page says so, and **Clear filters** shows them while Unread stays on.
- **Archived** adds conversations from archived streams, which are hidden by default.
- **With drafts** shows only conversations where you have a draft.

The bell icon on a row in the Streams picker mutes that stream from the board. A muted stream stays off the board unless you name it in the Streams filter. This is separate from [notification levels](/guide/notification-levels).

Stream, type and label filters you pick yourself are named on a line under the header, each removable on its own. The line scrolls sideways when they don't all fit, and an excluded item is struck through after "not". When the filters match a saved view, the line is hidden and the view menu shows the view's name instead. **Clear**, at the end of the line and at the bottom of the Filter menu, goes back to showing everything. To keep your filters, choose **Save current filters as a view** in the view menu.

## Saved views

**Save view** asks for a name ("View name") and stores the lens together with the stream, type and label filters, included and excluded. Unread, Archived and With drafts are not stored. Saved views are listed under **Views** in the view menu, and a view is highlighted while the current filters match it. Each view has an actions menu with **Set as board home**, **Rename** and **Delete**.

## Hiding a conversation

**Hide from board** in a conversation's menu removes the card from your board only. The conversation comes back by itself when it gets new activity. To bring it back sooner, open it from search, Saved or a link and choose **Unhide from board**.

## Board home

Opening the board with no lens or view lands on your board home, which starts as the **All** lens. Change it by choosing **Set as board home** from a lens or view menu, or with **Default view** on the [Sidebar & board](app:settings/inbox) settings page. Either a lens or one of your saved views can be the home. If the saved view is deleted, the board falls back to the lens.

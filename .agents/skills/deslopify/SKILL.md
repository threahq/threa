---
name: deslopify
description: Rewrite or audit user-facing copy (marketing pages, docs, headings, UI microcopy, READMEs, PR descriptions) to remove AI-slop and salesy tone while preserving the writer's voice. Use when asked to "deslopify", "deslop", "remove the AI slop", "make this less salesy/less AI-sounding", "make the copy plainer", or detect whether copy contains slop patterns.
---

# Deslopify

Turn copy that reads as generated or salesy into plain, understated, factual prose. Keep the writer's meaning, voice and technical accuracy. Developers are the main audience: API docs, CLI help and engineering pages lean terse and literal. Not for code identifiers, log lines or internal comments.

## Modes

- **Edit (default):** the minimum effective edit. Return the full revision for pasted text; for file edits, report only material changes.
- **Detect:** when asked to audit or judge copy, name each pattern, quote the line, suggest the fix in a few words, then stop. No score, no rewrite, no guess about whether AI wrote it.

## Hard rules

- **Never add claims.** No invented benefits, features, numbers, opinions or sources to fill the hole a cut cliché left. A line that only carried hype can go.
- **Stay honest.** Describe the current mechanic. When copy claims something the product doesn't do yet, flag it and propose the corrected claim instead of rewording it.
- **No competitor names**, even when one motivated the product. Describe the gap.
- **Keep technical accuracy**: endpoint names, types, numbers and behavior stay unchanged. Code blocks and identifiers are untouched.
- **Be conservative.** Change a sentence only if it carries a tell, reads as marketing, repeats itself or is hard to follow. Clean copy stays as written, rough edges and cadence included.

## Presentation tells

Slop is also markup. Hunt these in the source, not the prose:

- **Formulaic accent highlights:** one `<span class="accent">` word in every heading. Keep the accent for the hero and, at most, the closing CTA; body headings stand in plain ink. The brand color still carries the page through eyebrows, labels, links and rules. `grep -rn 'class="accent"'`.
- **Bold-first bullets:** a whole list of `**phrase** —` bullets. `grep -rn '^[[:space:]]*[-*] \*\*'`.
- **Decorative formatting:** emoji headings, scattered bold, headings over tiny sections, bullets that read better as two sentences.
- **Em dashes**, including in `<title>`s and alt text. Restructure with a period, comma, colon or parentheses. `grep -rn '—'`.

## Prose tells

Two-sentence "Thing. Why-thing." headlines; "X, not Y" flourishes (a factual "returns 404, not 403" is fine); triples and negative lists ("Not X. Not Y. Z."); cutesy self-aware headlines; clichés and filler ("seamless", "powerful", "under the hood", "out of the box", "unlock", "and more"); hype adverbs ("simply", "actually", "truly"); throat-clearing openers ("Here's the thing:", "It turns out"); self-posed rhetorical questions; "serves as" for "is"; false agency that hides the actor (deliberate personification as voice is fine); listicles in prose ("The first… The second…"); vague attribution ("experts agree"); invented concept labels; faux-insight setups ("what nobody tells you"); dramatic colon reveals; decorative "highlighting/underscoring" clauses; importance puffery; synonym cycling; mechanical rhythm; fake-profound or recap endings.

## Process

1. Read all copy in scope (list files first for sweeps). Identify the point and the voice before changing anything.
2. Scan for each tell, reading for structure as well as words.
3. Edit one tell at a time, or report findings in detect mode.
4. Re-run the three greps above.
5. Final read: the writer would recognize the voice, it sounds natural read aloud, and every flagged claim that may be false or unsourced is called out rather than reworded.

## Examples (public site)

- `Build on the same workspace Threa reads.` → `Threa's public API.`
- `Every endpoint, all 26.` → `API reference.`
- `It opens a prefilled issue — no black hole.` → `It opens a prefilled issue on the public repo for you to review and submit.`
- `The stack we deploy is the stack you run. Nothing held back.` → `Fork it and run your own build. It's the same code we ship.`
- `messages and memos are sealed end-to-end (rolling out now)` → (a factual fix) `turn on end-to-end encryption for sensitive conversations; those hold ciphertext and produce no memos.`

## Credits

The tell catalog incorporates ideas from Stephen Turner's `skill-deslop` (github.com/stephenturner/skill-deslop, MIT), Peter Yang's `no-ai-slop` (github.com/petergyang/no-ai-slop, MIT; see `THIRD_PARTY_NOTICES.md`), and tropes.fyi.

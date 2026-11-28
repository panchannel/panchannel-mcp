---
name: schedule-a-day
description: Schedule or change a day on a PanChannel channel from a plain request, such as "put the cooking shows on tomorrow from 6 pm" or "fill Saturday". Drafts the day, checks it with PanChannel, fixes what it reports and saves only when it is right.
compatibility: Needs the PanChannel MCP server from this plugin and an API key with full access.
---

# Schedule a day on PanChannel

PanChannel runs linear TV channels. Each channel has one schedule per calendar day, midnight to
midnight on the channel's own timezone. A saved day goes to the channel's playout box straight
away and airs as saved.

## When to use

- Someone asks to schedule, plan, fill or change a day: "fill tomorrow", "put X at 9", "move the
  news to 7 pm", "swap these two", "make Saturday all documentaries".
- Not for checking what is on air now. Use `panchannel:check-on-air` for that.

## Procedure

1. **Find the channel.** Call `list_channels`. If more than one could match, ask which. Note its
   `id` and `timezone`. Every time you say or send is on that clock.
2. **Work out the date** as YYYY-MM-DD on the channel's clock. "Tomorrow" means tomorrow there,
   not where you are.
3. **See the day now.** Call `get_day` with the channel id and the date. It lists the programmes
   in order, each with `at` (start and end on the channel's clock), its title and `item_id`. One
   marked `ready: false` has a file that hasn't reached the channel's box yet.
4. **Pick the way to change it:**
   - Vague requests with no programmes named ("fill the day", "create a schedule"): call
     `fill_days` with the dates. It fills empty time from the channel's content and saves at once.
     It keeps what the day already has. Use `overwrite: true` only if they asked to replace the
     whole day.
   - Programmes named or a theme to follow: find items with `search_content` (`q` searches titles
     and tags, `tag` filters by tag, `status: playable` leaves out what can't air) and build the
     day with `draft_day`, below.
   - One small edit to an existing day: `swap_day_programmes`, `move_day_programme`,
     `resize_day_programme` or `remove_day_programme_leaving_gap`. Each saves at once. Never swap
     or reorder with `remove_video` then `place_video`.
5. **Draft, check, fix.** Call `draft_day` with `programmes` (each `{"item_id": ..., "start":
   "HH:MM"}` in order, `start` only for the ones that must begin at a set time) and leave `save`
   out. You get the day laid out as the box would play it, `covered` (such as `21.5h of 24h`) and
   `problems`, each with a `severity` and a `message`:
   - **error** stops a save: content that can't air, pinned times out of order, a start in the past
     or in the next 5 minutes.
   - **warning** is worth fixing: time nothing covers (it airs the gap video), a programme cut
     short, an item twice.
   Fix them and draft again until `ok` is true.
6. **Say what you will save** in a short list (start, title) and ask before saving if the request
   was not explicit about the whole day.
7. **Save** with the same `programmes` and `save: true`. A draft replaces the whole day, so pass
   every programme the day should keep, not only the new ones.

## Pitfalls

- Nothing can change in the next 5 minutes of today. Days that are over can't change at all.
  Start today's changes at least 5 minutes ahead.
- `draft_day` with `save: true` replaces the day. A short list wipes the rest of it.
- `fill_days` saves straight away and uses all of the organization's content unless the channel's
  fill sources were narrowed. For a themed day, build it with `draft_day` instead.
- A read-only key can draft and read but not save. If a save is refused for the key, say so.
- Ask before deleting or archiving anything. Archiving is `archive_channel`, never a permanent
  delete.

## Verification

Call `get_day` again after saving and check the programmes and their times are what you said.
Mention any programme marked `ready: false`: its file is still on its way to the box and would
air black if it doesn't arrive in time.

---
name: build-a-channel
description: Build a new PanChannel channel around a topic, such as "a channel of cooking shows" or "a 90s music videos channel". Finds matching content in the organization's library, makes the channel and schedules its first day from that content.
compatibility: Needs the PanChannel MCP server from this plugin and an API key with full access.
---

# Build a PanChannel channel from a topic

## When to use

- Someone asks for a new channel about something: a genre, a show, a subject, a mood.
- Not for changing an existing channel's day. Use `panchannel:schedule-a-day` for that.

## Procedure

1. **Find the content first.** A channel is only as good as what it can play. Call
   `search_content` with the topic as `q` and `status: playable`, then with two or three related
   words. Call `list_tags` to find tags that match and search with `tag` too. Note each item's
   `id`, title and `duration_seconds`.
2. **Check there is enough.** Add up the durations. If the matching items cover less than a few
   hours, say how much there is and ask whether to go on (the rest of each day airs the gap video)
   or widen the topic.
3. **Propose the channel:** a short name, a one-line description, the timezone its days run on
   (ask if you can't tell from the request) and the items you found. Wait for a yes.
4. **Make it.** Call `create_channel` with the name, the IANA timezone (for example
   `Europe/London`) and the description. Note the new channel's `id`.
5. **Tag the content** with the topic (`tag_items`, up to 100 items a call), reusing a tag from
   `list_tags` when one fits. It makes the channel easy to keep on topic later.
6. **Schedule its first day.** Follow `panchannel:schedule-a-day` for tomorrow on the channel's
   clock (or today, starting at least 5 minutes ahead): `draft_day` with the items in a sensible
   order, fix what it reports, then save. Spread repeats out rather than playing an item twice in a
   row.
7. **Report** the channel's name, how many items it has, how many hours of the first day are
   covered and that the day is saved.

## Pitfalls

- A new channel can use all of the organization's content. `fill_days` on it draws from all of it,
  not only the topic. Keep themed days on topic by drafting them from the tagged items.
- The organization's plan sets how many channels it may run. If `create_channel` is refused for
  the limit, say so and stop.
- Don't make a channel before the person agrees to the proposal. To remove one, archive it
  (`archive_channel`). Never use `delete_channel_permanently`.

## Verification

Call `get_channel` for the new id and `get_day` for the day you saved. Check the programmes are
the ones you proposed.

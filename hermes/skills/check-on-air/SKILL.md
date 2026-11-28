---
name: check-on-air
description: Check what is on air on PanChannel channels right now and whether anything is wrong, such as "what's playing on News?" or "is everything on air?". Reads each channel's playout report, its outputs and today's schedule. Changes nothing.
compatibility: Needs the PanChannel MCP server from this plugin. A read-only API key is enough.
---

# Check what is on air on PanChannel

## When to use

- Someone asks what is playing, what comes next, whether a channel is on air, or whether
  anything is wrong.
- This skill only reads. To change a day use `panchannel:schedule-a-day`.

## Procedure

1. **Pick the channels.** `list_channels` gives each channel's id, name, timezone, `on_a_box`
   and `paused`. For what a channel is playing, call `get_channel` with its id: it returns the
   channel's full report.
2. **Read each channel's state** from `get_channel`:
   - `paused_at` set: paused, nothing airs until someone resumes it.
   - `box_id` empty: waiting for a playout box with room.
   - `playout` empty or `playout.stale` true: its box hasn't reported for a while, so treat what
     it last said as unknown.
   - `playout.engine_state` is `running` when it is on air. Anything else is a problem to report.
   - `playout.now_playing` and `playout.next_up` give the title and start of what is on and what
     comes next. No `now_playing` means a gap, which airs the gap video.
   - `playout.problems` lists what the box isn't using and why, such as a slate it refused.
   - `outputs[]` lists where the channel is sent, each with `status.state`: `up`, `connecting`,
     `down` (with `status.detail`, the reason), `off` or `idle`.
   - `refused_days` lists days the box refused, with its reasons.
3. **Check today's schedule** with `get_day` for today's date on the channel's clock when someone
   asks what comes later, or to spot programmes marked `ready: false` (their file hasn't reached
   the box yet, so they would air black).
4. **Offer a picture** with `get_preview_link` when someone wants to see the channel. It returns a
   short-lived link to its live preview.
5. **Answer short:** per channel, on air or not, what is playing and until when, what is next, and
   any problem with what to do about it.

## Pitfalls

- Times in the reports are UTC. Say them on the channel's own clock (its `timezone`).
- A `connecting` output is trying for under 30 seconds. Only call it down when the state is `down`.
- Don't pause, resume or end anything from this skill. Say what you found and offer the change.

## Verification

Every claim should come from a field you read in this conversation. If a report is stale, say
when the box last reported rather than guessing.

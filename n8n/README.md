# n8n-nodes-panchannel

[PanChannel](https://panchannel.com) nodes for [n8n](https://n8n.io). Run linear TV channels from
your workflows: pause and resume channels, schedule days, search and tag content, upload videos
and start a workflow when a channel goes down, a box refuses a day or an upload is ready. Wire
PanChannel into Slack, email, ticketing or your own systems without code.

The package has two nodes:

- **PanChannel**: actions on channels, days and content, uploads included.
- **PanChannel Trigger**: starts a workflow on PanChannel's webhook events.

## Install

In a self-hosted n8n: **Settings**, **Community nodes**, **Install**, then enter
`n8n-nodes-panchannel`. See n8n's guide to
[installing community nodes](https://docs.n8n.io/integrations/community-nodes/installation/).
Tested on n8n 2.49.7.

## Credentials

Make a **PanChannel API** credential with:

- **API Key**: an organization API key from the **Developer** page of the PanChannel dashboard.
  The trigger and every change need a key with full access. A read-only key can only read. A key
  limited to some channels can't add webhooks.
- **Dashboard URL**: the address you open the dashboard at, `https://app.panchannel.com` unless
  your organization uses another.

n8n checks the credential by listing the key's organization.

## PanChannel node

| Resource | Operation | Does |
| --- | --- | --- |
| Channel | Archive | Takes a channel off air and moves it to Archived, keeping its history |
| Channel | Create | Makes a channel that runs its days on the given timezone |
| Channel | Get | A channel with its settings, what it is playing and its outputs |
| Channel | Get Many | The organization's channels |
| Channel | Pause | Takes a channel off its box: nothing airs until it is resumed |
| Channel | Resume | Puts a paused channel back on a box |
| Channel | Update | Changes a channel's name, description or timezone |
| Content | Get | One item of the content library in full |
| Content | Get Many | Searches the content library, newest first, by text, tag, source, kind, status or date added |
| Content | Get Tags | The organization's tags and how many items have each |
| Content | Tag | Adds and removes tags on up to 100 items at once |
| Content | Update | Changes an item's title or description |
| Content | Upload | Uploads a video from a binary field into the content library |
| Day | Check or Save | Lays out a day from a list of programmes, checks it and saves it if asked |
| Day | Fill | Fills one or more days from the channel's content |
| Day | Get | What a day will play, in order, on the channel clock |
| Day | Get Many | A channel's days in a date range, up to 62 days |
| Day | Move Programme | Moves a programme to a new start. The others keep their times |
| Day | Remove Programme | Removes a programme and leaves its time to the gap video |
| Day | Resize Programme | Shortens or lengthens a programme. Its neighbours keep their times |
| Day | Swap Programmes | Exchanges the starts of two programmes on a day |

Dates are the channel's calendar days as `YYYY-MM-DD`. Times are on the channel's own clock.
Nothing can change in the next 5 minutes of today. Days that are over can't change.

**Get Many** returns one n8n item per row. Turn on **Return All**, or set **Limit**.

**Check or Save** takes the day as a JSON array of programmes, such as
`[{"item_id": "...", "start": "18:00"}, {"item_id": "..."}]`. A `start` pins a programme to that
time. The others follow the one before. With **Save** off, nothing is saved: the answer lays
the day out and lists its problems, each with a `severity` (`error` stops a save) and a `message`.
With **Save** on, the list replaces the whole day.

**Upload** sends the file in the input's binary field (`data` unless you name another) to
PanChannel's storage, then adds it to the organization's uploads folder, or the one you give.
PanChannel reads its length. The item can be scheduled once the `item.ready` event arrives.
The node reads the whole file into memory, so very large files need an n8n with room for them.

The node can also be used as a tool by n8n's AI Agent.

## PanChannel Trigger

Pick the events to start the workflow on. When the workflow is turned on, the trigger adds a
webhook in PanChannel for n8n's address with those events. When the workflow is turned off, it
removes it. Listening for a test event in the editor adds one for the test address while it
listens.

| Event | Sent when |
| --- | --- |
| `channel.on_air` | A channel's engine reports it is running on its box |
| `channel.down` | A channel stops airing, with the reason. A pause is sent at once with the reason `paused` |
| `box.offline` | A box carrying the organization's channels stops answering |
| `box.online` | That box answers again |
| `day.refused` | A box refuses a day of a channel, with its reasons |
| `item.ready` | An upload or copy can be scheduled |
| `item.failed` | An upload or copy couldn't be processed, with the reason |
| `output.down` | A channel output hasn't got through for 30 seconds, with the reason |
| `output.up` | That output gets through again |
| `api_key.limit_reached` | An API key reached the organization's rate limit |
| `chatbot.limit_reached` | The organization used its monthly chatbot allowance |

The list in the node comes from PanChannel, so new event types show up there without an update
of this package.

Each event arrives as one item:

```json
{
  "id": "evt_5f0c2a...",
  "type": "channel.down",
  "created_at": "2026-11-23T10:00:00Z",
  "organization_id": "...",
  "data": {"channel": {"id": "...", "name": "News"}, "reason": "paused", "box_id": "..."}
}
```

The trigger checks every delivery's signature against the webhook's secret and refuses anything
unsigned, altered or more than 5 minutes old. **Send test** on the Developer page sends a
`webhook.test` event, which starts the workflow too.

Good to know:

- PanChannel sends webhooks only to public `https` addresses, so n8n must be reachable at one (in
  a self-hosted n8n, set `N8N_WEBHOOK_URL` to it. Older versions call it `WEBHOOK_URL`).
- An organization has up to 5 webhook URLs. Each active trigger uses one. So does a test listen
  while it lasts.
- PanChannel tries a failed delivery again over about 28 hours. The Developer page shows every
  delivery with n8n's answer.

## Example: a channel going down posts to Slack

[`examples/channel-down-to-slack.json`](https://github.com/panchannel/panchannel-mcp/blob/main/n8n/examples/channel-down-to-slack.json) posts to a Slack
channel when a PanChannel channel goes down, with the channel's name and the reason.

1. In n8n, open **Workflows**, then **Import from File** and pick the file.
2. Open **PanChannel Trigger** and choose your PanChannel credential.
3. Open **Slack**, choose a Slack credential and the channel to post in.
4. Turn the workflow on.

Pausing a channel in PanChannel now posts to Slack within seconds.

## How the operations are made

The operations come from PanChannel's tool list, the same list the
[PanChannel MCP server](https://github.com/panchannel/panchannel-mcp#readme) serves: its routes,
fields, types, defaults and choices.
[`scripts/actions.mjs`](https://github.com/panchannel/panchannel-mcp/blob/main/n8n/scripts/actions.mjs)
picks the tools and words them for n8n.
[`scripts/generate.mjs`](https://github.com/panchannel/panchannel-mcp/blob/main/n8n/scripts/generate.mjs)
writes `nodes/PanChannel/actions.generated.ts` from the repository's
[`tests/tools.json`](https://github.com/panchannel/panchannel-mcp/blob/main/tests/tools.json).
After the list changes, run `npm run generate`. The tests fail while the generated file is out of
date.

## Development

```bash
npm install
npm run build
npm test        # builds, then runs the tests in test/
npm run lint    # n8n's community node rules
npm run dev     # a local n8n with these nodes, rebuilt on change
```

## Releasing

On `main`, run `npm run release` in this folder. It lints, builds, bumps the version, tags the
commit `n8n-v<version>` and pushes. The tag runs `.github/workflows/publish.yml`, which publishes
to npm with a provenance statement, as n8n requires of verified community nodes.

## License

[MIT](https://github.com/panchannel/panchannel-mcp/blob/main/n8n/LICENSE.md)

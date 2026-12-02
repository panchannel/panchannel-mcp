# @panchannel-admin/n8n-nodes-panchannel

[PanChannel](https://panchannel.com) nodes for [n8n](https://n8n.io). Run linear TV channels from
your workflows with everything PanChannel's API does, from pausing channels and scheduling days
to uploading videos. Start a workflow when a channel goes down, a box refuses a day or an upload
is ready. Wire PanChannel into Slack, email, ticketing or your own systems without code.

The package has two nodes:

- **PanChannel**: every operation of PanChannel's API, uploads included.
- **PanChannel Trigger**: starts a workflow on PanChannel's webhook events.

## Install

In a self-hosted n8n: **Settings**, **Community nodes**, **Install**, then enter
`@panchannel-admin/n8n-nodes-panchannel`. See n8n's guide to
[installing community nodes](https://docs.n8n.io/integrations/community-nodes/installation/).
Tested on n8n 2.49.7.

## Credentials

Make a **PanChannel API** credential with:

- **API Key**: an organization API key from the **Developer** page of the PanChannel dashboard.
  The trigger and every change need a key with full access. A read-only key can only read. A key
  limited to some channels can't add webhooks.
- **Dashboard URL**: the address you open the dashboard at, `https://panchannel.com` unless your
  organization uses another.

n8n checks the credential by listing the key's organization.

## PanChannel node

Every tool PanChannel's API offers is an operation, 115 in all:

| Resource       | Operations                                                                                                                                                                                                                                                                 |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ad             | Add From Feed, Add Uploaded, Get Library, Get Many, Remove, Update                                                                                                                                                                                                         |
| AI Producer    | Get Activity                                                                                                                                                                                                                                                               |
| API Key        | Create, Get Many, Get Usage, Revoke                                                                                                                                                                                                                                        |
| Channel        | Archive, Create, Delete Permanently, Get, Get Catalog, Get Many, Get Playable Items, Get Preview Link, Get Sources, Import Catalog From URL, Pause, Refresh Catalog, Resume, Unarchive, Update, Update Playout, Upload Catalog                                             |
| Channel Output | Create, Delete, Get Many, Update                                                                                                                                                                                                                                           |
| Channel User   | Assign, Get Many, Unassign                                                                                                                                                                                                                                                 |
| Chat           | Delete Changes, Get Changes, Undo Change                                                                                                                                                                                                                                   |
| Content        | Get, Get Changes, Get File Link, Get Many, Get Tags, Get Upload Link, Make Thumbnail, Revert Change, Set Tags, Tag, Update, Upload                                                                                                                                         |
| Day            | Check or Save, Fill, Get, Get Many, Insert Mid-Roll, Move Program, Remove Program, Resize Program, Swap Programs                                                                                                                                                           |
| Live           | Add Ad Break, Apply Live 24/7, End Now, Extend, Place Block, Remove Ad Break, Remove Block, Start Ad Break Now                                                                                                                                                             |
| Organization   | Get, Get Theme, Update Theme                                                                                                                                                                                                                                               |
| Schedule       | Clear, Create, Generate, Get, Get Many, Import EPG, Place Video, Remove Video, Replace                                                                                                                                                                                     |
| Source         | Add FTP Folder, Add Live Stream, Add S3 Bucket, Archive, Archive Item, Attach Uploaded Videos, Check Live Stream, Create, Delete, Delete Item, Download Catalog, Get, Get Items, Get Kinds, Get Many, Import Catalog, Refresh, Update, Update FTP Folder, Update S3 Bucket |
| User           | Create, Delete, Get, Get Many, Get Me, Update, Update Me                                                                                                                                                                                                                   |
| Webhook        | Create, Delete, Get Deliveries, Get Event Types, Get Many, Replace Secret, Retry Delivery, Send Test, Update                                                                                                                                                               |

Each operation does what the same call does in the API, with the same permissions: the
Developer page's API reference describes them all.

Dates are the channel's calendar days as `YYYY-MM-DD`. Times are on the channel's own clock.
Nothing can change in the next 5 minutes of today. Days that are over can't change.

**Get Many** and the other lists return one n8n item per row. Turn on **Return All**, or set
**Limit**. Operations that send a file (**Import EPG**, **Upload Catalog**, **Import Catalog**)
take it from the input's binary field.

**Check or Save** takes the day as a JSON array of programs, such as
`[{"item_id": "...", "start": "18:00"}, {"item_id": "..."}]`. A `start` pins a program to that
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

| Event                   | Sent when                                                                                 |
| ----------------------- | ----------------------------------------------------------------------------------------- |
| `channel.on_air`        | A channel's engine reports it is running on its box                                       |
| `channel.down`          | A channel stops airing, with the reason. A pause is sent at once with the reason `paused` |
| `box.offline`           | A box carrying the organization's channels stops answering                                |
| `box.online`            | That box answers again                                                                    |
| `day.refused`           | A box refuses a day of a channel, with its reasons                                        |
| `item.ready`            | An upload or copy can be scheduled                                                        |
| `item.failed`           | An upload or copy couldn't be processed, with the reason                                  |
| `output.down`           | A channel output hasn't got through for 30 seconds, with the reason                       |
| `output.up`             | That output gets through again                                                            |
| `api_key.limit_reached` | An API key reached the organization's rate limit                                          |
| `chatbot.limit_reached` | The organization used its monthly chatbot allowance                                       |

The list in the node comes from PanChannel, so new event types show up there without an update
of this package.

Each event arrives as one item:

```json
{
	"id": "evt_5f0c2a...",
	"type": "channel.down",
	"created_at": "2026-11-23T10:00:00Z",
	"organization_id": "...",
	"data": { "channel": { "id": "...", "name": "News" }, "reason": "paused", "box_id": "..." }
}
```

The trigger checks every delivery's signature against the webhook's secret and refuses anything
unsigned, altered or more than 5 minutes old. To try a workflow, sign in to PanChannel as the
organization and open **Developer**, then **Webhooks**. **Send test** next to the workflow's webhook
sends a `webhook.test` event, which starts the workflow too.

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

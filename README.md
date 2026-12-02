# PanChannel MCP server

An [MCP](https://modelcontextprotocol.io) server that lets an AI agent run a PanChannel
organization: its channels, their days, its content library, ads and users.

It talks only to the PanChannel API, with an organization API key. Every route of the
organization API is a tool, with the same permissions, rate limits and request log as any other
API call, so an agent can do exactly what its key can and nothing more. Each call shows in the
organization's API usage on its Developer page.

The tools come from your PanChannel itself (`GET /api/tools`), so a new API route is a new tool
without updating this server.

## Tools

Every organization API route, plus `upload_video`. The ones an agent uses most:

| Tool | What it does |
|---|---|
| `search_content` | Search titles, tags, descriptions, feed keywords and categories, with filters |
| `get_item`, `edit_item` | One item in full. Set its title or description, or restore the provider's |
| `list_tags`, `tag_items`, `set_tags` | The organization's tags. Tag up to 100 items at once (all or none) |
| `list_changes`, `revert_change` | Every change to tags, titles and descriptions, and undo one |
| `upload_video` | Add a video to the library from a file on your computer or an http(s) URL |
| `list_channels`, `create_channel` | The organization's channels. Make one |
| `update_channel_playout` | A channel's settings, such as its ad breaks |
| `get_day` | What a day will play, in order, on the channel's clock |
| `draft_day` | Check a day the agent drafted, with errors and warnings, then save it |
| `place_video`, `fill_days` | Put one video at a set time, or fill days automatically |
| `pause_channel`, `archive_channel` | Take a channel off air for a while, or for good |

Your dashboard's Developer page lists them all.

### Scheduling: draft, check, refine, save

The agent picks the programs and the backend does the timing. A draft comes back laid out as the
box would play it, with **errors** that stop a save (content that can't air, pinned times out of
order, a start in the past or the next 5 minutes) and **warnings** (time nothing covers, a
program cut short, an item on twice). The agent fixes them and checks again, and saves when the
day is right. A saved day goes to the channel's box straight away.

## Setup

You need your dashboard address and an API key. In the dashboard, sign in with your
organization's account, open the **Developer** page and create a key. Your plan must include API
access. Give the agent a key of its own, so its calls are easy to tell apart and you can revoke it
on its own.

A key acts as your organization: an agent with it can change and delete what the key can. Agents
ask before deleting, but read what they plan before you say yes.

### Hosted by PanChannel

Nothing to install: point your client at `https://mcp.panchannel.com/mcp` and send your key with
every request. In Claude Code:

    claude mcp add --transport http panchannel https://mcp.panchannel.com/mcp \
      --header "Authorization: Bearer pc_live_..."

Run this way it can't read files on your computer, so `upload_video` takes a URL. To upload from
your computer, run the server yourself as below.

### Hermes

The official plugin connects Hermes to the hosted server and adds three skills (schedule a day,
build a channel from a topic, check what is on air):

    hermes plugins install panchannel/panchannel-mcp/hermes --enable
    hermes plugins config panchannel

The second command asks for your key. See [hermes/README.md](hermes/README.md).

### Claude Code, running it yourself

    claude mcp add panchannel \
      --env PANCHANNEL_URL=https://<your dashboard address> \
      --env PANCHANNEL_API_KEY=pc_live_... \
      -- uvx --from git+https://github.com/panchannel/panchannel-mcp panchannel-mcp

### Claude Desktop and other MCP clients

Run the command `panchannel-mcp` with the two variables. For Claude Desktop, in
`claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "panchannel": {
      "command": "uvx",
      "args": ["--from", "git+https://github.com/panchannel/panchannel-mcp", "panchannel-mcp"],
      "env": {
        "PANCHANNEL_URL": "https://<your dashboard address>",
        "PANCHANNEL_API_KEY": "pc_live_..."
      }
    }
  }
}
```

### Over HTTP, for many organizations

    PANCHANNEL_URL=https://<your dashboard address> panchannel-mcp --http --port 8765

serves streamable HTTP at `/mcp`. Each request brings its own key in
`Authorization: Bearer pc_live_...`. Run this way, the server:

- never acts with a key of its own, even if `PANCHANNEL_API_KEY` is set: a request with no key is
  refused.
- never reads files on its machine: `upload_video` takes a URL, and a file argument is taken as
  the file's contents.
- fetches only public addresses for `upload_video`, never one inside its own network, checked
  again on every redirect and against the address it connects to. A video can be up to 5 GB and
  must arrive within 30 minutes.

It listens on 127.0.0.1 unless you give `--host`, and then only answers requests addressed to
localhost. Behind a reverse proxy that passes your public host name, run it with
`--host 0.0.0.0` on a port only the proxy can reach. Put it behind TLS.

| Variable | |
|---|---|
| `PANCHANNEL_URL` | Your dashboard address (required) |
| `PANCHANNEL_API_KEY` | An organization API key (local use only) |
| `PANCHANNEL_ORGANIZATION_ID` | Optional, local use only: otherwise found from the key |
| `PANCHANNEL_ALLOW_PRIVATE_URLS` | `1` lets a hosted server fetch from private addresses. Development only |

Run locally, a file argument (an EPG guide, an MRSS catalog) can be a path to an `.xml` file on
your computer. No other file on your computer is sent.

## Try it

    Tag everything in my library that has no tags yet. Use the tags we already have where they fit.

    Give the items whose titles look like file names (EP101_final_v2, clip_0042) proper titles,
    from their descriptions. Show me the list before you change anything.

    Undo everything you changed in the last hour.

    Upload ~/Videos/moose-calling.mp4 as "Moose Calling Tips" and put it on Outdoor Life
    tomorrow at 06:00.

    Make a channel called Outdoor Life on Chicago time. Next Thursday: fishing from 06:00, hunting
    from noon, camp cooking at 18:00, fishing again from 20:00, and reruns overnight. Avoid
    cutting programs short and don't repeat anything before midnight if you can. Show me the
    day before you save it.

## n8n

[`n8n/`](n8n/README.md) is the `@panchannel-admin/n8n-nodes-panchannel` package for n8n: actions
on channels, days, content and uploads, built from the same tool list as this server, and a trigger
on PanChannel's webhooks. In a self-hosted n8n, install it from **Settings**, **Community nodes**
with the name `@panchannel-admin/n8n-nodes-panchannel`. The package is MIT licensed, as n8n
requires of community nodes.
Tags named `n8n-v<version>` publish it to npm (`.github/workflows/publish.yml`).

## Deployment

`.github/workflows/pipeline.yml` tests every pull request. A push to `dev` or `main` also builds the
image, publishes it to GitHub's container registry and deploys it next to PanChannel on that
environment's host, where PanChannel's gateway serves it on its own domain. It needs these Actions
settings:

| Type | Production | Development | |
|---|---|---|---|
| Secret | `SSH_HOST`, `SSH_USER`, `SSH_PORT`, `SSH_PRIVATE_KEY`, `SSH_KNOWN_HOSTS` | the same with `DEV_` | The host |
| Variable | `MCP_DOMAIN` | `DEV_MCP_DOMAIN` | The server's public hostname |
| Variable | `PRODUCTION_DEPLOY_ENABLED` | `DEV_DEPLOY_ENABLED` | `true` to deploy |

The deployment checks `https://<domain>/healthz` for the release it deployed.

## Development

    uv sync
    uv run pytest
    uv run ruff check . && uv run ruff format --check .

`tests/test_server.py` runs against a stand-in for the API, from a snapshot of its tool list
(`tests/tools.json`). `tests/test_live.py` runs against a real PanChannel over stdio and HTTP
when you give it one:

    PANCHANNEL_TEST_URL=http://127.0.0.1:8080 \
    PANCHANNEL_TEST_KEY=pc_live_... \
    PANCHANNEL_TEST_OTHER_KEY=pc_live_... \
    uv run pytest tests/test_live.py

The second key, from another organization, checks that one never sees the other's channels. The
live tests make their own channels and delete them, and need ffmpeg for the upload test.

## License

[MIT](LICENSE)

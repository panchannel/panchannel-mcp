# PanChannel for Hermes

The official PanChannel plugin for [Hermes Agent](https://hermes-agent.nousresearch.com). It
connects Hermes to PanChannel's hosted MCP server, so your agent can run your organization's
linear TV channels: schedule days, build channels and check what is on air. You only paste a key.

## Install

    hermes plugins install panchannel/panchannel-mcp/hermes --enable
    hermes plugins config panchannel

The second command asks for your PanChannel API key and keeps it in your Hermes `.env` as
`PANCHANNEL_API_KEY`. Create the key on the **Developer** page of your PanChannel dashboard (your
plan must include API access). Give the agent a key of its own, with full access if it should
schedule, or read-only to let it look but not change anything. In Hermes Desktop the key can also
go in Settings → Plugins.

Then ask in plain words:

    What's on air on my channels right now?

    Fill tomorrow on News with the cooking shows from 18:00.

    Make a channel of nature documentaries on London time and schedule its first day.

## Skills

| Skill | What it teaches the agent |
|---|---|
| `panchannel:schedule-a-day` | Draft a day, check it with PanChannel, fix what it reports and save it. Fill days that have no programmes named. Swap, move and trim programmes |
| `panchannel:build-a-channel` | Find content on a topic, propose a channel, make it, tag its content and schedule its first day |
| `panchannel:check-on-air` | What each channel is playing and what comes next, whether it is on air, its outputs and any days its box refused. Reads only |

Every other PanChannel tool is there too: one for each route of the organization API, with the
same permissions, rate limit and request log as any API call.

## What it sends where

Configuration only, no code runs on your machine. Every tool call goes to
`https://mcp.panchannel.com/mcp` with your key as `Authorization: Bearer`. From there it reaches
your PanChannel organization's API. The tools come from PanChannel at runtime, so they follow the API.
A key acts as your organization: the agent can change and delete what the key can. Agents ask
before deleting, but read what they plan before you say yes.

## Another PanChannel environment

The plugin connects to PanChannel's main server. For another environment, add its server to
`~/.hermes/config.yaml` and keep the key in `~/.hermes/.env` as `PANCHANNEL_API_KEY`:

```yaml
mcp_servers:
  panchannel:
    url: "https://<that environment's MCP server>/mcp"
    headers:
      Authorization: "Bearer ${PANCHANNEL_API_KEY}"
```

Its Developer page shows the address.

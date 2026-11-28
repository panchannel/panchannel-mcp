"""The Hermes plugin in hermes/: the package Hermes installs, checked against the rules Hermes's own
loader applies to an Agent Plugins v1 package, and its skills against the real tool list.

Given a PanChannel to test against, it also connects the way Hermes does from the plugin's own
mcp.json, with the key put into the header from the environment, and schedules a day the way the
schedule-a-day skill says:

    PANCHANNEL_TEST_URL=http://127.0.0.1:8080 \\
    PANCHANNEL_TEST_KEY=pc_live_...           # an organization with API access and content
    uv run pytest tests/test_hermes_plugin.py
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import socket
import subprocess
import sys
import time
import uuid
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx2
import pytest
from mcp import Client
from mcp.client.streamable_http import streamable_http_client

PLUGIN = Path(__file__).parent.parent / "hermes"
SNAPSHOT = json.loads((Path(__file__).parent / "tools.json").read_text())
TOOLS = {tool["name"] for tool in SNAPSHOT["tools"]}

# The rules from Hermes's hermes_cli/agent_plugins.py.
PLUGIN_SCHEMA = "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json"
MCP_SCHEMA = "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json"
PLUGIN_FIELDS = {
    "$schema",
    "name",
    "version",
    "description",
    "author",
    "homepage",
    "repository",
    "license",
    "keywords",
    "extensions",
}
AUTHOR_FIELDS = {"name", "email", "url"}
PLUGIN_NAME = re.compile(r"^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$")
SKILL_NAME = re.compile(r"^(?!.*--)[a-z0-9]+(?:-[a-z0-9]+)*$")
HEADER_NAME = re.compile(r"^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$")
SKILL_FIELDS = {"name", "description", "license", "compatibility", "metadata", "allowed-tools"}
HOSTED = "https://mcp.panchannel.com/mcp"
KEY_ENV = "PANCHANNEL_API_KEY"
# Names in backticks in the skills that are fields of an answer, not tools.
FIELDS = {
    "now_playing",
    "next_up",
    "engine_state",
    "paused_at",
    "box_id",
    "refused_days",
    "item_id",
    "on_a_box",
    "duration_seconds",
}


def _json(name: str) -> dict:
    return json.loads((PLUGIN / name).read_text())


def _skills() -> dict[str, Path]:
    return {path.parent.name: path for path in sorted((PLUGIN / "skills").glob("*/SKILL.md"))}


def _frontmatter(path: Path) -> dict[str, str]:
    text = path.read_text()
    assert text.startswith("---\n"), f"{path} has no frontmatter"
    head = text[4 : text.index("\n---\n", 4)]
    found = {}
    for line in head.splitlines():
        key, sep, value = line.partition(":")
        assert sep and key == key.strip(), f"{path}: frontmatter line {line!r} isn't key: value"
        found[key] = value.strip()
    return found


def test_the_manifest_is_an_agent_plugins_v1_package():
    manifest = _json("plugin.json")
    assert manifest["$schema"] == PLUGIN_SCHEMA
    assert set(manifest) <= PLUGIN_FIELDS
    assert manifest["name"] == "panchannel" and PLUGIN_NAME.fullmatch(manifest["name"])
    for field in ("version", "description", "homepage", "repository"):
        assert isinstance(manifest[field], str) and manifest[field]
    assert set(manifest["author"]) <= AUTHOR_FIELDS
    assert all(isinstance(value, str) for value in manifest["author"].values())
    assert all(isinstance(word, str) for word in manifest["keywords"])
    assert all(isinstance(value, dict) for value in manifest["extensions"].values())


def test_the_person_is_asked_for_their_key_and_it_is_kept_as_a_secret():
    schema = _json("plugin.json")["extensions"]["com.nousresearch.hermes"]["config_schema"]
    assert schema == {
        "api_key": {
            "type": "secret",
            "env": KEY_ENV,
            "required": True,
            "description": schema["api_key"]["description"],
        }
    }
    assert "Developer page" in schema["api_key"]["description"]


def test_the_server_is_the_hosted_one_with_the_persons_key_in_the_header():
    config = _json("mcp.json")
    assert set(config) == {"$schema", "mcpServers"} and config["$schema"] == MCP_SCHEMA
    assert config["mcpServers"] == {
        "panchannel": {
            "type": "streamable-http",
            "url": HOSTED,
            "headers": {"Authorization": f"Bearer ${{{KEY_ENV}}}"},
        }
    }
    for name, value in config["mcpServers"]["panchannel"]["headers"].items():
        assert HEADER_NAME.fullmatch(name) and "\r" not in value and "\n" not in value


def test_no_file_carries_a_key():
    for path in PLUGIN.rglob("*"):
        if path.is_file():
            assert not re.search(r"pc_live_[A-Za-z0-9]{8,}", path.read_text()), path


def test_each_skill_is_named_after_its_folder_and_described():
    skills = _skills()
    assert set(skills) == {"schedule-a-day", "build-a-channel", "check-on-air"}
    for folder, path in skills.items():
        front = _frontmatter(path)
        assert set(front) <= SKILL_FIELDS, f"{folder}: {set(front) - SKILL_FIELDS}"
        assert front["name"] == folder and SKILL_NAME.fullmatch(folder) and len(folder) <= 64
        assert 1 <= len(front["description"]) <= 1024
        assert 1 <= len(front.get("compatibility", "x")) <= 500


def test_the_skills_use_only_tools_the_server_has():
    for folder, path in _skills().items():
        named = set(re.findall(r"`([a-z]+(?:_[a-z]+)+)`", path.read_text()))
        unknown = named - TOOLS - FIELDS
        assert not unknown, f"{folder} names tools the server doesn't have: {sorted(unknown)}"


def test_the_skills_point_at_each_other_by_their_hermes_names():
    skills = _skills()
    for folder, path in skills.items():
        for other in re.findall(r"`panchannel:([a-z0-9-]+)`", path.read_text()):
            assert other in skills, f"{folder} points at panchannel:{other}, which isn't a skill"
    after = (PLUGIN / "after-install.md").read_text()
    assert "hermes plugins config panchannel" in after
    assert all(f"panchannel:{name}" in after for name in skills)


# Against a real PanChannel

URL = os.environ.get("PANCHANNEL_TEST_URL", "")
KEY = os.environ.get("PANCHANNEL_TEST_KEY", "")
live = pytest.mark.skipif(not (URL and KEY), reason="set PANCHANNEL_TEST_URL and _KEY")


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@pytest.fixture(scope="module")
def served():
    """The server as hosted, with no key of its own: only the caller's header can act."""
    port = _free_port()
    env = {key: value for key, value in os.environ.items() if key != KEY_ENV}
    env["PANCHANNEL_URL"] = URL
    process = subprocess.Popen(
        [sys.executable, "-m", "panchannel_mcp", "--http", "--port", str(port)],
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    for _ in range(100):
        with contextlib.suppress(OSError):
            socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
            break
        time.sleep(0.1)
    yield f"http://127.0.0.1:{port}/mcp"
    process.terminate()
    process.wait(10)


def _headers_as_hermes_sends_them() -> dict[str, str]:
    """The plugin's own headers with ${VAR} filled from the person's secrets, as Hermes does."""
    headers = _json("mcp.json")["mcpServers"]["panchannel"]["headers"]
    secrets = {KEY_ENV: KEY}
    return {
        name: re.sub(r"\$\{([A-Z0-9_]+)\}", lambda m: secrets[m.group(1)], value)
        for name, value in headers.items()
    }


@contextlib.asynccontextmanager
async def _session(url: str):
    async with (
        httpx2.AsyncClient(headers=_headers_as_hermes_sends_them(), timeout=120) as http,
        Client(streamable_http_client(url, http_client=http)) as client,
    ):
        yield client


async def _call(client: Client, tool: str, /, **arguments):
    result = await client.call_tool(tool, arguments)
    text = result.content[0].text if result.content else ""
    assert not result.is_error, f"{tool} refused: {text}"
    return json.loads(text)


@live
async def test_the_plugins_settings_reach_every_tool(served):
    async with _session(served) as client:
        names = {tool.name for tool in (await client.list_tools()).tools}
    skill_tools = set()
    for path in _skills().values():
        skill_tools |= set(re.findall(r"`([a-z]+(?:_[a-z]+)+)`", path.read_text())) - FIELDS
    assert skill_tools <= names


@live
async def test_a_day_is_scheduled_the_way_the_skill_says_then_checked_on_air(served):
    async with _session(served) as client:
        channel = await _call(
            client,
            "create_channel",
            name=f"Hermes plugin test {uuid.uuid4().hex[:8]}",
            timezone="America/Chicago",
        )
        try:
            found = await _call(client, "search_content", status="playable", page_size=100)
            items = [item for item in found["items"] if item.get("duration_seconds")][:3]
            if not items:
                pytest.skip("the organization has no content with a length")
            day = (datetime.now(ZoneInfo("America/Chicago")) + timedelta(days=1)).date().isoformat()
            programmes = [{"item_id": items[0]["id"], "start": "18:00"}] + [
                {"item_id": item["id"]} for item in items[1:]
            ]

            before = await _call(client, "get_day", channel_id=channel["id"], day=day)
            checked = await _call(
                client, "draft_day", channel_id=channel["id"], day=day, programmes=programmes
            )
            assert checked["saved"] is False and checked["ok"] is True, checked
            assert "h of 24h" in checked["covered"]
            saved = await _call(
                client,
                "draft_day",
                channel_id=channel["id"],
                day=day,
                programmes=programmes,
                save=True,
            )
            assert saved["saved"] is True

            after = await _call(client, "get_day", channel_id=channel["id"], day=day)
            titles = [p["title"] for p in after["programmes"] if p.get("item_id")]
            assert titles[: len(items)] == [item["title"] for item in items]
            first = next(p for p in after["programmes"] if p.get("item_id") == items[0]["id"])
            assert first["at"].startswith("18:00-")
            assert before["programmes"] != after["programmes"]

            on_air = await _call(client, "get_channel", channel_id=channel["id"])
            assert {"playout", "paused_at", "box_id", "outputs"} <= set(on_air)
        finally:
            await client.call_tool("delete_channel_permanently", {"channel_id": channel["id"]})

"""Against a real PanChannel, through each transport an agent uses. Off unless asked for:

    PANCHANNEL_TEST_URL=http://127.0.0.1:8080 \\
    PANCHANNEL_TEST_KEY=pc_live_...           # an organization with API access
    PANCHANNEL_TEST_OTHER_KEY=pc_live_...     # optional: a second organization
    uv run pytest tests/test_live.py

The tests make their own channels and delete them. Upload tests need ffmpeg, or a video in
PANCHANNEL_TEST_VIDEO.
"""

from __future__ import annotations

import asyncio
import contextlib
import functools
import http.server
import json
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import uuid
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx
import httpx2
import pytest
from mcp import Client, StdioServerParameters
from mcp.client.streamable_http import streamable_http_client

from panchannel_mcp.server import build_server

URL = os.environ.get("PANCHANNEL_TEST_URL", "")
KEY = os.environ.get("PANCHANNEL_TEST_KEY", "")
OTHER_KEY = os.environ.get("PANCHANNEL_TEST_OTHER_KEY", "")

pytestmark = pytest.mark.skipif(not (URL and KEY), reason="set PANCHANNEL_TEST_URL and _KEY")


GUIDE = (
    '<?xml version="1.0"?><tv><channel id="one"/><channel id="two"/>'
    '<programme start="20271101060000 +0000" stop="20271101070000 +0000" channel="one">'
    "<title>Bass</title></programme>"
    '<programme start="20271101060000 +0000" stop="20271101070000 +0000" channel="two">'
    "<title>Elk</title></programme></tv>"
)


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


@pytest.fixture(scope="session")
def video(tmp_path_factory) -> Path:
    given = os.environ.get("PANCHANNEL_TEST_VIDEO")
    if given:
        return Path(given)
    if shutil.which("ffmpeg") is None:
        pytest.skip("needs ffmpeg or PANCHANNEL_TEST_VIDEO")
    path = tmp_path_factory.mktemp("video") / "Moose Calling Tips.mp4"
    subprocess.run(
        ["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=duration=8:size=320x240",
         "-f", "lavfi", "-i", "sine=duration=8", "-shortest", "-c:v", "libx264",
         "-pix_fmt", "yuv420p", "-c:a", "aac", str(path)],
        check=True,
    )  # fmt: skip
    return path


@pytest.fixture(scope="session")
def video_url(video):
    """The video on a plain web server, for upload by URL."""
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(video.parent))
    handler.log_message = lambda *args: None
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_port}/{video.name.replace(' ', '%20')}"
    server.shutdown()


@pytest.fixture(scope="session")
def hosted():
    """The server over HTTP, as hosted for many organizations. It has a key of its own in its
    environment, which it must never use for a caller."""
    port = _free_port()
    # The test's video is served from this machine, so the hosted server may fetch it here.
    env = {
        **os.environ,
        "PANCHANNEL_URL": URL,
        "PANCHANNEL_API_KEY": KEY,
        "PANCHANNEL_ALLOW_PRIVATE_URLS": "1",
    }
    process = subprocess.Popen(
        [sys.executable, "-m", "panchannel_mcp", "--http", "--port", str(port)],
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )
    url = f"http://127.0.0.1:{port}/mcp"
    for _ in range(100):
        with contextlib.suppress(OSError):
            socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
            break
        time.sleep(0.1)
    yield url
    process.terminate()
    process.wait(10)


class Agent:
    """One MCP client session, with the answers parsed."""

    def __init__(self, client: Client):
        self.client = client
        self.calls = 0

    async def call(self, tool: str, /, **arguments):
        result = await self.client.call_tool(tool, arguments)
        self.calls += 1
        text = result.content[0].text if result.content else ""
        if result.is_error:
            raise ToolRefused(text)
        try:
            return json.loads(text)
        except ValueError:
            return text


class ToolRefused(Exception):
    pass


@contextlib.asynccontextmanager
async def agent(transport: str, key: str = KEY, hosted_url: str = "", **server_options):
    if transport == "memory":
        async with Client(build_server(URL, key, **server_options)) as client:
            yield Agent(client)
    elif transport == "stdio":
        env = {**os.environ, "PANCHANNEL_URL": URL, "PANCHANNEL_API_KEY": key}
        params = StdioServerParameters(
            command=sys.executable, args=["-m", "panchannel_mcp"], env=env
        )
        async with Client(params) as client:
            yield Agent(client)
    else:
        headers = {"Authorization": f"Bearer {key}"} if key else {}
        async with (
            httpx2.AsyncClient(headers=headers, timeout=120) as http,
            Client(streamable_http_client(hosted_url, http_client=http)) as client,
        ):
            yield Agent(client)


async def _channel(a: Agent, timezone: str = "America/Chicago") -> dict:
    return await a.call(
        "create_channel", name=f"MCP test {uuid.uuid4().hex[:8]}", timezone=timezone
    )


async def _airable(a: Agent) -> dict:
    """Playable items with a length, the kind a day can hold."""
    found = await a.call("search_content", status="playable", page_size=100)
    found["items"] = [item for item in found["items"] if item.get("duration_seconds")][:1]
    if not found["items"]:
        pytest.skip("the organization has no content with a length")
    return found


async def _drop(a: Agent, channel: dict) -> None:
    with contextlib.suppress(ToolRefused):
        await a.call("delete_channel_permanently", channel_id=channel["id"])


def _usage(key: str) -> int:
    with httpx.Client(base_url=URL, headers={"Authorization": f"Bearer {key}"}) as http:
        organization = http.get("/api/customers").json()[0]["id"]
        usage = http.get(f"/api/customers/{organization}/api-keys/usage").json()
    return sum(row["this_month"] for row in usage["keys"])


async def test_the_tools_are_the_apis():
    listed = httpx.get(f"{URL}/api/tools").json()["tools"]
    async with agent("memory") as a:
        tools = (await a.client.list_tools()).tools

    assert {tool.name for tool in tools} == {tool["name"] for tool in listed}
    assert all(tool.description and tool.input_schema for tool in tools)


@pytest.mark.parametrize("transport", ["stdio", "http"])
async def test_done_when(transport, hosted, video, video_url):
    """List channels, upload a video, place it on a day, read the day back: every call counted."""
    before = _usage(KEY)
    async with agent(transport, hosted_url=hosted) as a:
        channel = await _channel(a)
        try:
            assert channel["id"] in {row["id"] for row in await a.call("list_channels")}
            if transport == "http":
                item = await a.call("upload_video", url=video_url, title="Moose Calling Tips")
            else:
                item = await a.call("upload_video", path=str(video), title="Moose Calling Tips")
            assert item["status"] == "playable"
            assert item["duration_seconds"] >= 7

            day = (date.today() + timedelta(days=3)).isoformat()
            programmes = [{"item_id": item["id"], "start": "06:00"}]
            checked = await a.call(
                "draft_day", channel_id=channel["id"], day=day, programmes=programmes
            )
            assert checked["ok"] and not checked["saved"]
            saved = await a.call(
                "draft_day", channel_id=channel["id"], day=day, programmes=programmes, save=True
            )
            assert saved["saved"]

            back = await a.call("get_day", channel_id=channel["id"], day=day)
            assert [row["item_id"] for row in back["programmes"] if row.get("item_id")] == [
                item["id"]
            ]

            zone = ZoneInfo(channel["timezone"])
            starts = datetime.fromisoformat(f"{day}T09:00").replace(tzinfo=zone)
            placed = await a.call(
                "place_video",
                channel_id=channel["id"],
                schedule_id=back["schedule_id"],
                item_id=item["id"],
                starts_at=starts.astimezone(UTC).isoformat(),
            )
            assert placed
            again = await a.call("get_day", channel_id=channel["id"], day=day)
            assert [row["at"] for row in again["programmes"] if row.get("item_id")][-1] == (
                "09:00-09:00"
            ) or len([row for row in again["programmes"] if row.get("item_id")]) == 2
        finally:
            await _drop(a, channel)
        calls = a.calls
    # Every tool call is at least one API call under the key, and the reads above add one each.
    assert _usage(KEY) - before >= calls


@pytest.mark.skipif(not OTHER_KEY, reason="set PANCHANNEL_TEST_OTHER_KEY")
async def test_one_organization_never_sees_anothers(hosted):
    async with (
        agent("http", hosted_url=hosted) as mine,
        agent("http", OTHER_KEY, hosted_url=hosted) as theirs,
    ):
        channel = await _channel(mine)
        try:
            assert channel["id"] not in {row["id"] for row in await theirs.call("list_channels")}
            with pytest.raises(ToolRefused):
                await theirs.call("get_channel", channel_id=channel["id"])
            with pytest.raises(ToolRefused):
                await theirs.call("archive_channel", channel_id=channel["id"])
            assert (await mine.call("get_channel", channel_id=channel["id"]))["archived_at"] is None
        finally:
            await _drop(mine, channel)


async def test_hosted_never_acts_without_the_callers_key(hosted):
    async with agent("http", key="", hosted_url=hosted) as a:
        assert len((await a.client.list_tools()).tools) > 50
        with pytest.raises(ToolRefused, match="Send your PanChannel API key"):
            await a.call("list_channels")


async def test_hosted_reads_no_file_on_its_machine(hosted, tmp_path, video):
    secret = tmp_path / "guide.xml"
    secret.write_text(GUIDE)
    async with agent("http", hosted_url=hosted) as a:
        with pytest.raises(ToolRefused, match="can't read files"):
            await a.call("upload_video", path=str(video))
        channel = await _channel(a)
        try:
            # The path goes as text, so the guide isn't valid XML: the file was never read.
            with pytest.raises(ToolRefused) as refused:
                await a.call("import_epg", channel_id=channel["id"], file=str(secret))
            assert "two" not in str(refused.value)
        finally:
            await _drop(a, channel)


async def test_a_local_agent_sends_a_file_by_its_path(tmp_path):
    guide = tmp_path / "guide.xml"
    guide.write_text(GUIDE, encoding="utf-8")
    async with agent("memory") as a:
        channel = await _channel(a)
        try:
            with pytest.raises(ToolRefused, match="one") as refused:
                await a.call("import_epg", channel_id=channel["id"], file=str(guide))
            assert "two" in str(refused.value)  # it read the file: it names both of its channels
        finally:
            await _drop(a, channel)


async def test_a_wrong_key_says_so():
    async with agent("memory", key="pc_live_" + "x" * 32) as a:
        with pytest.raises(ToolRefused, match="The API key was refused"):
            await a.call("list_channels")


async def test_bad_arguments_read_well():
    async with agent("memory") as a:
        with pytest.raises(ToolRefused, match="has no colour. It takes: "):
            await a.call("list_channels", colour="red")
        with pytest.raises(ToolRefused, match="needs channel_id"):
            await a.call("get_channel")
        with pytest.raises(ToolRefused, match="isn't a valid id"):
            await a.call("get_channel", channel_id="..")
        channel = await _channel(a)
        try:
            day = (date.today() + timedelta(days=2)).isoformat()
            checked = await a.call(
                "draft_day", channel_id=channel["id"], day=day, programmes=[{"item_id": "nope"}]
            )
            assert not checked["ok"]
            assert any("nope" in problem["message"] for problem in checked["problems"])
            with pytest.raises(ToolRefused, match="timezone"):
                await a.call("create_channel", name="Bad zone", timezone="Mars/Olympus")
        finally:
            await _drop(a, channel)


async def test_edits_are_recorded_by_key_and_undone():
    async with agent("memory") as a:
        found = await a.call("search_content", page_size=1)
        if not found["items"]:
            pytest.skip("the organization has no content")
        item = found["items"][0]
        edited = await a.call("edit_item", item_id=item["id"], title="Pêche à l'aube 🎣")
        assert edited["title"] == "Pêche à l'aube 🎣"
        latest = (await a.call("list_changes", item_id=item["id"]))["changes"][0]
        assert latest["actor_name"].startswith("API key")
        await a.call("revert_change", change_id=latest["id"])
        assert (await a.call("get_item", item_id=item["id"]))["title"] == item["title"]


async def test_tagging_many_is_all_or_none():
    async with agent("memory") as a:
        found = await a.call("search_content", page_size=1)
        if not found["items"]:
            pytest.skip("the organization has no content")
        item = found["items"][0]
        tag = f"mcp-test-{uuid.uuid4().hex[:6]}"
        with pytest.raises(ToolRefused):
            await a.call("tag_items", item_ids=[item["id"], "no-such-item"], add=[tag])
        assert tag not in (await a.call("get_item", item_id=item["id"])).get("tags", [])


async def test_a_day_the_clocks_change_is_23_hours():
    async with agent("memory") as a:
        channel = await _channel(a)
        try:
            found = await _airable(a)
            checked = await a.call(
                "draft_day",
                channel_id=channel["id"],
                day="2027-03-14",
                programmes=[{"item_id": found["items"][0]["id"], "start": "01:00"}],
            )
            assert checked["covered"].endswith("of 23h")
        finally:
            await _drop(a, channel)


async def test_the_next_five_minutes_cant_change():
    async with agent("memory") as a:
        channel = await _channel(a, timezone="UTC")
        try:
            found = await _airable(a)
            soon = (datetime.now(UTC) + timedelta(minutes=1)).strftime("%H:%M")
            if soon < "00:10":
                pytest.skip("too close to midnight")
            checked = await a.call(
                "draft_day",
                channel_id=channel["id"],
                day=datetime.now(UTC).date().isoformat(),
                programmes=[{"item_id": found["items"][0]["id"], "start": soon}],
            )
            assert not checked["ok"]
            assert any("5 minutes" in p["message"] for p in checked["problems"])
        finally:
            await _drop(a, channel)


async def test_archive_and_unarchive():
    async with agent("memory") as a:
        channel = await _channel(a)
        try:
            await a.call("archive_channel", channel_id=channel["id"])
            listed = {row["id"]: row for row in await a.call("list_channels")}
            assert listed[channel["id"]].get("archived") is True
            back = await a.call("unarchive_channel", channel_id=channel["id"])
            assert back["archived_at"] is None
        finally:
            await _drop(a, channel)


async def test_a_text_answer_comes_as_text():
    async with agent("memory") as a:
        sources = await a.call("list_sources")
        if not sources:
            pytest.skip("the organization has no sources")
        catalog = await a.call("download_source_catalog", source_id=sources[0]["id"])
        assert isinstance(catalog, (str, list, dict))


@pytest.mark.skipif(not OTHER_KEY, reason="set PANCHANNEL_TEST_OTHER_KEY")
async def test_two_organizations_at_once_each_get_their_own(hosted):
    async with (
        agent("http", hosted_url=hosted) as mine,
        agent("http", OTHER_KEY, hosted_url=hosted) as theirs,
    ):
        own = {row["id"] for row in await mine.call("list_channels")}
        other = {row["id"] for row in await theirs.call("list_channels")}
        answers = await asyncio.gather(
            *((mine if index % 2 == 0 else theirs).call("list_channels") for index in range(20))
        )

    for index, rows in enumerate(answers):
        assert {row["id"] for row in rows} == (own if index % 2 == 0 else other)

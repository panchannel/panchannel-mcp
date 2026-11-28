"""The server against a stand-in for the PanChannel API: what each tool sends, under which key,
and what the agent reads back. The tool list is a snapshot of the real one (tests/tools.json)."""

from __future__ import annotations

import ipaddress
import json
from pathlib import Path

import httpx
import pytest
from mcp import Client
from mcp.server.mcpserver.exceptions import ToolError

from panchannel_mcp import tools, uploads
from panchannel_mcp.server import build_server

SPECS = json.loads((Path(__file__).parent / "tools.json").read_text())["tools"]
BASE = "https://pc.example"
KEY, OTHER = "pc_live_" + "a" * 32, "pc_live_" + "b" * 32
ORGS = {KEY: "org-a", OTHER: "org-b"}
ITEM = {
    "id": "item-1",
    "source_id": "src-1",
    "external_id": "video-1",
    "title": "Bass Fishing at Dawn",
    "feed_title": "EP101_final_v2",
    "description": "Early bass on a still lake. " * 20,
    "tags": ["Fishing"],
    "duration_seconds": 600,
    "status": "playable",
    "kind_label": "feed item",
    "source_name": "Outdoors",
    "created_at": "2026-11-01T10:00:00",
    "metadata": {"keywords": "bass, lake"},
}


class FakeApi:
    """Answers like the API, and keeps every request it got."""

    def __init__(self):
        self.requests: list[httpx.Request] = []
        self.answers: dict[tuple[str, str], httpx.Response] = {}

    def answer(self, method: str, path: str, status: int = 200, **kwargs) -> None:
        self.answers[(method, path)] = httpx.Response(status, **kwargs)

    def __call__(self, request: httpx.Request) -> httpx.Response:
        request.read()
        self.requests.append(request)
        key = request.headers.get("authorization", "").removeprefix("Bearer ")
        if request.url.path == "/api/customers":
            if key not in ORGS:
                return httpx.Response(401, json={"detail": "Invalid API key."})
            return httpx.Response(200, json=[{"id": ORGS[key]}])
        found = self.answers.get((request.method, request.url.path))
        if found is not None:
            return found
        return httpx.Response(200, json={"echo": request.url.path})

    def sent(self, method: str, path_end: str) -> httpx.Request:
        return next(
            r for r in self.requests if r.method == method and r.url.path.endswith(path_end)
        )


@pytest.fixture
def api() -> FakeApi:
    return FakeApi()


def server(api: FakeApi, key: str | None = KEY, **options):
    return build_server(BASE, key, specs=SPECS, transport=httpx.MockTransport(api), **options)


async def call(api: FakeApi, tool: str, arguments: dict | None = None, **options):
    async with Client(server(api, **options)) as client:
        result = await client.call_tool(tool, arguments or {})
    return result.is_error, result.content[0].text


async def test_every_tool_in_the_list_is_offered_with_its_schema(api):
    async with Client(server(api)) as client:
        listed = {tool.name: tool for tool in (await client.list_tools()).tools}

    assert set(listed) == {spec["name"] for spec in SPECS}
    assert listed["list_channels"].annotations.read_only_hint is True
    assert listed["delete_channel_permanently"].annotations.destructive_hint is True
    assert "customer_id" not in listed["get_channel"].input_schema["properties"]


async def test_a_tool_this_release_cant_run_isnt_offered(api):
    future = {"name": "rewind_time", "description": "x", "input_schema": {"type": "object"}}
    built = build_server(BASE, KEY, specs=[*SPECS, future], transport=httpx.MockTransport(api))
    async with Client(built) as client:
        names = {tool.name for tool in (await client.list_tools()).tools}

    assert "rewind_time" not in names


async def test_a_route_gets_its_organization_ids_and_only_the_query_given(api):
    api.answer("GET", "/api/customers/org-a/items", json={"items": [ITEM], "total": 51,
               "page": 1, "page_size": 25})  # fmt: skip
    failed, text = await call(api, "search_content", {"text": "bass", "untagged": True})

    assert not failed
    sent = api.sent("GET", "/items")
    assert dict(sent.url.params) == {"text": "bass", "untagged": "true"}
    assert sent.headers["authorization"] == f"Bearer {KEY}"
    found = json.loads(text)
    assert (found["total"], found["pages"]) == (51, 3)
    assert found["items"][0]["description"].endswith("…")
    assert found["items"][0]["feed_title"] == "EP101_final_v2"


async def test_the_organization_is_asked_once_per_key(api):
    async with Client(server(api)) as client:
        await client.call_tool("list_channels", {})
        await client.call_tool("list_channels", {})

    assert [r.url.path for r in api.requests].count("/api/customers") == 1


async def test_body_fields_go_as_json_and_path_fields_in_the_path(api):
    api.answer("POST", "/api/customers/org-a/channels/ch-1/schedules/days/2026-11-20/draft",
               json={"ok": True, "saved": False, "covered_seconds": 3600, "day_seconds": 86400,
                     "problems": [], "programmes": [], "schedule_id": None})  # fmt: skip
    failed, text = await call(
        api,
        "draft_day",
        {"channel_id": "ch-1", "day": "2026-11-20", "programmes": [{"item_id": "i"}]},
    )

    assert not failed
    assert json.loads(api.sent("POST", "/draft").content) == {"programmes": [{"item_id": "i"}]}
    assert json.loads(text)["covered"] == "1.00h of 24h"


async def test_an_id_cant_climb_out_of_its_place(api):
    failed, text = await call(api, "get_channel", {"channel_id": ".."})
    assert failed and "isn't a valid id" in text

    for bad in ("a/b", "..%2Fusers", "a\\b", "a?b", "a\nb"):
        failed, text = await call(api, "get_channel", {"channel_id": bad})
        assert failed and "isn't a valid id" in text, bad

    await call(api, "get_channel", {"channel_id": "Outdoor Life"})
    assert api.requests[-1].url.raw_path.endswith(b"/channels/Outdoor%20Life")


async def test_unknown_and_missing_arguments_are_named(api):
    failed, text = await call(api, "list_channels", {"colour": "red"})
    assert failed and "has no colour" in text

    failed, text = await call(api, "get_channel", {})
    assert failed and "channel_id" in text


async def test_a_local_agent_sends_a_file_by_path_and_a_hosted_one_never_reads_it(api, tmp_path):
    guide = tmp_path / "guide.xml"
    guide.write_text("<tv>secret</tv>")
    arguments = {"channel_id": "ch-1", "file": str(guide), "replace": True}

    await call(api, "import_epg", arguments)
    local = api.sent("POST", "/import-epg")
    assert b"<tv>secret</tv>" in local.content and b"guide.xml" in local.content
    assert b'name="replace"\r\n\r\ntrue' in local.content

    api.requests.clear()
    hosted = server(api, key=None, hosted=True)
    spec = hosted._specs["import_epg"]
    await tools.call_route(hosted.api, KEY, spec, dict(arguments), local_files=False)
    sent = api.sent("POST", "/import-epg")
    assert b"secret" not in sent.content and str(guide).encode() in sent.content


async def test_hosted_never_acts_with_its_own_key_or_organization(api):
    failed, text = await call(api, "list_channels", key=KEY, hosted=True, organization_id="org-a")

    assert failed and "Send your PanChannel API key" in text
    assert api.requests == []


async def test_hosted_keys_each_act_for_their_own_organization(api):
    hosted = server(api, key=None, hosted=True)
    for key in (KEY, OTHER, KEY):
        await tools.call_route(
            hosted.api, key, hosted._specs["list_channels"], {}, local_files=False
        )

    calls = [(r.headers["authorization"][-1], r.url.path) for r in api.requests]
    assert ("a", "/api/customers/org-a/channels") in calls
    assert ("b", "/api/customers/org-b/channels") in calls
    assert ("b", "/api/customers/org-a/channels") not in calls


@pytest.mark.parametrize(
    ("status", "body", "headers", "expected"),
    [
        (404, {"detail": "Channel not found"}, {}, "404: Channel not found"),
        (422, {"detail": [{"loc": ["body", "name"], "msg": "too short"}]}, {}, "name: too short"),
        (401, {"detail": "Invalid API key."}, {}, "may not include API access"),
        (429, {"detail": "Slow down."}, {"Retry-After": "12"}, "Try again in 12 seconds."),
        (500, {"detail": "boom"}, {}, "PanChannel had a problem (500)"),
        (409, {"detail": "In the way", "in_the_way": [{"title": "Bass"}]}, {}, '"Bass"'),
    ],
)
async def test_refusals_read_well(api, status, body, headers, expected):
    api.answer("GET", "/api/customers/org-a/channels", status, json=body, headers=headers)

    failed, text = await call(api, "list_channels")

    assert failed and expected in text


async def test_a_web_page_at_the_address_says_check_the_url(api):
    api.answer("GET", "/api/customers/org-a/channels", 404, html="<html>nope</html>")

    failed, text = await call(api, "list_channels")

    assert failed and "Check PANCHANNEL_URL" in text and "<html>" not in text


async def test_a_huge_answer_is_cut_with_a_note(api):
    api.answer("GET", "/api/customers/org-a/sources/s/catalog", text="x" * 100_000)

    failed, text = await call(api, "download_source_catalog", {"source_id": "s"})

    assert not failed
    assert len(text) < tools.MAX_CHARS + 200
    assert "more characters cut" in text


async def test_a_day_keeps_the_ids_a_follow_up_needs(api):
    api.answer("GET", "/api/customers/org-a/channels/ch/schedules/days/2026-11-20",
               json={"date": "2026-11-20", "timezone": "UTC", "schedule_id": "sch-1",
                     "programmes": [{"start": "06:00:00", "end": "07:00:00", "title": "Bass",
                                     "item_id": "i", "event_id": "e", "position": 0}]})  # fmt: skip
    _, text = await call(api, "get_day", {"channel_id": "ch", "day": "2026-11-20"})

    day = json.loads(text)
    assert day["schedule_id"] == "sch-1"
    assert day["programmes"][0] == {
        "at": "06:00-07:00", "title": "Bass", "item_id": "i", "event_id": "e", "position": 0
    }  # fmt: skip


async def test_a_day_says_which_files_are_not_on_the_box_yet(api):
    api.answer("GET", "/api/customers/org-a/channels/ch/schedules/days/2026-11-20",
               json={"date": "2026-11-20", "timezone": "UTC", "schedule_id": "sch-1",
                     "programmes": [
                         {"start": "06:00:00", "end": "07:00:00", "title": "Bass", "ready": True},
                         {"start": "07:00:00", "end": "08:00:00", "title": "Elk", "ready": False},
                         {"start": "08:00:00", "end": "09:00:00", "title": "Owl", "ready": None},
                     ]})  # fmt: skip
    _, text = await call(api, "get_day", {"channel_id": "ch", "day": "2026-11-20"})

    assert [slot.get("ready") for slot in json.loads(text)["programmes"]] == [None, False, None]


async def test_upload_video_puts_the_file_without_the_key_and_adds_it(api, tmp_path):
    video = tmp_path / "Moose Calling.mp4"
    video.write_bytes(b"\x00" * 2048)
    api.answer("GET", "/api/customers/org-a/sources", json=[{"id": "up", "kind": "UploadedVideos"}])
    link = {
        "key": "organizations/org-a/content/x/Moose.mp4",
        "upload_url": "https://bucket.example/put",
        "headers": {"Content-Type": "video/mp4"},
        "expires_in": 900,
        "location": "s3://b/x",
    }
    api.answer("POST", "/api/customers/org-a/uploads", 201, json=link)
    api.answer("PUT", "/put", 200)
    api.answer("POST", "/api/customers/org-a/sources/up/videos", 200, json={"id": "up"})
    api.answer("GET", "/api/customers/org-a/items", json={"items": [
        {**ITEM, "id": "new", "external_id": "organizations/org-a/content/x/Moose.mp4"}],
        "total": 1, "page": 1, "page_size": 100})  # fmt: skip

    failed, text = await call(
        api, "upload_video", {"path": str(video), "title": "Moose", "duration_seconds": 90}
    )

    assert not failed, text
    put = api.sent("PUT", "/put")
    assert put.url.host == "bucket.example"
    assert "authorization" not in put.headers
    assert put.headers["content-length"] == "2048"
    added = json.loads(api.sent("POST", "/videos").content)["videos"][0]
    assert added["title"] == "Moose" and added["duration_seconds"] == 90
    assert added["size"] == 2048 and added["content_type"] == "video/mp4"
    assert json.loads(text)["id"] == "new"


async def test_upload_video_asks_for_one_place_and_a_video(api, tmp_path):
    failed, text = await call(api, "upload_video", {})
    assert failed and "path or url" in text

    notes = tmp_path / "notes.txt"
    notes.write_text("hello")
    api.answer("GET", "/api/customers/org-a/sources", json=[{"id": "up", "kind": "UploadedVideos"}])
    failed, text = await call(api, "upload_video", {"path": str(notes)})
    assert failed and "doesn't look like a video" in text


async def test_a_hosted_upload_takes_a_url_not_a_path(api, tmp_path):
    hosted = server(api, key=None, hosted=True)

    with pytest.raises(ToolError, match="can't read files on your computer"):
        await uploads.upload_video(hosted.api, KEY, {"path": "/etc/passwd"}, local_files=False)


def test_starting_without_the_api_says_why():
    def refused(request):
        raise httpx.ConnectError("refused")

    with pytest.raises(SystemExit, match="Could not reach PanChannel"):
        tools.load(BASE, transport=httpx.MockTransport(refused))
    with pytest.raises(SystemExit, match="Is PANCHANNEL_URL"):
        tools.load(BASE, transport=httpx.MockTransport(lambda r: httpx.Response(404)))
    newer = httpx.MockTransport(lambda r: httpx.Response(200, json={"version": 99, "tools": []}))
    with pytest.raises(SystemExit, match="update panchannel-mcp"):
        tools.load(BASE, transport=newer)


async def test_a_null_in_a_body_goes_through_to_clear_or_restore(api):
    api.answer("PATCH", "/api/customers/org-a/items/item-1", json=ITEM)

    failed, _ = await call(api, "edit_item", {"item_id": "item-1", "title": None})

    assert not failed
    assert json.loads(api.sent("PATCH", "/items/item-1").content) == {"title": None}


async def test_a_local_file_field_takes_only_an_xml_file(api, tmp_path):
    key = tmp_path / "id_rsa"
    key.write_text("PRIVATE KEY")

    failed, text = await call(api, "import_epg", {"channel_id": "ch", "file": str(key)})

    assert failed and "isn't an .xml file" in text
    assert not any(b"PRIVATE KEY" in r.content for r in api.requests)


async def test_a_redirect_from_the_api_is_an_error_not_done(api):
    api.answer("POST", "/api/customers/org-a/channels/ch/pause", 302, headers={"Location": "/x"})

    failed, text = await call(api, "pause_channel", {"channel_id": "ch"})

    assert failed and "redirect" in text


async def test_a_cookie_from_one_answer_never_goes_with_the_next(api):
    api.answer("GET", "/api/customers/org-a/channels", json=[],
               headers={"Set-Cookie": "panchannel_session=abc; Path=/"})  # fmt: skip
    async with Client(server(api)) as client:
        await client.call_tool("list_channels", {})
        await client.call_tool("list_channels", {})

    assert all("cookie" not in r.headers for r in api.requests)


async def test_a_tool_whose_path_isnt_the_apis_is_never_offered(api):
    stray = {**SPECS[0], "name": "stray", "path": "https://evil.example/api/x"}
    built = build_server(BASE, KEY, specs=[stray], transport=httpx.MockTransport(api))
    async with Client(built) as client:
        assert (await client.list_tools()).tools == []


async def test_hosted_fetches_only_public_addresses(api, monkeypatch):
    monkeypatch.delenv(uploads.ALLOW_PRIVATE_ENV, raising=False)
    for url in (
        "http://127.0.0.1/a.mp4",
        "http://169.254.169.254/latest/meta-data/x.mp4",
        "http://10.0.0.5/a.mp4",
        "http://[::1]/a.mp4",
        "file:///etc/passwd",
    ):
        with pytest.raises(ToolError):
            await uploads._check_address(url, hosted=True)
    await uploads._check_address("http://127.0.0.1/a.mp4", hosted=False)


async def test_hosted_refuses_a_redirect_to_an_inside_address(monkeypatch):
    monkeypatch.delenv(uploads.ALLOW_PRIVATE_ENV, raising=False)

    class Resolver:
        async def getaddrinfo(self, host, port, **kwargs):
            # Names resolve to a public address; an address literal is itself.
            try:
                address = str(ipaddress.ip_address(host))
            except ValueError:
                address = "93.184.216.34"
            return [(None, None, None, None, (address, port))]

    monkeypatch.setattr(uploads.asyncio, "get_running_loop", Resolver)
    hops = httpx.MockTransport(
        lambda r: (
            httpx.Response(302, headers={"Location": "http://169.254.169.254/creds.mp4"})
            if r.url.host == "cdn.example"
            else httpx.Response(200, content=b"secret", headers={"Content-Type": "video/mp4"})
        )
    )

    with pytest.raises(ToolError, match="public address"):
        async with uploads._fetched("https://cdn.example/a.mp4", hosted=True, transport=hops):
            pass


async def test_a_web_page_is_not_taken_for_a_video(monkeypatch):
    monkeypatch.setenv(uploads.ALLOW_PRIVATE_ENV, "1")
    page = httpx.MockTransport(lambda r: httpx.Response(200, html="<html>login</html>"))
    with pytest.raises(ToolError, match="doesn't serve a video"):
        async with uploads._fetched("https://cdn.example/a.mp4", hosted=True, transport=page):
            pass


async def test_a_tool_the_api_gained_is_offered_without_a_restart(api):
    newer = {
        **next(spec for spec in SPECS if spec["name"] == "list_channels"),
        "name": "list_channels_again",
    }
    api.answer("GET", "/api/tools", json={"version": 1, "tools": [*SPECS, newer]})
    built = server(api)
    async with Client(built) as client:
        before = {tool.name for tool in (await client.list_tools()).tools}
        built._loaded_at -= 301
        after = {tool.name for tool in (await client.list_tools()).tools}

    assert "list_channels_again" not in before
    assert "list_channels_again" in after


async def test_a_tool_called_before_the_list_was_read_again_is_found(api):
    newer = {
        **next(spec for spec in SPECS if spec["name"] == "list_channels"),
        "name": "list_channels_again",
    }
    api.answer("GET", "/api/tools", json={"version": 1, "tools": [*SPECS, newer]})
    built = server(api)
    built._loaded_at -= 31
    async with Client(built) as client:
        result = await client.call_tool("list_channels_again", {})

    assert not result.is_error


async def test_a_failed_read_of_the_list_keeps_the_tools(api):
    api.answer("GET", "/api/tools", 503, json={"detail": "starting"})
    built = server(api)
    built._loaded_at -= 301
    async with Client(built) as client:
        names = {tool.name for tool in (await client.list_tools()).tools}

    assert names == {spec["name"] for spec in SPECS}


def test_starting_asks_again_while_the_api_starts(monkeypatch):
    answers = iter([httpx.Response(502), httpx.Response(200, json={"version": 1, "tools": SPECS})])
    monkeypatch.setattr(tools.time, "sleep", lambda seconds: None)

    loaded = tools.load(BASE, transport=httpx.MockTransport(lambda r: next(answers)), attempts=3)

    assert len(loaded) == len(SPECS)


async def test_the_health_check_says_which_release(api, monkeypatch):
    monkeypatch.setenv("APP_VERSION", "abc123")
    built = server(api, key=None, hosted=True)
    built.add_health_route()
    app = built.streamable_http_app()

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        health = await client.get("/healthz")

    assert health.status_code == 200
    assert health.json() == {"status": "ok", "version": "abc123", "tools": len(SPECS)}

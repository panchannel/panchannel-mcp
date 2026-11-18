"""upload_video: a video into the organization's library, the way the dashboard does it.

A link to the organization's storage, the file put there (never with the API key), then the file
added to an uploads folder as an item. Each step is an API call under the caller's key, so it
counts against the organization's storage limit and shows in its API usage.

Hosted, a URL is fetched by this server on the caller's behalf, so it must be a public address:
never one inside the server's own network (cloud metadata, internal services), checked before
connecting, on every redirect, and against the address actually connected to.
"""

from __future__ import annotations

import asyncio
import contextlib
import ipaddress
import json
import mimetypes
import os
import shutil
import socket
import tempfile
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urljoin, urlparse

import httpx
from mcp.server.mcpserver.exceptions import ToolError

from panchannel_mcp import shapes
from panchannel_mcp.api import UPLOAD_TIMEOUT, USER_AGENT, ApiError, PanChannel
from panchannel_mcp.tools import segment

UPLOADS = "UploadedVideos"
CHUNK = 1024 * 1024
LOCAL_MAX_BYTES = 20 * 1024**3
HOSTED_MAX_BYTES = 5 * 1024**3
FETCH_SECONDS = 30 * 60
MAX_REDIRECTS = 5
PROBE_SECONDS = 30
# Development only: lets a hosted server fetch from its own machine or network.
ALLOW_PRIVATE_ENV = "PANCHANNEL_ALLOW_PRIVATE_URLS"


def _public(address: str) -> bool:
    ip = ipaddress.ip_address(address.split("%", 1)[0])
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return ip.is_global and not ip.is_multicast


def _private_allowed(hosted: bool) -> bool:
    return not hosted or os.environ.get(ALLOW_PRIVATE_ENV) == "1"


async def _check_address(url: str, hosted: bool) -> None:
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ToolError("url must be an http(s) address.")
    if _private_allowed(hosted):
        return
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    try:
        found = await asyncio.get_running_loop().getaddrinfo(
            parsed.hostname, port, type=socket.SOCK_STREAM
        )
    except OSError:
        raise ToolError(f"Could not find {parsed.hostname}.") from None
    if not found or not all(_public(str(entry[4][0])) for entry in found):
        raise ToolError("url must be a public address on the internet.")


def _check_peer(response: httpx.Response, hosted: bool) -> None:
    """The address really connected to, in case the name now points somewhere else."""
    if _private_allowed(hosted):
        return
    stream = response.extensions.get("network_stream")
    peer = stream.get_extra_info("server_addr") if stream is not None else None
    if peer and not _public(str(peer[0])):
        raise ToolError("url must be a public address on the internet.")


def _check_kind(response: httpx.Response) -> None:
    kind = response.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if kind and not kind.startswith("video/") and kind != "application/octet-stream":
        raise ToolError(f"That address doesn't serve a video: it says {kind}.")


@asynccontextmanager
async def _fetched(
    url: str, *, hosted: bool, transport: httpx.AsyncBaseTransport | None
) -> AsyncIterator[Path]:
    """A video from a URL, kept in a temporary file only while it uploads."""
    name = Path(unquote(urlparse(url).path)).name or "video.mp4"
    limit = HOSTED_MAX_BYTES if hosted else LOCAL_MAX_BYTES
    with tempfile.TemporaryDirectory(prefix="panchannel-mcp-") as folder:
        target = Path(folder) / name
        try:
            async with (
                asyncio.timeout(FETCH_SECONDS),
                httpx.AsyncClient(
                    timeout=UPLOAD_TIMEOUT,
                    follow_redirects=False,
                    headers={"User-Agent": USER_AGENT},
                    transport=transport,
                ) as client,
            ):
                await _download(client, url, target, hosted=hosted, limit=limit)
        except TimeoutError:
            raise ToolError("Fetching the video took over 30 minutes.") from None
        except httpx.HTTPError as error:
            raise ToolError(f"Could not fetch {url}: {error}") from None
        yield target


async def _download(
    client: httpx.AsyncClient, url: str, target: Path, *, hosted: bool, limit: int
) -> None:
    current = url
    for _ in range(MAX_REDIRECTS + 1):
        await _check_address(current, hosted)
        async with client.stream("GET", current) as response:
            _check_peer(response, hosted)
            if response.is_redirect:
                current = urljoin(current, response.headers.get("location", ""))
                continue
            if response.status_code >= 400:
                raise ToolError(f"{url} answered {response.status_code}.")
            _check_kind(response)
            size = 0
            with target.open("wb") as out:
                async for chunk in response.aiter_bytes(CHUNK):
                    size += len(chunk)
                    if size > limit:
                        raise ToolError(f"The video is over {limit // 1024**3} GB.")
                    out.write(chunk)
            return
    raise ToolError("That address redirects too many times.")


async def _chunks(path: Path) -> AsyncIterator[bytes]:
    """The file a piece at a time, so a large one never sits in memory."""
    with path.open("rb") as body:
        while chunk := body.read(CHUNK):
            yield chunk


def _content_type(path: Path) -> str:
    kind = mimetypes.guess_type(path.name)[0] or ""
    if not kind.startswith("video/"):
        raise ToolError(f"{path.name} doesn't look like a video (by its name).")
    return kind


async def _duration(path: Path) -> int | None:
    """The length with ffprobe, when it is installed: the file itself only, never a URL inside
    it, and not for long. Else the API reads it, or leaves it."""
    ffprobe = shutil.which("ffprobe")
    if ffprobe is None:
        return None
    process = await asyncio.create_subprocess_exec(
        ffprobe,
        "-v",
        "error",
        "-protocol_whitelist",
        "file",
        "-show_entries",
        "format=duration",
        "-of",
        "json",
        str(path),
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL,
    )
    try:
        out, _ = await asyncio.wait_for(process.communicate(), PROBE_SECONDS)
    except TimeoutError:
        with contextlib.suppress(ProcessLookupError):
            process.kill()
        await process.wait()
        return None
    try:
        seconds = float(json.loads(out)["format"]["duration"])
    except (ValueError, KeyError, TypeError):
        return None
    return max(1, round(seconds))


async def _folder(api: PanChannel, key: str, organization: str, source_id: str | None) -> str:
    base = f"/api/customers/{organization}/sources"
    if source_id:
        found = await api.call(key, "GET", f"{base}/{segment('source_id', source_id)}")
        if found.get("kind") != UPLOADS:
            raise ToolError(f"{source_id} isn't an uploads folder: it's {found.get('kind')}.")
        return str(found["id"])
    for source in await api.call(key, "GET", base):
        if source.get("kind") == UPLOADS:
            return str(source["id"])
    made = await api.call(key, "POST", base, json={"kind": UPLOADS, "config": {"label": "Uploads"}})
    return str(made["id"])


async def upload_video(
    api: PanChannel,
    key: str,
    arguments: dict[str, Any],
    *,
    local_files: bool,
    transport: httpx.AsyncBaseTransport | None = None,
) -> dict[str, Any]:
    path, url = arguments.get("path"), arguments.get("url")
    if bool(path) == bool(url):
        raise ToolError("Give path or url, one of them.")
    hosted = not local_files
    if path and hosted:
        raise ToolError(
            "This server is hosted, so it can't read files on your computer. Give a url instead."
        )
    if url:
        async with _fetched(str(url), hosted=hosted, transport=transport) as fetched:
            return await _send(api, key, fetched, arguments)
    local = Path(str(path)).expanduser()
    if not local.is_file():
        raise ToolError(f"There is no file at {local}.")
    return await _send(api, key, local, arguments)


async def _send(api: PanChannel, key: str, path: Path, arguments: dict[str, Any]) -> dict[str, Any]:
    size = path.stat().st_size
    if size == 0:
        raise ToolError(f"{path.name} is empty.")
    kind = _content_type(path)
    organization = await api.organization(key)
    folder = await _folder(api, key, organization, arguments.get("source_id"))
    base = f"/api/customers/{organization}"
    link = await api.call(
        key,
        "POST",
        f"{base}/uploads",
        json={"kind": "content", "filename": path.name, "content_type": kind, "size": size},
    )
    headers = {**(link.get("headers") or {"Content-Type": kind}), "Content-Length": str(size)}
    await api.put_file(link["upload_url"], _chunks(path), headers)
    duration = arguments.get("duration_seconds") or await _duration(path)
    video: dict[str, Any] = {
        "storage_key": link["key"],
        "location": link["location"],
        "filename": path.name,
        "content_type": kind,
        "size": size,
    }
    if arguments.get("title"):
        video["title"] = arguments["title"]
    if duration:
        video["duration_seconds"] = int(duration)
    await api.call(key, "POST", f"{base}/sources/{folder}/videos", json={"videos": [video]})
    found = await api.call(
        key, "GET", f"{base}/items", params={"source_id": folder, "page_size": 100}
    )
    for row in found.get("items", []):
        if row.get("external_id") == link["key"]:
            return shapes.item(row, full=True)
    raise ApiError("The video was added, but it doesn't show in the library yet.")

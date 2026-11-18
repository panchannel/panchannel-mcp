"""The tools come from the API itself (``GET /api/tools``): every organization route, named and
described for a model, each with the JSON schema of what it takes. A call goes to its route
with the caller's key, so the API decides what is allowed, exactly as for any other client.
"""

from __future__ import annotations

import contextlib
import json
import re
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import Tool, ToolAnnotations

from panchannel_mcp import shapes
from panchannel_mcp.api import USER_AGENT, PanChannel

TOOLS_PATH = "/api/tools"
SUPPORTED_VERSION = 1
# The most an answer may put in the agent's context. The rest is cut with a note.
MAX_CHARS = 40_000
MAX_LOCAL_FILE = 10 * 1024 * 1024
PLACEHOLDER = re.compile(r"\{(\w+)\}")


def load(
    base_url: str,
    *,
    transport: httpx.BaseTransport | None = None,
    attempts: int = 1,
    wait: float = 3.0,
) -> list[dict[str, Any]]:
    """The tool list, read at start. Without it the server has nothing to offer. Hosted, the API
    may be starting at the same moment, so it is asked again a few times before giving up."""
    url = base_url.rstrip("/") + TOOLS_PATH
    for attempt in range(1, attempts + 1):
        try:
            with httpx.Client(
                timeout=httpx.Timeout(20.0), headers={"User-Agent": USER_AGENT}, transport=transport
            ) as client:
                response = client.get(url)
        except httpx.HTTPError as error:
            if attempt < attempts:
                time.sleep(wait)
                continue
            raise SystemExit(f"Could not reach PanChannel at {base_url}: {error}") from None
        if response.status_code >= 500 and attempt < attempts:
            time.sleep(wait)
            continue
        if response.status_code != 200:
            raise SystemExit(
                f"{url} answered {response.status_code}. Is PANCHANNEL_URL your dashboard address?"
            )
        return parse(response, url)
    raise SystemExit(f"Could not read {url}.")  # pragma: no cover


def parse(response: httpx.Response, url: str) -> list[dict[str, Any]]:
    try:
        body = response.json()
    except ValueError:
        raise SystemExit(f"{url} didn't answer with a tool list.") from None
    if body.get("version", 0) > SUPPORTED_VERSION:
        raise SystemExit("This PanChannel is newer than this server: update panchannel-mcp.")
    return list(body["tools"])


def as_mcp(spec: dict[str, Any]) -> Tool:
    marks = spec.get("annotations") or {}
    return Tool(
        name=spec["name"],
        title=spec.get("title"),
        description=spec["description"],
        input_schema=spec["input_schema"],
        annotations=ToolAnnotations(
            title=spec.get("title"),
            read_only_hint=bool(marks.get("read_only")),
            destructive_hint=bool(marks.get("destructive")),
            idempotent_hint=bool(marks.get("idempotent")),
            open_world_hint=False,
        ),
    )


def check(spec: dict[str, Any], arguments: dict[str, Any]) -> dict[str, Any]:
    """Names and presence only: the API checks the values and says what is wrong."""
    schema = spec["input_schema"]
    known = schema.get("properties", {})
    unknown = sorted(set(arguments) - set(known))
    if unknown:
        takes = ", ".join(sorted(known)) or "nothing"
        raise ToolError(f"{spec['name']} has no {', '.join(unknown)}. It takes: {takes}.")
    missing = [name for name in schema.get("required", []) if arguments.get(name) is None]
    if missing:
        raise ToolError(f"{spec['name']} needs {', '.join(missing)}.")
    # A null stays: in a body it means "clear it" or "back to the provider's".
    return dict(arguments)


def segment(name: str, value: Any) -> str:
    """One path segment. An id never holds a slash, a percent sign or a control character, so one
    that does is refused rather than encoded (servers decode before routing)."""
    text = str(value).strip()
    if (
        not text
        or text in {".", ".."}
        or any(c in text for c in "/\\%?#")
        or any(ord(c) < 32 or ord(c) == 127 for c in text)
    ):
        raise ToolError(f"{name} isn't a valid id.")
    return quote(text, safe="")


def _query(value: Any) -> Any:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, list):
        return [_query(item) for item in value]
    return value


def _form(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (dict, list)):
        return json.dumps(value)
    return str(value)


def _file(name: str, value: str, *, local_files: bool) -> tuple[str, bytes, str]:
    """A path to a local file (only when this server runs on the agent's own computer), else
    the file's contents as text."""
    looks_like_path = "\n" not in value and "<" not in value and len(value) < 1024
    if local_files and looks_like_path:
        path = Path(value).expanduser()
        if path.is_file():
            # Every file a route takes is a guide or a catalog: nothing else on disk goes out.
            if path.suffix.lower() != ".xml":
                raise ToolError(f"{path.name} isn't an .xml file.")
            if path.stat().st_size > MAX_LOCAL_FILE:
                raise ToolError(f"{path.name} is over 10 MB.")
            return path.name, path.read_bytes(), "application/xml"
    return f"{name}.xml", value.encode(), "application/xml"


async def call_route(
    api: PanChannel,
    key: str,
    spec: dict[str, Any],
    arguments: dict[str, Any],
    *,
    local_files: bool,
) -> Any:
    given = check(spec, arguments)
    path = spec["path"]
    if "{customer_id}" in path:
        path = path.replace("{customer_id}", quote(await api.organization(key), safe=""))
    for name in spec.get("path_params", []):
        path = path.replace("{" + name + "}", segment(name, given.pop(name)))
    if PLACEHOLDER.search(path):
        raise ToolError(f"{spec['name']} needs {', '.join(PLACEHOLDER.findall(path))}.")
    params = {
        name: _query(value)
        for name in spec.get("query_params", [])
        if (value := given.pop(name, None)) is not None
    }
    kwargs: dict[str, Any] = {"params": params} if params else {}
    body = spec.get("body")
    if body and body["type"] == "json":
        if body["nested"]:
            if "body" in given:
                kwargs["json"] = given.pop("body")
        else:
            kwargs["json"] = {name: given.pop(name) for name in body["fields"] if name in given}
    elif body and body["type"] == "multipart":
        files = {
            name: _file(name, str(value), local_files=local_files)
            for name in body["files"]
            if (value := given.pop(name, None)) is not None
        }
        data = {
            name: _form(value)
            for name in body["fields"]
            if (value := given.pop(name, None)) is not None
        }
        if files:
            kwargs["files"] = files
        if data:
            kwargs["data"] = data
    return await api.call(key, spec["method"], path, **kwargs)


def render(name: str, result: Any) -> str:
    """Shaped where a smaller answer serves the agent better, as compact JSON, and capped."""
    shaper: Callable[[Any], Any] | None = shapes.SHAPES.get(name)
    if shaper is not None and result is not None:
        # An answer of another shape than expected goes as it came.
        with contextlib.suppress(KeyError, TypeError, ValueError, AttributeError):
            result = shaper(result)
    if result is None:
        text = "Done."
    elif isinstance(result, str):
        text = result
    else:
        text = json.dumps(result, ensure_ascii=False, separators=(",", ":"), default=str)
    if len(text) > MAX_CHARS:
        cut = len(text) - MAX_CHARS
        text = (
            text[:MAX_CHARS]
            + f"\n[{cut} more characters cut. Ask for less: a filter, a smaller page, or one item.]"
        )
    return text

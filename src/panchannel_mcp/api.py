"""A small client for the PanChannel public API: the only thing this server talks to.

Every call carries the caller's own organization API key (``Authorization: Bearer pc_live_...``),
so an agent can do exactly what that key can, under the same rules, rate limits and request log
as any other API call. Keys are never kept beyond the call, and never sent anywhere but the API.
"""

from __future__ import annotations

import hashlib
import json
from collections import OrderedDict
from http.cookiejar import DefaultCookiePolicy
from typing import Any

import httpx

from panchannel_mcp import __version__

TIMEOUT = httpx.Timeout(60.0, connect=10.0)
UPLOAD_TIMEOUT = httpx.Timeout(600.0, connect=10.0)
USER_AGENT = f"panchannel-mcp/{__version__}"
# Organizations remembered by key digest, so a hosted server doesn't ask on every call.
ORGANIZATIONS_KEPT = 1024


class ApiError(Exception):
    """A call the API refused, or couldn't take: the message is for the agent to read."""


class PanChannel:
    """One per server, shared by every key that uses it."""

    def __init__(
        self,
        base_url: str,
        *,
        organization_id: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ):
        self.base_url = base_url.rstrip("/")
        self._organization_id = organization_id
        self._transport = transport
        self._http: httpx.AsyncClient | None = None
        self._organizations: OrderedDict[str, str] = OrderedDict()

    def _client(self) -> httpx.AsyncClient:
        if self._http is None:
            # Shared by every caller, so it keeps no cookies: one caller's must never ride on
            # another's call.
            self._http = httpx.AsyncClient(
                base_url=self.base_url,
                headers={"User-Agent": USER_AGENT},
                timeout=TIMEOUT,
                transport=self._transport,
            )
            self._http.cookies.jar.set_policy(DefaultCookiePolicy(allowed_domains=[]))
        return self._http

    async def aclose(self) -> None:
        if self._http is not None:
            await self._http.aclose()
            self._http = None

    async def call(self, key: str, method: str, path: str, **kwargs: Any) -> Any:
        """JSON back as data, anything else (a feed, a catalog) as text."""
        headers = {"Authorization": f"Bearer {key}", **kwargs.pop("headers", {})}
        try:
            response = await self._client().request(method, path, headers=headers, **kwargs)
        except httpx.TimeoutException:
            raise ApiError("PanChannel took too long to answer. Try again in a moment.") from None
        except httpx.HTTPError as error:
            raise ApiError(f"Could not reach PanChannel at {self.base_url}: {error}") from None
        if response.status_code >= 400:
            raise ApiError(reason(response))
        if response.status_code >= 300:
            raise ApiError(
                f"PanChannel answered {response.status_code} (a redirect). Is PANCHANNEL_URL the "
                "dashboard address, with https?"
            )
        if not response.content:
            return None
        if "json" in response.headers.get("content-type", ""):
            return response.json()
        return response.text

    async def tool_list(self) -> Any:
        """The tool list, which needs no key."""
        try:
            response = await self._client().get("/api/tools")
        except httpx.HTTPError as error:
            raise ApiError(f"Could not reach PanChannel at {self.base_url}: {error}") from None
        if response.status_code != 200:
            raise ApiError(reason(response))
        return response.json()

    async def organization(self, key: str) -> str:
        """The organization the key acts for: asked once per key, unless it was given."""
        if self._organization_id:
            return self._organization_id
        digest = hashlib.sha256(key.encode()).hexdigest()
        if digest in self._organizations:
            self._organizations.move_to_end(digest)
            return self._organizations[digest]
        organizations = await self.call(key, "GET", "/api/customers")
        if not isinstance(organizations, list) or not organizations:
            raise ApiError("This API key has no organization.")
        found = str(organizations[0]["id"])
        self._organizations[digest] = found
        while len(self._organizations) > ORGANIZATIONS_KEPT:
            self._organizations.popitem(last=False)
        return found

    async def put_file(self, url: str, content: Any, headers: dict[str, str]) -> None:
        """A file to the storage link the API gave: never with the API key, which is for the API
        alone. A link on the API's own host (local development) is joined to it."""
        target = url if url.startswith(("http://", "https://")) else self.base_url + url
        try:
            async with httpx.AsyncClient(
                timeout=UPLOAD_TIMEOUT, transport=self._transport
            ) as client:
                response = await client.put(target, content=content, headers=headers)
        except httpx.HTTPError as error:
            raise ApiError(f"The upload didn't go through: {error}") from None
        if response.status_code >= 400:
            raise ApiError(f"Storage refused the upload ({response.status_code}).")


def reason(response: httpx.Response) -> str:
    """The API's own reason, with what the agent can do about it."""
    status = response.status_code
    try:
        body: Any = response.json()
    except ValueError:
        body = None
    detail: Any = body.get("detail") if isinstance(body, dict) else None
    # What else the refusal names (items in the way, programmes not in Content): the agent needs it.
    extra = {k: v for k, v in body.items() if k != "detail"} if isinstance(body, dict) else {}
    if isinstance(detail, list):  # a validation error: say which field and why
        detail = ". ".join(
            f"{'.'.join(str(part) for part in d.get('loc', [])[1:])}: {d.get('msg')}"
            for d in detail
            if isinstance(d, dict)
        )
    elif isinstance(detail, dict):
        detail = detail.get("message") or str(detail)
    if detail:
        text = str(detail).strip()
    elif "html" in response.headers.get("content-type", ""):
        page = "a web page, not the PanChannel API. Check PANCHANNEL_URL."
        text = f"{response.reason_phrase}: {page}"
    else:
        text = response.text[:500] or response.reason_phrase
    if extra:
        text += " " + json.dumps(extra, ensure_ascii=False, default=str)[:4000]
    if status == 401:
        if text.rstrip(".") == "Invalid API key":
            return (
                "The API key was refused. It may be mistyped, revoked or expired, or the "
                "organization's plan may not include API access."
            )
        return f"The API key was refused: {text}"
    if status == 429:
        wait = response.headers.get("retry-after")
        hint = f" Try again in {wait} seconds." if wait and "again" not in text else ""
        return f"Too many requests: {text}{hint}"
    if status >= 500:
        return f"PanChannel had a problem ({status}). Try again later."
    return f"{status}: {text}"

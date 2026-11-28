"""Smaller answers for the tools an agent calls most: enough to judge and act on, small enough to
list many. Every id a follow-up call needs stays. Any other tool's answer goes as the API gave it.
"""

from __future__ import annotations

from typing import Any

DESCRIPTION_PREVIEW = 300


def item(row: dict[str, Any], *, full: bool = False) -> dict[str, Any]:
    meta = row.get("metadata") or {}
    description = row.get("description") or ""
    out: dict[str, Any] = {
        "id": row["id"],
        "title": row["title"],
        "tags": row.get("tags", []),
        "duration_seconds": row.get("duration_seconds"),
        "status": row.get("status"),
        "kind": row.get("kind_label") or row.get("kind"),
        "source": row.get("source_name"),
        "source_id": row.get("source_id"),
        "added": row.get("created_at"),
    }
    if row.get("feed_title") and row["feed_title"] != row["title"]:
        out["feed_title"] = row["feed_title"]
    if full:
        out["description"] = description or None
        if row.get("feed_description") and row["feed_description"] != description:
            out["feed_description"] = row["feed_description"]
        for name in ("keywords", "categories", "credits", "rating", "author"):
            if meta.get(name):
                out[name] = meta[name]
        out["published"] = row.get("published_at")
        out["thumbnail_url"] = row.get("thumbnail_url")
        out["skip_reason"] = row.get("skip_reason")
    else:
        if description:
            out["description"] = (
                description
                if len(description) <= DESCRIPTION_PREVIEW
                else description[:DESCRIPTION_PREVIEW] + "…"
            )
        if meta.get("keywords"):
            out["keywords"] = meta["keywords"]
    return {key: value for key, value in out.items() if value not in (None, [], "")}


def page(found: dict[str, Any]) -> dict[str, Any]:
    size = found.get("page_size") or len(found["items"]) or 1
    return {
        "total": found["total"],
        "page": found.get("page", 1),
        "pages": -(-found["total"] // size),
        "items": [item(row) for row in found["items"]],
    }


def channel(row: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {key: row[key] for key in ("id", "name", "timezone") if row.get(key)}
    if row.get("description"):
        out["description"] = row["description"]
    out["on_a_box"] = bool(row.get("box_id"))
    if row.get("paused_at"):
        out["paused"] = True
    if row.get("archived_at"):
        out["archived"] = True
    if row.get("ad_breaks_enabled"):
        out["ad_breaks"] = f"{row['ad_break_seconds']}s every {row['ad_break_every_minutes']} min"
    return out


def _clock(value: str) -> str:
    """HH:MM, with the seconds when there are any: a short clip must not read as no time."""
    whole = value[:8]
    return whole[:5] if whole.endswith(":00") or len(whole) < 8 else whole


def slot(row: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {
        "at": f"{_clock(row['start'])}-{_clock(row['end'])}",
        "title": row["title"],
    }
    if row.get("kind") and row["kind"] != "programme":
        out["kind"] = row["kind"]
    for name in ("item_id", "event_id", "cut_seconds"):
        if row.get(name):
            out[name] = row[name]
    if row.get("position") is not None:
        out["position"] = row["position"]
    if row.get("pinned"):
        out["pinned"] = True
    # Only when its file isn't on the box yet: then it would air black.
    if row.get("ready") is False:
        out["ready"] = False
    return {key: value for key, value in out.items() if value is not None}


def day(found: dict[str, Any]) -> dict[str, Any]:
    return {
        "date": found["date"],
        "timezone": found["timezone"],
        "schedule_id": found.get("schedule_id"),
        "programmes": [slot(row) for row in found["programmes"]],
    }


def draft(found: dict[str, Any]) -> dict[str, Any]:
    return {
        "ok": found["ok"],
        "saved": found["saved"],
        "schedule_id": found.get("schedule_id"),
        "covered": f"{found['covered_seconds'] / 3600:.2f}h of {found['day_seconds'] / 3600:.0f}h",
        "problems": [{k: v for k, v in p.items() if v is not None} for p in found["problems"]],
        "programmes": [slot(row) for row in found["programmes"]],
    }


def sources(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {
            "id": row["id"],
            "name": (row.get("config") or {}).get("label") or row.get("kind"),
            "kind": row.get("kind"),
            "items": row.get("item_count", 0),
            "playable": row.get("playable_count", 0),
            "last_import": row.get("last_import_at"),
        }
        for row in rows
    ]


def filled(rows: list[dict[str, Any]]) -> dict[str, Any]:
    return {"filled": [{"date": row["broadcast_date"], "schedule_id": row["id"]} for row in rows]}


SHAPES: dict[str, Any] = {
    "search_content": page,
    "get_item": lambda row: item(row, full=True),
    "edit_item": lambda row: item(row, full=True),
    "tag_items": lambda rows: {"changed": len(rows), "items": [item(row) for row in rows]},
    "list_sources": sources,
    "list_channels": lambda rows: [channel(row) for row in rows],
    "create_channel": channel,
    "get_day": day,
    "draft_day": draft,
    "fill_days": filled,
}

"""``panchannel-mcp``: over stdio for a local agent (Claude Code, Claude Desktop), or over HTTP for
many organizations, each request bringing its own key."""

from __future__ import annotations

import argparse
import logging

from panchannel_mcp.server import from_environment


def main() -> None:
    parser = argparse.ArgumentParser(prog="panchannel-mcp", description=__doc__)
    parser.add_argument("--http", action="store_true", help="serve streamable HTTP, not stdio")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    logging.getLogger("httpx").setLevel(logging.WARNING)  # not a line per API call
    server = from_environment(hosted=args.http)
    if args.http:
        server.add_health_route()
        server.run("streamable-http", host=args.host, port=args.port)
    else:
        server.run()


if __name__ == "__main__":
    main()

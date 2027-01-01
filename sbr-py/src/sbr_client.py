"""Pure-Python client for the Sportsbook Review GraphQL endpoint.

This module ports the query builders and transport from mcranford86/PySBR
(https://github.com/mcranford86/PySBR) so they run inside a Cloudflare
Python Worker without external packages such as gql, pandas or fake-useragent.

PySBR targets the BookmakersReview odds-v2 GraphQL service. The endpoint and
headers below match the most current PySBR documentation and examples.
"""

import json
import urllib.request

PY_SBR_ENDPOINT = "https://ms.production-us-east-1.bookmakersreview.com/ms-odds-v2/odds-v2-service"

PY_SBR_HEADERS = {
    "Content-Type": "application/json",
    "Accept": "application/json, text/plain, */*",
    "Accept-Encoding": "gzip, deflate, br",
    "Accept-Language": "en-GB,en-US;q=0.9,en;q=0.8",
    "Connection": "keep-alive",
    "site-domain": "bmrodds-com",
    "Origin": "https://www.bookmakersreview.com/",
    "Referer": "https://www.bookmakersreview.com/",
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/131.0 Safari/537.36"
    ),
}


def build_sportsbooks_query(site_id=5, domain_id=1):
    return (
        "query { sportsbooks(sitid: %d, did: %d, enabled: true) "
        "{ sbid paid nam } }" % (int(site_id), int(domain_id))
    )


def build_events_query(start_ms, end_ms, league_ids, limit=80):
    lids = [int(x) for x in (league_ids or []) if str(x).strip().lstrip("-").isdigit()]
    lid_arg = ", lid: [%s]" % ", ".join(str(x) for x in lids) if lids else ""
    return (
        "query { events(dt: {between: [%d, %d]}%s, limit: %d) "
        "{ eid dt lid seid des league { nam } participants { partid ih source { "
        "... on Team { nam abbr } ... on Player { fn lnam } } } } }"
        % (int(start_ms), int(end_ms), lid_arg, int(limit or 80))
    )


def build_current_lines_query(event_ids, market_type_ids, paid_ids):
    eids = [int(x) for x in (event_ids or [])]
    mtids = [int(x) for x in (market_type_ids or [])]
    paids = [int(x) for x in (paid_ids or [])]
    args = ["eid: [%s]" % ", ".join(str(x) for x in eids)]
    if mtids:
        args.append("mtid: [%s]" % ", ".join(str(x) for x in mtids))
    if paids:
        args.append("paid: [%s]" % ", ".join(str(x) for x in paids))
    return "query { currentLines(%s) }" % ", ".join(args)


def post_graphql(endpoint, query, timeout=15):
    """Synchronous GraphQL POST used by tests and local tooling."""
    data = json.dumps({"query": query}).encode("utf-8")
    request = urllib.request.Request(
        endpoint or PY_SBR_ENDPOINT,
        data=data,
        headers=PY_SBR_HEADERS,
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read().decode("utf-8")
            payload = json.loads(raw)
            if isinstance(payload, dict) and payload.get("errors"):
                return {"ok": False, "error": str(payload["errors"][0].get("message", "graphql error")), "data": {}}
            return {"ok": True, "data": payload.get("data", {}) if isinstance(payload, dict) else {}}
    except Exception as exc:  # pragma: no cover - network
        return {"ok": False, "error": str(exc), "data": {}}


def parse_event(raw):
    if not isinstance(raw, dict):
        return None
    eid = raw.get("eid")
    if eid is None:
        eid = raw.get("id")
    if eid is None:
        return None
    start_ms = raw.get("dt")
    try:
        start_ms = int(start_ms)
    except (TypeError, ValueError):
        pass
    league = ""
    league_obj = raw.get("league")
    if isinstance(league_obj, dict):
        league = str(league_obj.get("nam") or league_obj.get("name") or "").strip()
    elif isinstance(league_obj, str):
        league = league_obj.strip()
    home = ""
    away = ""
    for participant in raw.get("participants") or []:
        if not isinstance(participant, dict):
            continue
        src = participant.get("source") if isinstance(participant.get("source"), dict) else {}
        name = str(src.get("nam") or src.get("name") or src.get("abbr") or "").strip()
        if not name:
            continue
        if participant.get("ih") is True:
            home = home or name
        else:
            away = away or name
    desc = str(raw.get("des") or raw.get("description") or "").strip()
    if (not home or not away) and desc:
        parts = [p.strip() for p in desc.replace("@", " @ ").split("@")]
        parts = [p for p in parts if p]
        if len(parts) == 2:
            if not away:
                away = parts[0]
            if not home:
                home = parts[1]
    return {
        "eventKey": "sbr:%s" % eid,
        "eid": eid,
        "startMs": start_ms,
        "lid": raw.get("lid"),
        "seid": raw.get("seid"),
        "sportId": raw.get("spid"),
        "league": league,
        "home": home,
        "away": away,
        "description": desc,
    }


__all__ = [
    "PY_SBR_ENDPOINT",
    "PY_SBR_HEADERS",
    "build_sportsbooks_query",
    "build_events_query",
    "build_current_lines_query",
    "post_graphql",
    "parse_event",
]

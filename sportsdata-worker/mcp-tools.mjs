// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sportsdata-worker/mcp-tools.mjs — Tool catalogue for the remote MCP endpoint
 *
 * Derived from the MIT-licensed sportsdata-mcp project (v0.33.0) by
 * Daniel Tomaro: https://github.com/DanielTomaro13/sportsdata-mcp
 * Provider specs ported here: Pinnacle, ESPN, NHL, MLB and the NBA CDN.
 * The Python MCP server cannot run in Cloudflare Workers, so this Worker
 * executes the same public HTTP endpoints and serves them over MCP.
 * ═══════════════════════════════════════════════════════════════════════ */

export const MCP_TOOL_SOURCE = {
  "project": "sportsdata-mcp",
  "version": "0.33.0",
  "license": "MIT",
  "repository": "https://github.com/DanielTomaro13/sportsdata-mcp"
};

export const MCP_PROVIDERS = {
  "pinnacle": {
    "id": "pinnacle",
    "displayName": "Pinnacle",
    "baseUrls": {
      "default": "https://guest.api.arcadia.pinnacle.com/0.1"
    },
    "headers": {
      "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      "accept": "application/json",
      "origin": "https://www.pinnacle.com",
      "referer": "https://www.pinnacle.com/",
      "x-api-key": "CmX2KcMrXuFmNg6YFbmTxE0y9CIrOi0R"
    },
    "docUrl": "https://github.com/DanielTomaro13/sportsdata-mcp/blob/main/documentation/Pinnacle.md"
  },
  "espn": {
    "id": "espn",
    "displayName": "ESPN (site.api + core.api + web.api + cdn)",
    "baseUrls": {
      "site": "https://site.api.espn.com",
      "core": "https://sports.core.api.espn.com",
      "web": "https://site.web.api.espn.com",
      "cdn": "https://cdn.espn.com"
    },
    "headers": {
      "user-agent": "sportsdata-mcp (+https://github.com/DanielTomaro13/sportsdata-mcp)",
      "accept": "application/json, text/plain, */*"
    },
    "docUrl": "https://github.com/DanielTomaro13/sportsdata-mcp/blob/main/documentation/ESPN.md"
  },
  "nhl": {
    "id": "nhl",
    "displayName": "NHL (api-web.nhle.com, official web API)",
    "baseUrls": {
      "default": "https://api-web.nhle.com/v1"
    },
    "headers": {
      "user-agent": "sportsdata-mcp (+https://github.com/DanielTomaro13/sportsdata-mcp)",
      "accept": "application/json"
    },
    "docUrl": "https://github.com/DanielTomaro13/sportsdata-mcp/blob/main/documentation/NHL.md"
  },
  "mlb": {
    "id": "mlb",
    "displayName": "MLB (statsapi.mlb.com)",
    "baseUrls": {
      "default": "https://statsapi.mlb.com/api/v1",
      "live": "https://statsapi.mlb.com/api/v1.1"
    },
    "headers": {
      "user-agent": "Mozilla/5.0 (compatible; sportsdata-mcp/0.1)",
      "accept": "application/json"
    },
    "docUrl": "https://github.com/DanielTomaro13/sportsdata-mcp/blob/main/documentation/MLB.md"
  },
  "nba": {
    "id": "nba",
    "displayName": "NBA (cdn.nba.com + stats.nba.com)",
    "baseUrls": {
      "default": "https://stats.nba.com",
      "cdn": "https://cdn.nba.com"
    },
    "headers": {
      "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      "accept": "application/json, text/plain, */*",
      "accept-language": "en-US,en;q=0.9",
      "accept-encoding": "gzip, deflate",
      "sec-ch-ua": "\"Chromium\";v=\"124\", \"Google Chrome\";v=\"124\", \"Not-A.Brand\";v=\"99\"",
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": "\"macOS\"",
      "referer": "https://www.nba.com/",
      "origin": "https://www.nba.com",
      "x-nba-stats-origin": "stats",
      "x-nba-stats-token": "true",
      "sec-fetch-dest": "empty",
      "sec-fetch-mode": "cors",
      "sec-fetch-site": "same-site",
      "cache-control": "no-cache",
      "pragma": "no-cache"
    },
    "docUrl": "https://github.com/DanielTomaro13/sportsdata-mcp/blob/main/documentation/NBA.md"
  }
};

export const MCP_TOOL_DEFINITIONS = [
  {
    "name": "pinnacle_sports",
    "provider": "pinnacle",
    "group": "pinnacle.sports",
    "capabilities": [
      "sport.competitions_list"
    ],
    "description": "All sports with their matchup counts and primary market type.",
    "base": "default",
    "path": "/sports",
    "params": []
  },
  {
    "name": "pinnacle_sports_live",
    "provider": "pinnacle",
    "group": "pinnacle.sports",
    "capabilities": [
      "sport.in_play"
    ],
    "description": "Sports that currently have live (in-play) matchups.",
    "base": "default",
    "path": "/sports/live",
    "params": []
  },
  {
    "name": "pinnacle_sport_leagues",
    "provider": "pinnacle",
    "group": "pinnacle.sports",
    "capabilities": [
      "sport.competitions_list"
    ],
    "description": "Leagues (competitions) for one sport, with feature/group info.",
    "base": "default",
    "path": "/sports/{sportId}/leagues",
    "params": [
      {
        "name": "sportId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Sport id (e.g. 3 Baseball, 4 Basketball), from pinnacle_sports."
      }
    ]
  },
  {
    "name": "pinnacle_sport_matchups",
    "provider": "pinnacle",
    "group": "pinnacle.sports",
    "capabilities": [
      "sport.competition_screen"
    ],
    "description": "Highlighted matchups for one sport (teams, league, start time, market flags).",
    "base": "default",
    "path": "/sports/{sportId}/matchups/highlighted",
    "params": [
      {
        "name": "sportId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Sport id, from pinnacle_sports."
      }
    ]
  },
  {
    "name": "pinnacle_sport_matchups_all",
    "provider": "pinnacle",
    "group": "pinnacle.sports",
    "capabilities": [
      "sport.competition_screen"
    ],
    "description": "All matchups for one sport (the full list, not just highlighted).",
    "base": "default",
    "path": "/sports/{sportId}/matchups",
    "params": [
      {
        "name": "sportId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Sport id, from pinnacle_sports."
      }
    ]
  },
  {
    "name": "pinnacle_league_matchups",
    "provider": "pinnacle",
    "group": "pinnacle.sports",
    "capabilities": [
      "sport.competition_screen"
    ],
    "description": "All matchups for one league (competition) \u2014 e.g. every NBA game on the board.",
    "base": "default",
    "path": "/leagues/{leagueId}/matchups",
    "params": [
      {
        "name": "leagueId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "League id, from pinnacle_sport_leagues."
      }
    ]
  },
  {
    "name": "pinnacle_league_matchups_live",
    "provider": "pinnacle",
    "group": "pinnacle.sports",
    "capabilities": [
      "sport.in_play"
    ],
    "description": "Live (in-play) matchups for one league (competition).",
    "base": "default",
    "path": "/leagues/{leagueId}/matchups/live",
    "params": [
      {
        "name": "leagueId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "League id, from pinnacle_sport_leagues."
      }
    ]
  },
  {
    "name": "pinnacle_sport_matchups_live",
    "provider": "pinnacle",
    "group": "pinnacle.sports",
    "capabilities": [
      "sport.in_play"
    ],
    "description": "Live (in-play) matchups for one sport.",
    "base": "default",
    "path": "/sports/{sportId}/matchups/live",
    "params": [
      {
        "name": "sportId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Sport id, from pinnacle_sports_live."
      }
    ]
  },
  {
    "name": "pinnacle_carousel",
    "provider": "pinnacle",
    "group": "pinnacle.sports",
    "capabilities": [],
    "description": "Featured matchups carousel across all sports (homepage highlights).",
    "base": "default",
    "path": "/matchups/carousel",
    "params": []
  },
  {
    "name": "pinnacle_matchup",
    "provider": "pinnacle",
    "group": "pinnacle.sports",
    "capabilities": [
      "sport.match_detail"
    ],
    "description": "One matchup's detail: participants, league, periods, start time, state.",
    "base": "default",
    "path": "/matchups/{matchupId}",
    "params": [
      {
        "name": "matchupId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Matchup id (from any matchups feed)."
      }
    ]
  },
  {
    "name": "pinnacle_matchup_related",
    "provider": "pinnacle",
    "group": "pinnacle.sports",
    "capabilities": [],
    "description": "Matchups related to one matchup (the same event's sub-matchups / alternative lines).",
    "base": "default",
    "path": "/matchups/{matchupId}/related",
    "params": [
      {
        "name": "matchupId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Matchup id."
      }
    ]
  },
  {
    "name": "pinnacle_matchup_markets",
    "provider": "pinnacle",
    "group": "pinnacle.sports",
    "capabilities": [
      "sport.event_markets",
      "sport.prices"
    ],
    "description": "All straight (non-parlay) markets + American-odds prices for one matchup and its related markets.",
    "base": "default",
    "path": "/matchups/{matchupId}/markets/related/straight",
    "params": [
      {
        "name": "matchupId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Matchup id (from a matchups feed; needs hasMarkets=true)."
      }
    ]
  },
  {
    "name": "pinnacle_matchup_parlay_markets",
    "provider": "pinnacle",
    "group": "pinnacle.sports",
    "capabilities": [
      "sport.same_game_multi"
    ],
    "description": "Parlay (same-game multi) markets + prices for one matchup and its related markets.",
    "base": "default",
    "path": "/matchups/{matchupId}/markets/related/parlay",
    "params": [
      {
        "name": "matchupId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Matchup id (needs hasMarkets=true)."
      }
    ]
  },
  {
    "name": "pinnacle_enums",
    "provider": "pinnacle",
    "group": "pinnacle.reference",
    "capabilities": [],
    "description": "Reference enums (countries, currencies, occupations, etc.) used across the API.",
    "base": "default",
    "path": "/enums",
    "params": []
  },
  {
    "name": "pinnacle_labels",
    "provider": "pinnacle",
    "group": "pinnacle.reference",
    "capabilities": [],
    "description": "Per-sport market-label dictionary \u2014 decodes market keys/types into human names (moneyline \u2192 'Match Odds', etc.).",
    "base": "default",
    "path": "/labels",
    "params": []
  },
  {
    "name": "pinnacle_teasers",
    "provider": "pinnacle",
    "group": "pinnacle.reference",
    "capabilities": [],
    "description": "Teaser bet definitions (point teasers by sport group and team count).",
    "base": "default",
    "path": "/teasers",
    "params": []
  },
  {
    "name": "pinnacle_status",
    "provider": "pinnacle",
    "group": "pinnacle.reference",
    "capabilities": [],
    "description": "API system status (online/offline + per-service health).",
    "base": "default",
    "path": "/status",
    "params": []
  },
  {
    "name": "espn_scoreboard",
    "provider": "espn",
    "group": "espn.scores",
    "capabilities": [
      "sport.fixtures_by_date",
      "sport.match_score",
      "sport.in_play"
    ],
    "description": "Scoreboard for one league: today's (or a given date's) games with status, clock, live scores and event ids. The fastest way to get the `event` ids that espn_game_summary / espn_core_call (event_*) need. sport+league are slugs, e.g. football/nfl, basketball/nba, soccer/eng.1.",
    "base": "site",
    "path": "/apis/site/v2/sports/{sport}/{league}/scoreboard",
    "params": [
      {
        "name": "sport",
        "in": "path",
        "type": "string",
        "required": true,
        "description": "Sport slug, e.g. football, basketball, baseball, hockey, soccer."
      },
      {
        "name": "league",
        "in": "path",
        "type": "string",
        "required": true,
        "description": "League slug, e.g. nfl, nba, mlb, nhl, eng.1."
      },
      {
        "name": "dates",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Date filter YYYYMMDD (or a range YYYYMMDD-YYYYMMDD); omit for today."
      },
      {
        "name": "week",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Week number (NFL/college football)."
      },
      {
        "name": "seasontype",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Season phase: 1=pre, 2=regular, 3=post, 4=off."
      }
    ]
  },
  {
    "name": "espn_teams",
    "provider": "espn",
    "group": "espn.scores",
    "capabilities": [
      "ref.teams"
    ],
    "description": "Team catalogue for one league: every team with id, name, abbreviation, colours and logos. Use the team ids with espn_site_call (team_roster, team_schedule, \u2026).",
    "base": "site",
    "path": "/apis/site/v2/sports/{sport}/{league}/teams",
    "params": [
      {
        "name": "sport",
        "in": "path",
        "type": "string",
        "required": true,
        "description": "Sport slug, e.g. football, basketball."
      },
      {
        "name": "league",
        "in": "path",
        "type": "string",
        "required": true,
        "description": "League slug, e.g. nfl, nba."
      }
    ]
  },
  {
    "name": "espn_standings",
    "provider": "espn",
    "group": "espn.scores",
    "capabilities": [
      "stats.ladder"
    ],
    "description": "League standings / ladder: per-team wins, losses, win %, conference/division groupings for the current (or a given) season.",
    "base": "site",
    "path": "/apis/v2/sports/{sport}/{league}/standings",
    "params": [
      {
        "name": "sport",
        "in": "path",
        "type": "string",
        "required": true,
        "description": "Sport slug, e.g. football, basketball."
      },
      {
        "name": "league",
        "in": "path",
        "type": "string",
        "required": true,
        "description": "League slug, e.g. nfl, nba."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Season year, e.g. 2025; omit for current."
      },
      {
        "name": "seasontype",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Season phase: 1=pre, 2=regular, 3=post."
      }
    ]
  },
  {
    "name": "espn_game_summary",
    "provider": "espn",
    "group": "espn.scores",
    "capabilities": [
      "sport.match_detail",
      "sport.match_boxscore",
      "stats.play_by_play"
    ],
    "description": "Full summary for one game: box score, scoring plays, drives/play-by-play, leaders, win-probability and odds. `event` is an id from espn_scoreboard. No example here on purpose \u2014 it needs a live event id, so the doctor probes espn_scoreboard instead.",
    "base": "site",
    "path": "/apis/site/v2/sports/{sport}/{league}/summary",
    "params": [
      {
        "name": "sport",
        "in": "path",
        "type": "string",
        "required": true,
        "description": "Sport slug, e.g. football, basketball."
      },
      {
        "name": "league",
        "in": "path",
        "type": "string",
        "required": true,
        "description": "League slug, e.g. nfl, nba."
      },
      {
        "name": "event",
        "in": "query",
        "type": "string",
        "required": true,
        "description": "Event/game id from espn_scoreboard, e.g. 401547439."
      }
    ]
  },
  {
    "name": "espn_news",
    "provider": "espn",
    "group": "espn.scores",
    "capabilities": [
      "content.news"
    ],
    "description": "League news feed: recent articles (headline, description, links, images, related athletes/teams) for one league.",
    "base": "site",
    "path": "/apis/site/v2/sports/{sport}/{league}/news",
    "params": [
      {
        "name": "sport",
        "in": "path",
        "type": "string",
        "required": true,
        "description": "Sport slug, e.g. football, basketball."
      },
      {
        "name": "league",
        "in": "path",
        "type": "string",
        "required": true,
        "description": "League slug, e.g. nfl, nba."
      },
      {
        "name": "limit",
        "in": "query",
        "type": "integer",
        "required": false,
        "default": 50,
        "description": "Max articles to return."
      }
    ]
  },
  {
    "name": "espn_site_call",
    "provider": "espn",
    "group": "espn.site",
    "capabilities": [
      "ref.teams",
      "stats.team_game_log",
      "sport.injuries",
      "sport.depth_chart",
      "sport.transactions",
      "sport.rankings",
      "content.news"
    ],
    "description": "Gateway to the ESPN site API resource families (site.api.espn.com). Supply an `operation` plus a `path_params` map containing at least `sport` + `league` (slugs like football/nfl, basketball/nba) and any id the op needs (teamId, athleteId), then optional `query_params`. Covers team detail/rosters/schedules/ injuries/depth-charts/transactions/history, athlete news, conference/division groups and poll rankings. For athlete profiles/game-logs/splits use espn_web_call (or espn_core_call for the canonical model). Browse every operation in the espn://site/operations resource.",
    "base": "site",
    "dispatcher": true,
    "operations": [
      {
        "name": "team_detail",
        "path": "/apis/site/v2/sports/{sport}/{league}/teams/{teamId}",
        "pathParams": [
          "sport",
          "league",
          "teamId"
        ],
        "queryParams": [],
        "summary": "Single team: record, standing, next event, links."
      },
      {
        "name": "team_roster",
        "path": "/apis/site/v2/sports/{sport}/{league}/teams/{teamId}/roster",
        "pathParams": [
          "sport",
          "league",
          "teamId"
        ],
        "queryParams": [
          "enable"
        ],
        "summary": "Team roster: athletes with position, jersey, age, height/weight."
      },
      {
        "name": "team_schedule",
        "path": "/apis/site/v2/sports/{sport}/{league}/teams/{teamId}/schedule",
        "pathParams": [
          "sport",
          "league",
          "teamId"
        ],
        "queryParams": [
          "season",
          "seasontype"
        ],
        "summary": "Team schedule + results for a season (game-by-game form)."
      },
      {
        "name": "team_injuries",
        "path": "/apis/site/v2/sports/{sport}/{league}/teams/{teamId}/injuries",
        "pathParams": [
          "sport",
          "league",
          "teamId"
        ],
        "queryParams": [],
        "summary": "Team injury report: athlete, status, type, return estimate."
      },
      {
        "name": "team_depthchart",
        "path": "/apis/site/v2/sports/{sport}/{league}/teams/{teamId}/depthcharts",
        "pathParams": [
          "sport",
          "league",
          "teamId"
        ],
        "queryParams": [],
        "summary": "Team depth chart: positional ordering of the roster."
      },
      {
        "name": "team_transactions",
        "path": "/apis/site/v2/sports/{sport}/{league}/teams/{teamId}/transactions",
        "pathParams": [
          "sport",
          "league",
          "teamId"
        ],
        "queryParams": [],
        "summary": "Team transactions log: signings, trades, waivers, call-ups."
      },
      {
        "name": "team_history",
        "path": "/apis/site/v2/sports/{sport}/{league}/teams/{teamId}/history",
        "pathParams": [
          "sport",
          "league",
          "teamId"
        ],
        "queryParams": [],
        "summary": "Team season-by-season history (records, finishes)."
      },
      {
        "name": "athlete_news",
        "path": "/apis/site/v2/sports/{sport}/{league}/athletes/{athleteId}/news",
        "pathParams": [
          "sport",
          "league",
          "athleteId"
        ],
        "queryParams": [],
        "summary": "News articles related to one athlete."
      },
      {
        "name": "groups",
        "path": "/apis/site/v2/sports/{sport}/{league}/groups",
        "pathParams": [
          "sport",
          "league"
        ],
        "queryParams": [
          "group",
          "season"
        ],
        "summary": "Conference/division groups for a league (group ids for standings)."
      },
      {
        "name": "rankings",
        "path": "/apis/site/v2/sports/{sport}/{league}/rankings",
        "pathParams": [
          "sport",
          "league"
        ],
        "queryParams": [],
        "summary": "Poll rankings (AP, coaches, committee) \u2014 mainly college sports."
      }
    ]
  },
  {
    "name": "espn_core_call",
    "provider": "espn",
    "group": "espn.core",
    "capabilities": [
      "ref.teams",
      "ref.players",
      "ref.seasons",
      "ref.venues",
      "ref.coaches",
      "stats.player_season",
      "stats.player_career",
      "stats.leaders_season",
      "stats.advanced_metrics",
      "stats.win_probability",
      "stats.play_by_play",
      "sport.prices",
      "sport.event_markets",
      "sport.draft",
      "sport.rankings",
      "sport.match_detail",
      "sport.fixtures_by_date",
      "sport.transactions",
      "broadcast.schedule"
    ],
    "description": "Gateway to the ESPN core data model (sports.core.api.espn.com). The deepest, most canonical surface: athletes + statistics + career logs, per-event odds / win-probabilities / plays / situation / broadcasts / predictor / power-index, per-competitor line-scores + statistics, season teams/coaches/draft/futures, venues, leaders, rankings, franchises and coaches. NOTE the path uses `leagues/{league}` (plural). Supply `operation` + `path_params` (sport, league, plus eventId/competitionId/athleteId/year as needed). Most responses use ESPN's $ref-linked envelope ({count, items:[{$ref}]}); follow the refs for detail. Browse every operation in the espn://core/operations resource.",
    "base": "core",
    "dispatcher": true,
    "operations": [
      {
        "name": "athletes",
        "path": "/v2/sports/{sport}/leagues/{league}/athletes",
        "pathParams": [
          "sport",
          "league"
        ],
        "queryParams": [
          "limit",
          "page",
          "active"
        ],
        "summary": "Athlete index for a league ({count, items:[{$ref}]})."
      },
      {
        "name": "athlete",
        "path": "/v2/sports/{sport}/leagues/{league}/athletes/{athleteId}",
        "pathParams": [
          "sport",
          "league",
          "athleteId"
        ],
        "queryParams": [],
        "summary": "Single athlete (core model: position, team $ref, links)."
      },
      {
        "name": "athlete_statistics",
        "path": "/v2/sports/{sport}/leagues/{league}/athletes/{athleteId}/statistics",
        "pathParams": [
          "sport",
          "league",
          "athleteId"
        ],
        "queryParams": [],
        "summary": "Athlete season statistics (categorised stat splits)."
      },
      {
        "name": "athlete_statisticslog",
        "path": "/v2/sports/{sport}/leagues/{league}/athletes/{athleteId}/statisticslog",
        "pathParams": [
          "sport",
          "league",
          "athleteId"
        ],
        "queryParams": [],
        "summary": "Athlete per-season statistics log across their career."
      },
      {
        "name": "athlete_eventlog",
        "path": "/v2/sports/{sport}/leagues/{league}/athletes/{athleteId}/eventlog",
        "pathParams": [
          "sport",
          "league",
          "athleteId"
        ],
        "queryParams": [
          "season"
        ],
        "summary": "Athlete event log (games played, with per-game stat $refs)."
      },
      {
        "name": "events",
        "path": "/v2/sports/{sport}/leagues/{league}/events",
        "pathParams": [
          "sport",
          "league"
        ],
        "queryParams": [
          "limit",
          "page",
          "dates"
        ],
        "summary": "Event index for a league ({count, items:[{$ref}]}); browse without the scoreboard."
      },
      {
        "name": "event",
        "path": "/v2/sports/{sport}/leagues/{league}/events/{eventId}",
        "pathParams": [
          "sport",
          "league",
          "eventId"
        ],
        "queryParams": [],
        "summary": "Single event (core model: competitions, competitors, venue, links)."
      },
      {
        "name": "competition",
        "path": "/v2/sports/{sport}/leagues/{league}/events/{eventId}/competitions/{competitionId}",
        "pathParams": [
          "sport",
          "league",
          "eventId",
          "competitionId"
        ],
        "queryParams": [],
        "summary": "Single competition: status, competitors, situation/odds/broadcast $refs."
      },
      {
        "name": "competitors",
        "path": "/v2/sports/{sport}/leagues/{league}/events/{eventId}/competitions/{competitionId}/competitors",
        "pathParams": [
          "sport",
          "league",
          "eventId",
          "competitionId"
        ],
        "queryParams": [],
        "summary": "Competitor list for a competition (competitor ids for the competitor_* ops)."
      },
      {
        "name": "event_odds",
        "path": "/v2/sports/{sport}/leagues/{league}/events/{eventId}/competitions/{competitionId}/odds",
        "pathParams": [
          "sport",
          "league",
          "eventId",
          "competitionId"
        ],
        "queryParams": [],
        "summary": "Per-book odds for one competition (spread, money line, total)."
      },
      {
        "name": "event_probabilities",
        "path": "/v2/sports/{sport}/leagues/{league}/events/{eventId}/competitions/{competitionId}/probabilities",
        "pathParams": [
          "sport",
          "league",
          "eventId",
          "competitionId"
        ],
        "queryParams": [
          "limit",
          "page"
        ],
        "summary": "Win-probability time series across the competition (football only)."
      },
      {
        "name": "event_plays",
        "path": "/v2/sports/{sport}/leagues/{league}/events/{eventId}/competitions/{competitionId}/plays",
        "pathParams": [
          "sport",
          "league",
          "eventId",
          "competitionId"
        ],
        "queryParams": [
          "limit",
          "page"
        ],
        "summary": "Event-level play-by-play for one competition."
      },
      {
        "name": "event_situation",
        "path": "/v2/sports/{sport}/leagues/{league}/events/{eventId}/competitions/{competitionId}/situation",
        "pathParams": [
          "sport",
          "league",
          "eventId",
          "competitionId"
        ],
        "queryParams": [],
        "summary": "Current situation (down/distance, base state, etc.) for a live game."
      },
      {
        "name": "event_broadcasts",
        "path": "/v2/sports/{sport}/leagues/{league}/events/{eventId}/competitions/{competitionId}/broadcasts",
        "pathParams": [
          "sport",
          "league",
          "eventId",
          "competitionId"
        ],
        "queryParams": [],
        "summary": "Broadcast listings (networks/markets) for one competition."
      },
      {
        "name": "event_predictor",
        "path": "/v2/sports/{sport}/leagues/{league}/events/{eventId}/competitions/{competitionId}/predictor",
        "pathParams": [
          "sport",
          "league",
          "eventId",
          "competitionId"
        ],
        "queryParams": [],
        "summary": "ESPN matchup predictor (projected scores / win %)."
      },
      {
        "name": "event_powerindex",
        "path": "/v2/sports/{sport}/leagues/{league}/events/{eventId}/competitions/{competitionId}/powerindex",
        "pathParams": [
          "sport",
          "league",
          "eventId",
          "competitionId"
        ],
        "queryParams": [],
        "summary": "Game power-index metrics per competitor."
      },
      {
        "name": "competitor_linescores",
        "path": "/v2/sports/{sport}/leagues/{league}/events/{eventId}/competitions/{competitionId}/competitors/{competitorId}/linescores",
        "pathParams": [
          "sport",
          "league",
          "eventId",
          "competitionId",
          "competitorId"
        ],
        "queryParams": [],
        "summary": "Per-period line score for one competitor."
      },
      {
        "name": "competitor_statistics",
        "path": "/v2/sports/{sport}/leagues/{league}/events/{eventId}/competitions/{competitionId}/competitors/{competitorId}/statistics",
        "pathParams": [
          "sport",
          "league",
          "eventId",
          "competitionId",
          "competitorId"
        ],
        "queryParams": [],
        "summary": "Per-game team statistics for one competitor (not populated for every sport)."
      },
      {
        "name": "competitor_roster",
        "path": "/v2/sports/{sport}/leagues/{league}/events/{eventId}/competitions/{competitionId}/competitors/{competitorId}/roster",
        "pathParams": [
          "sport",
          "league",
          "eventId",
          "competitionId",
          "competitorId"
        ],
        "queryParams": [],
        "summary": "Per-game roster/lineup for one competitor (athlete $refs who played)."
      },
      {
        "name": "seasons",
        "path": "/v2/sports/{sport}/leagues/{league}/seasons",
        "pathParams": [
          "sport",
          "league"
        ],
        "queryParams": [
          "limit",
          "page"
        ],
        "summary": "Season catalogue for a league ({count, items:[{$ref}]})."
      },
      {
        "name": "season_types",
        "path": "/v2/sports/{sport}/leagues/{league}/seasons/{year}/types",
        "pathParams": [
          "sport",
          "league",
          "year"
        ],
        "queryParams": [],
        "summary": "Season phases for a year (1=pre, 2=regular, 3=post) as {$ref} items."
      },
      {
        "name": "season_weeks",
        "path": "/v2/sports/{sport}/leagues/{league}/seasons/{year}/types/{type}/weeks",
        "pathParams": [
          "sport",
          "league",
          "year",
          "type"
        ],
        "queryParams": [
          "limit",
          "page"
        ],
        "summary": "Weeks within a season phase (NFL/college football); type from season_types."
      },
      {
        "name": "season_teams",
        "path": "/v2/sports/{sport}/leagues/{league}/seasons/{year}/teams",
        "pathParams": [
          "sport",
          "league",
          "year"
        ],
        "queryParams": [
          "limit",
          "page"
        ],
        "summary": "Teams active in a given season."
      },
      {
        "name": "season_coaches",
        "path": "/v2/sports/{sport}/leagues/{league}/seasons/{year}/coaches",
        "pathParams": [
          "sport",
          "league",
          "year"
        ],
        "queryParams": [
          "limit",
          "page"
        ],
        "summary": "Coaches for a given season."
      },
      {
        "name": "season_draft",
        "path": "/v2/sports/{sport}/leagues/{league}/seasons/{year}/draft",
        "pathParams": [
          "sport",
          "league",
          "year"
        ],
        "queryParams": [],
        "summary": "Draft results / picks for a given season."
      },
      {
        "name": "season_futures",
        "path": "/v2/sports/{sport}/leagues/{league}/seasons/{year}/futures",
        "pathParams": [
          "sport",
          "league",
          "year"
        ],
        "queryParams": [],
        "summary": "Season-long futures markets (championship, awards)."
      },
      {
        "name": "standings",
        "path": "/v2/sports/{sport}/leagues/{league}/standings",
        "pathParams": [
          "sport",
          "league"
        ],
        "queryParams": [
          "season",
          "seasontype"
        ],
        "summary": "Core standings ({count, items:[{$ref}]} to group standings)."
      },
      {
        "name": "teams",
        "path": "/v2/sports/{sport}/leagues/{league}/teams",
        "pathParams": [
          "sport",
          "league"
        ],
        "queryParams": [
          "limit",
          "page"
        ],
        "summary": "Team index for a league (core model)."
      },
      {
        "name": "team",
        "path": "/v2/sports/{sport}/leagues/{league}/teams/{teamId}",
        "pathParams": [
          "sport",
          "league",
          "teamId"
        ],
        "queryParams": [],
        "summary": "Single team (core model: record/venue/leaders/injuries $refs)."
      },
      {
        "name": "team_events",
        "path": "/v2/sports/{sport}/leagues/{league}/teams/{teamId}/events",
        "pathParams": [
          "sport",
          "league",
          "teamId"
        ],
        "queryParams": [
          "limit",
          "page",
          "season"
        ],
        "summary": "Events (schedule) for one team as {$ref} items."
      },
      {
        "name": "venues",
        "path": "/v2/sports/{sport}/leagues/{league}/venues",
        "pathParams": [
          "sport",
          "league"
        ],
        "queryParams": [
          "limit",
          "page"
        ],
        "summary": "Venue catalogue: stadium id, name, city, capacity."
      },
      {
        "name": "leaders",
        "path": "/v2/sports/{sport}/leagues/{league}/leaders",
        "pathParams": [
          "sport",
          "league"
        ],
        "queryParams": [
          "season",
          "seasontype"
        ],
        "summary": "Season statistical leaders per category."
      },
      {
        "name": "rankings",
        "path": "/v2/sports/{sport}/leagues/{league}/rankings",
        "pathParams": [
          "sport",
          "league"
        ],
        "queryParams": [],
        "summary": "Poll rankings (core model; college sports)."
      },
      {
        "name": "calendar",
        "path": "/v2/sports/{sport}/leagues/{league}/calendar/ondays",
        "pathParams": [
          "sport",
          "league"
        ],
        "queryParams": [],
        "summary": "Season calendar: the dates that have games (feed values to scoreboard `dates`)."
      },
      {
        "name": "transactions",
        "path": "/v2/sports/{sport}/leagues/{league}/transactions",
        "pathParams": [
          "sport",
          "league"
        ],
        "queryParams": [
          "limit",
          "page"
        ],
        "summary": "League-wide transactions log (signings, trades, waivers, call-ups)."
      },
      {
        "name": "franchises",
        "path": "/v2/sports/{sport}/leagues/{league}/franchises",
        "pathParams": [
          "sport",
          "league"
        ],
        "queryParams": [
          "limit",
          "page"
        ],
        "summary": "Franchise catalogue (stable identity across relocations)."
      },
      {
        "name": "coach",
        "path": "/v2/sports/{sport}/leagues/{league}/coaches/{coachId}",
        "pathParams": [
          "sport",
          "league",
          "coachId"
        ],
        "queryParams": [],
        "summary": "Single coach: record, team, experience."
      }
    ]
  },
  {
    "name": "espn_web_call",
    "provider": "espn",
    "group": "espn.web",
    "capabilities": [
      "ref.players",
      "stats.player_profile",
      "stats.player_game_log",
      "stats.player_season"
    ],
    "description": "Gateway to the ESPN web API (site.web.api.espn.com): site-wide search across teams/athletes/leagues, plus the common/v3 athlete views (overview, stats, gamelog, splits) that power player profile pages, and statistics-by-athlete. `search` needs only query_params {query, limit}; the athlete_* ops need path_params {sport, league, athleteId}. Browse the espn://web/operations resource.",
    "base": "web",
    "dispatcher": true,
    "operations": [
      {
        "name": "search",
        "path": "/apis/search/v2",
        "pathParams": [],
        "queryParams": [
          "query",
          "limit",
          "sport",
          "region",
          "lang",
          "mode"
        ],
        "summary": "Site-wide search: teams, athletes, leagues, articles by text query."
      },
      {
        "name": "scoreboard_header",
        "path": "/apis/v2/scoreboard/header",
        "pathParams": [],
        "queryParams": [
          "sport",
          "league",
          "dates"
        ],
        "summary": "Compact scoreboard header (multi-sport top-bar feed)."
      },
      {
        "name": "athlete_overview",
        "path": "/apis/common/v3/sports/{sport}/{league}/athletes/{athleteId}/overview",
        "pathParams": [
          "sport",
          "league",
          "athleteId"
        ],
        "queryParams": [],
        "summary": "Athlete profile overview: headline stats, recent games, news."
      },
      {
        "name": "athlete_stats",
        "path": "/apis/common/v3/sports/{sport}/{league}/athletes/{athleteId}/stats",
        "pathParams": [
          "sport",
          "league",
          "athleteId"
        ],
        "queryParams": [],
        "summary": "Athlete season + career statistics tables."
      },
      {
        "name": "athlete_gamelog",
        "path": "/apis/common/v3/sports/{sport}/{league}/athletes/{athleteId}/gamelog",
        "pathParams": [
          "sport",
          "league",
          "athleteId"
        ],
        "queryParams": [
          "season",
          "seasontype"
        ],
        "summary": "Athlete game-by-game log (web/v3 shape)."
      },
      {
        "name": "athlete_splits",
        "path": "/apis/common/v3/sports/{sport}/{league}/athletes/{athleteId}/splits",
        "pathParams": [
          "sport",
          "league",
          "athleteId"
        ],
        "queryParams": [
          "season",
          "seasontype",
          "category"
        ],
        "summary": "Athlete statistical splits (web/v3 shape)."
      },
      {
        "name": "stats_byathlete",
        "path": "/apis/common/v3/sports/{sport}/{league}/statistics/byathlete",
        "pathParams": [
          "sport",
          "league"
        ],
        "queryParams": [
          "season",
          "seasontype",
          "page",
          "limit",
          "sort"
        ],
        "summary": "League statistics ranked by athlete (leaderboard table)."
      }
    ]
  },
  {
    "name": "espn_cdn_call",
    "provider": "espn",
    "group": "espn.cdn",
    "capabilities": [
      "sport.fixtures_by_date",
      "sport.match_score",
      "sport.match_detail",
      "sport.match_boxscore",
      "stats.play_by_play"
    ],
    "description": "Gateway to the ESPN CDN core live feed (cdn.espn.com). Fast, lightly-cached scoreboard/game/boxscore/playbyplay JSON. The path slug is the LEAGUE, not the sport (`nfl`, `nba`, `mlb`, `college-football`, `mens-college-basketball`) \u2014 for soccer use the competition slug directly (`eng.1`, `esp.1`, `uefa.champions`). The CDN covers ESPN's front-page leagues only (no `nhl`). gameId comes from the scoreboard op. Every request carries ?xhr=1 (added by default). Browse espn://cdn/operations.",
    "base": "cdn",
    "dispatcher": true,
    "operations": [
      {
        "name": "scoreboard",
        "path": "/core/{league}/scoreboard",
        "pathParams": [
          "league"
        ],
        "queryParams": [
          "dates",
          "xhr"
        ],
        "summary": "CDN scoreboard for a league slug (e.g. league=nfl); events + ids.",
        "queryDefaults": {
          "xhr": "1"
        }
      },
      {
        "name": "game",
        "path": "/core/{league}/game",
        "pathParams": [
          "league"
        ],
        "queryParams": [
          "gameId",
          "xhr"
        ],
        "summary": "CDN single-game feed (gameId from scoreboard).",
        "queryDefaults": {
          "xhr": "1"
        }
      },
      {
        "name": "boxscore",
        "path": "/core/{league}/boxscore",
        "pathParams": [
          "league"
        ],
        "queryParams": [
          "gameId",
          "xhr"
        ],
        "summary": "CDN box score for one game (gameId from scoreboard).",
        "queryDefaults": {
          "xhr": "1"
        }
      },
      {
        "name": "playbyplay",
        "path": "/core/{league}/playbyplay",
        "pathParams": [
          "league"
        ],
        "queryParams": [
          "gameId",
          "xhr"
        ],
        "summary": "CDN play-by-play for one game (gameId from scoreboard).",
        "queryDefaults": {
          "xhr": "1"
        }
      }
    ]
  },
  {
    "name": "nhl_seasons",
    "provider": "nhl",
    "group": "nhl.reference",
    "capabilities": [
      "ref.seasons"
    ],
    "description": "Every season the standings API covers, with its start/end dates and which rules applied \u2014 call this to get valid season ids.",
    "base": "default",
    "path": "/standings-season",
    "params": []
  },
  {
    "name": "nhl_roster",
    "provider": "nhl",
    "group": "nhl.reference",
    "capabilities": [
      "ref.players"
    ],
    "description": "A club's full roster for one season, split into forwards / defensemen / goalies with bio, height/weight, shoots-catches and birthplace.",
    "base": "default",
    "path": "/roster/{team}/{season}",
    "params": [
      {
        "name": "team",
        "in": "path",
        "type": "string",
        "required": true,
        "description": "3-letter club abbreviation, e.g. TOR, COL, VGK."
      },
      {
        "name": "season",
        "in": "path",
        "type": "string",
        "required": true,
        "description": "Concatenated-year season, e.g. 20242025 for 2024-25."
      }
    ]
  },
  {
    "name": "nhl_player",
    "provider": "nhl",
    "group": "nhl.reference",
    "capabilities": [
      "stats.player_profile",
      "stats.player_career",
      "stats.player_season"
    ],
    "description": "One player's landing page: bio, draft details, current season splits, career totals and awards.",
    "base": "default",
    "path": "/player/{playerId}/landing",
    "params": [
      {
        "name": "playerId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "NHL player id (from nhl_roster or a box score)."
      }
    ]
  },
  {
    "name": "nhl_schedule",
    "provider": "nhl",
    "group": "nhl.schedule",
    "capabilities": [
      "sport.fixtures_by_date"
    ],
    "description": "League schedule for the current week (or a given date's week), grouped by day.",
    "base": "default",
    "path": "/schedule/{date}",
    "params": [
      {
        "name": "date",
        "in": "path",
        "type": "string",
        "required": false,
        "default": "now",
        "description": "YYYY-MM-DD, or 'now' for the current week. A 307 to the dated path is followed automatically."
      }
    ]
  },
  {
    "name": "nhl_club_schedule",
    "provider": "nhl",
    "group": "nhl.schedule",
    "capabilities": [
      "sport.fixtures_by_date",
      "stats.team_game_log"
    ],
    "description": "One club's entire season schedule with results \u2014 the team game log.",
    "base": "default",
    "path": "/club-schedule-season/{team}/{season}",
    "params": [
      {
        "name": "team",
        "in": "path",
        "type": "string",
        "required": true,
        "description": "3-letter club abbreviation."
      },
      {
        "name": "season",
        "in": "path",
        "type": "string",
        "required": true,
        "description": "Concatenated-year season, e.g. 20242025."
      }
    ]
  },
  {
    "name": "nhl_scores",
    "provider": "nhl",
    "group": "nhl.game",
    "capabilities": [
      "sport.match_score",
      "sport.in_play"
    ],
    "description": "Live scoreboard: every game on a date with current score, clock and period.",
    "base": "default",
    "path": "/score/{date}",
    "params": [
      {
        "name": "date",
        "in": "path",
        "type": "string",
        "required": false,
        "default": "now",
        "description": "YYYY-MM-DD, or 'now' for today."
      }
    ]
  },
  {
    "name": "nhl_boxscore",
    "provider": "nhl",
    "group": "nhl.game",
    "capabilities": [
      "sport.match_boxscore",
      "stats.player_match"
    ],
    "description": "Full box score for one game: both lineups with goals, assists, plus-minus, shots, hits, blocks and time on ice.",
    "base": "default",
    "path": "/gamecenter/{gameId}/boxscore",
    "params": [
      {
        "name": "gameId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "NHL game id (from nhl_schedule / nhl_scores)."
      }
    ]
  },
  {
    "name": "nhl_game_landing",
    "provider": "nhl",
    "group": "nhl.game",
    "capabilities": [
      "sport.match_detail",
      "stats.play_by_play"
    ],
    "description": "Game landing page: scoring summary by period, three stars, penalties and team game stats.",
    "base": "default",
    "path": "/gamecenter/{gameId}/landing",
    "params": [
      {
        "name": "gameId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "NHL game id."
      }
    ]
  },
  {
    "name": "nhl_standings",
    "provider": "nhl",
    "group": "nhl.stats",
    "capabilities": [
      "stats.ladder"
    ],
    "description": "League standings with division/conference/wildcard sequencing and clinch indicators.",
    "base": "default",
    "path": "/standings/{date}",
    "params": [
      {
        "name": "date",
        "in": "path",
        "type": "string",
        "required": false,
        "default": "now",
        "description": "YYYY-MM-DD for standings as at that date, or 'now'."
      }
    ]
  },
  {
    "name": "nhl_skater_leaders",
    "provider": "nhl",
    "group": "nhl.stats",
    "capabilities": [
      "stats.leaders_season"
    ],
    "description": "League leaders among skaters \u2014 goals, assists, points, plus-minus, power-play and short-handed goals, penalty minutes, ice time.",
    "base": "default",
    "path": "/skater-stats-leaders/{season_or_current}",
    "params": [
      {
        "name": "season_or_current",
        "in": "path",
        "type": "string",
        "required": false,
        "default": "current",
        "description": "'current', or a concatenated-year season, e.g. 20242025."
      },
      {
        "name": "categories",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Restrict to one category, e.g. 'points', 'goals', 'assists'."
      },
      {
        "name": "limit",
        "in": "query",
        "type": "integer",
        "required": false,
        "default": 10,
        "description": "Leaders per category. -1 returns all."
      }
    ]
  },
  {
    "name": "nhl_goalie_leaders",
    "provider": "nhl",
    "group": "nhl.stats",
    "capabilities": [
      "stats.leaders_season"
    ],
    "description": "League leaders among goalies \u2014 wins, save percentage, goals-against average and shutouts.",
    "base": "default",
    "path": "/goalie-stats-leaders/{season_or_current}",
    "params": [
      {
        "name": "season_or_current",
        "in": "path",
        "type": "string",
        "required": false,
        "default": "current",
        "description": "'current', or a concatenated-year season."
      },
      {
        "name": "categories",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Restrict to one category, e.g. 'wins', 'savePctg', 'goalsAgainstAverage', 'shutouts'."
      },
      {
        "name": "limit",
        "in": "query",
        "type": "integer",
        "required": false,
        "default": 10,
        "description": "Leaders per category. -1 returns all."
      }
    ]
  },
  {
    "name": "mlb_sports",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "sport.competitions_list"
    ],
    "description": "Sport catalogue \u2014 the sportId lookup (1 = Major League Baseball; others are MiLB levels, college, international).",
    "base": "default",
    "path": "/sports",
    "params": [
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Filter to one sport."
      }
    ]
  },
  {
    "name": "mlb_leagues",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "sport.competitions_list"
    ],
    "description": "League catalogue \u2014 e.g. American League (103) and National League (104). Pass sportId=1 for MLB.",
    "base": "default",
    "path": "/league",
    "params": [
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "default": 1,
        "description": "Sport id (1 = MLB)."
      },
      {
        "name": "leagueIds",
        "in": "query",
        "type": "string_csv",
        "required": false,
        "description": "Filter to specific league ids (e.g. 103, 104)."
      },
      {
        "name": "seasons",
        "in": "query",
        "type": "string_csv",
        "required": false,
        "description": "Season year(s)."
      }
    ]
  },
  {
    "name": "mlb_divisions",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "sport.competitions_list"
    ],
    "description": "Division catalogue (AL/NL East, Central, West) with their league + sport links.",
    "base": "default",
    "path": "/divisions",
    "params": [
      {
        "name": "divisionId",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Filter to one division."
      },
      {
        "name": "leagueId",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Filter by league."
      },
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Filter by sport."
      }
    ]
  },
  {
    "name": "mlb_teams",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "ref.teams"
    ],
    "description": "Team catalogue \u2014 id, name, abbreviation, location, league/division, home venue. Pass sportId=1 for the 30 MLB clubs.",
    "base": "default",
    "path": "/teams",
    "params": [
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "default": 1,
        "description": "Sport id (1 = MLB)."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Season year."
      },
      {
        "name": "leagueIds",
        "in": "query",
        "type": "string_csv",
        "required": false,
        "description": "Filter by league id(s)."
      },
      {
        "name": "hydrate",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Embed related objects (e.g. 'venue,league,division')."
      }
    ]
  },
  {
    "name": "mlb_team_roster",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "ref.players"
    ],
    "description": "A team's roster \u2014 players with position and jersey number. rosterType selects active / 40-man / full-season / depth chart.",
    "base": "default",
    "path": "/teams/{teamId}/roster",
    "params": [
      {
        "name": "teamId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Team id (from mlb_teams)."
      },
      {
        "name": "rosterType",
        "in": "query",
        "type": "string",
        "required": false,
        "default": "active",
        "description": "active | 40Man | fullSeason | fullRoster | depthChart | gameday."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Season year."
      },
      {
        "name": "date",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Roster as of a date (YYYY-MM-DD)."
      },
      {
        "name": "hydrate",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Embed related objects (e.g. 'person(stats(type=season))')."
      }
    ]
  },
  {
    "name": "mlb_player",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "ref.players",
      "stats.player_profile"
    ],
    "description": "Player biographical profile \u2014 name, DOB, bats/throws, height/weight, position, debut, current team. One personId.",
    "base": "default",
    "path": "/people/{personId}",
    "params": [
      {
        "name": "personId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Player id (from a roster, schedule, boxscore or mlb_player_search)."
      },
      {
        "name": "hydrate",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Embed related objects (e.g. 'currentTeam,stats(type=season)')."
      }
    ]
  },
  {
    "name": "mlb_player_search",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "ref.players"
    ],
    "description": "Find players by name \u2014 resolves a name to personId(s) and basic bio.",
    "base": "default",
    "path": "/people/search",
    "params": [
      {
        "name": "names",
        "in": "query",
        "type": "string",
        "required": true,
        "description": "Name to search (e.g. 'Aaron Judge')."
      },
      {
        "name": "limit",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Max results."
      }
    ]
  },
  {
    "name": "mlb_venues",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "ref.venues"
    ],
    "description": "Venue detail for one or more venueIds \u2014 name, location, field/roof info.",
    "base": "default",
    "path": "/venues",
    "params": [
      {
        "name": "venueIds",
        "in": "query",
        "type": "string_csv",
        "required": true,
        "description": "Venue id(s) (from a team's venue or a game)."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Season year."
      },
      {
        "name": "hydrate",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Embed related objects (e.g. 'location,fieldInfo')."
      }
    ]
  },
  {
    "name": "mlb_seasons",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "ref.seasons"
    ],
    "description": "Season catalogue with key dates (regular-season start/end, postseason, etc.). Pass sportId=1.",
    "base": "default",
    "path": "/seasons",
    "params": [
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "default": 1,
        "description": "Sport id (1 = MLB)."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Filter to one season year."
      }
    ]
  },
  {
    "name": "mlb_seasons_all",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "ref.seasons"
    ],
    "description": "Every season in MLB history (151+) with key dates \u2014 the /seasons/all catalogue. (Plain /seasons only returns the current season; an ?all=true query there is a no-op.)",
    "base": "default",
    "path": "/seasons/all",
    "params": [
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "default": 1,
        "description": "Sport id (1 = MLB)."
      },
      {
        "name": "divisionId",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Filter by division."
      },
      {
        "name": "leagueId",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Filter by league (103=AL, 104=NL)."
      }
    ]
  },
  {
    "name": "mlb_schedule",
    "provider": "mlb",
    "group": "mlb.schedule",
    "capabilities": [
      "sport.fixtures_by_date"
    ],
    "description": "Game schedule \u2014 by single date or startDate/endDate range, optionally for one team. Each game carries gamePk, status, teams and score.",
    "base": "default",
    "path": "/schedule",
    "params": [
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "default": 1,
        "description": "Sport id (1 = MLB)."
      },
      {
        "name": "date",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Single date (YYYY-MM-DD)."
      },
      {
        "name": "startDate",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Range start (YYYY-MM-DD); use with endDate."
      },
      {
        "name": "endDate",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Range end (YYYY-MM-DD)."
      },
      {
        "name": "teamId",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Filter to one team."
      },
      {
        "name": "gameTypes",
        "in": "query",
        "type": "string_csv",
        "required": false,
        "description": "Game type code(s): R (regular), F/D/L/W (postseason), S (spring), etc."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Season year."
      },
      {
        "name": "hydrate",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Embed related objects (e.g. 'team,linescore,probablePitcher,decisions')."
      }
    ]
  },
  {
    "name": "mlb_boxscore",
    "provider": "mlb",
    "group": "mlb.game",
    "capabilities": [
      "sport.match_boxscore",
      "stats.player_match"
    ],
    "description": "Full game boxscore \u2014 both teams' batting + pitching lines per player, team totals, officials and top performers.",
    "base": "default",
    "path": "/game/{gamePk}/boxscore",
    "params": [
      {
        "name": "gamePk",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Game id (from mlb_schedule)."
      },
      {
        "name": "timecode",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Point-in-time snapshot (YYYYMMDD_HHMMSS)."
      }
    ]
  },
  {
    "name": "mlb_linescore",
    "provider": "mlb",
    "group": "mlb.game",
    "capabilities": [
      "sport.match_score"
    ],
    "description": "Game linescore \u2014 runs per inning, R/H/E totals, current inning + state, and on-base/defense for live games.",
    "base": "default",
    "path": "/game/{gamePk}/linescore",
    "params": [
      {
        "name": "gamePk",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Game id."
      },
      {
        "name": "timecode",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Point-in-time snapshot (YYYYMMDD_HHMMSS)."
      }
    ]
  },
  {
    "name": "mlb_playbyplay",
    "provider": "mlb",
    "group": "mlb.game",
    "capabilities": [
      "stats.play_by_play"
    ],
    "description": "Pitch-by-pitch / play-by-play log \u2014 every plate appearance with result, pitches, counts, runners and scoring-play flags.",
    "base": "default",
    "path": "/game/{gamePk}/playByPlay",
    "params": [
      {
        "name": "gamePk",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Game id."
      },
      {
        "name": "timecode",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Point-in-time snapshot (YYYYMMDD_HHMMSS)."
      }
    ]
  },
  {
    "name": "mlb_live_feed",
    "provider": "mlb",
    "group": "mlb.game",
    "capabilities": [
      "sport.match_detail"
    ],
    "description": "The complete live game feed (v1.1) \u2014 gameData (teams, players, venue, weather, probables) + liveData (boxscore, linescore, full plays). The firehose; large.",
    "base": "live",
    "path": "/game/{gamePk}/feed/live",
    "params": [
      {
        "name": "gamePk",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Game id."
      },
      {
        "name": "timecode",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Point-in-time snapshot (YYYYMMDD_HHMMSS); omit for latest."
      },
      {
        "name": "hydrate",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Additional hydrations."
      }
    ]
  },
  {
    "name": "mlb_standings",
    "provider": "mlb",
    "group": "mlb.stats",
    "capabilities": [
      "stats.ladder"
    ],
    "description": "Division standings \u2014 per-team W/L, pct, GB, streak, run differential, wild-card and division ranks. Pass leagueId (103=AL, 104=NL).",
    "base": "default",
    "path": "/standings",
    "params": [
      {
        "name": "leagueId",
        "in": "query",
        "type": "string",
        "required": false,
        "default": "103,104",
        "description": "League id(s): 103=AL, 104=NL (comma-separated)."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Season year (defaults to current)."
      },
      {
        "name": "standingsTypes",
        "in": "query",
        "type": "string",
        "required": false,
        "default": "regularSeason",
        "description": "regularSeason | wildCard | divisionLeaders | springTraining | etc."
      },
      {
        "name": "date",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Standings as of a date (YYYY-MM-DD)."
      },
      {
        "name": "hydrate",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Embed related objects (e.g. 'team')."
      }
    ]
  },
  {
    "name": "mlb_stats",
    "provider": "mlb",
    "group": "mlb.stats",
    "capabilities": [
      "stats.player_season"
    ],
    "description": "Season stats query across players \u2014 by group (hitting/pitching/fielding) and type (season, career, byDateRange, ...). Sort + limit for top-N tables.",
    "base": "default",
    "path": "/stats",
    "params": [
      {
        "name": "stats",
        "in": "query",
        "type": "string",
        "required": false,
        "default": "season",
        "description": "Stat type: season | career | yearByYear | byDateRange | statSplits | ..."
      },
      {
        "name": "group",
        "in": "query",
        "type": "string",
        "required": false,
        "default": "hitting",
        "description": "Stat group: hitting | pitching | fielding."
      },
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "default": 1,
        "description": "Sport id (1 = MLB)."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Season year."
      },
      {
        "name": "playerPool",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "all | qualified | rookies | etc."
      },
      {
        "name": "teamId",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Filter to one team."
      },
      {
        "name": "limit",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Max rows."
      },
      {
        "name": "sortStat",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Stat to sort by (e.g. 'homeRuns')."
      }
    ]
  },
  {
    "name": "mlb_player_stats",
    "provider": "mlb",
    "group": "mlb.stats",
    "capabilities": [
      "stats.player_season",
      "stats.player_career",
      "stats.player_game_log"
    ],
    "description": "One player's stats \u2014 by type (season / career / yearByYear / gameLog) and group (hitting/pitching/fielding).",
    "base": "default",
    "path": "/people/{personId}/stats",
    "params": [
      {
        "name": "personId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Player id."
      },
      {
        "name": "stats",
        "in": "query",
        "type": "string",
        "required": false,
        "default": "season",
        "description": "season | career | yearByYear | gameLog | statSplits."
      },
      {
        "name": "group",
        "in": "query",
        "type": "string",
        "required": false,
        "default": "hitting",
        "description": "hitting | pitching | fielding."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Season year (for season/gameLog types)."
      }
    ]
  },
  {
    "name": "mlb_leaders",
    "provider": "mlb",
    "group": "mlb.stats",
    "capabilities": [
      "stats.leaders_season"
    ],
    "description": "League leaders for one or more categories (homeRuns, battingAverage, era, strikeouts, wins, saves, ...).",
    "base": "default",
    "path": "/stats/leaders",
    "params": [
      {
        "name": "leaderCategories",
        "in": "query",
        "type": "string_csv",
        "required": true,
        "description": "Category code(s): homeRuns, battingAverage, runsBattedIn, era, strikeouts, wins, saves, ..."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Season year."
      },
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "default": 1,
        "description": "Sport id (1 = MLB)."
      },
      {
        "name": "leagueId",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "League id(s): 103=AL, 104=NL."
      },
      {
        "name": "statGroup",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "hitting | pitching | fielding (disambiguates a category)."
      },
      {
        "name": "limit",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Top-N to return."
      }
    ]
  },
  {
    "name": "mlb_draft",
    "provider": "mlb",
    "group": "mlb.extra",
    "capabilities": [
      "sport.draft"
    ],
    "description": "MLB Rule 4 draft results for a year \u2014 picks with player, school/team, position and signing info. Filter by round.",
    "base": "default",
    "path": "/draft/{year}",
    "params": [
      {
        "name": "year",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Draft year (e.g. 2024)."
      },
      {
        "name": "round",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Filter to one round."
      },
      {
        "name": "teamId",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Filter to picks by one team."
      },
      {
        "name": "limit",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Max picks."
      }
    ]
  },
  {
    "name": "mlb_awards_list",
    "provider": "mlb",
    "group": "mlb.extra",
    "capabilities": [],
    "description": "Award definitions catalogue \u2014 every awardId with name, description and sport (the id lookup for mlb_awards).",
    "base": "default",
    "path": "/awards",
    "params": [
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Filter by sport (1 = MLB)."
      },
      {
        "name": "leagueId",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Filter by league (103=AL, 104=NL)."
      }
    ]
  },
  {
    "name": "mlb_awards",
    "provider": "mlb",
    "group": "mlb.extra",
    "capabilities": [
      "sport.awards"
    ],
    "description": "Recipients of an award \u2014 e.g. MLBHOF (Hall of Fame), ALMVP/NLMVP, ALCY/NLCY (Cy Young), ALROY/NLROY (Rookie of the Year). Discover awardIds with mlb_awards_list.",
    "base": "default",
    "path": "/awards/{awardId}/recipients",
    "params": [
      {
        "name": "awardId",
        "in": "path",
        "type": "string",
        "required": true,
        "description": "Award id (e.g. MLBHOF, ALMVP, NLMVP, ALCY, NLCY, ALROY, NLROY)."
      },
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "default": 1,
        "description": "Sport id (1 = MLB)."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Filter to one season."
      }
    ]
  },
  {
    "name": "mlb_attendance",
    "provider": "mlb",
    "group": "mlb.extra",
    "capabilities": [],
    "description": "Attendance figures for a team or league/season \u2014 per-game and aggregate home/away/total gate.",
    "base": "default",
    "path": "/attendance",
    "params": [
      {
        "name": "teamId",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Team id \u2014 takes precedence over leagueId when both are set."
      },
      {
        "name": "leagueId",
        "in": "query",
        "type": "string",
        "required": false,
        "default": "103,104",
        "description": "League id(s): 103=AL, 104=NL. Defaulted so the tool works without a teamId."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Season year."
      },
      {
        "name": "date",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "As-of date (YYYY-MM-DD)."
      }
    ]
  },
  {
    "name": "mlb_team",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "ref.teams"
    ],
    "description": "Single team detail by id \u2014 name, league/division, venue, colours, founding.",
    "base": "default",
    "path": "/teams/{teamId}",
    "params": [
      {
        "name": "teamId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Team id."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Season year."
      },
      {
        "name": "hydrate",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Embed related objects (e.g. 'venue,league,division,social')."
      }
    ]
  },
  {
    "name": "mlb_team_coaches",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "ref.coaches"
    ],
    "description": "A team's coaching staff \u2014 manager, hitting/pitching/bench coaches, etc.",
    "base": "default",
    "path": "/teams/{teamId}/coaches",
    "params": [
      {
        "name": "teamId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Team id."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Season year."
      },
      {
        "name": "date",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "As-of date (YYYY-MM-DD)."
      }
    ]
  },
  {
    "name": "mlb_team_personnel",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "ref.coaches"
    ],
    "description": "A team's front-office / non-uniformed personnel.",
    "base": "default",
    "path": "/teams/{teamId}/personnel",
    "params": [
      {
        "name": "teamId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Team id."
      },
      {
        "name": "date",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "As-of date (YYYY-MM-DD)."
      }
    ]
  },
  {
    "name": "mlb_team_alumni",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "ref.players"
    ],
    "description": "Former players (alumni) for a team in a season + group (hitting/pitching/fielding).",
    "base": "default",
    "path": "/teams/{teamId}/alumni",
    "params": [
      {
        "name": "teamId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Team id."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": true,
        "description": "Season year."
      },
      {
        "name": "group",
        "in": "query",
        "type": "string",
        "required": false,
        "default": "hitting",
        "description": "hitting | pitching | fielding."
      }
    ]
  },
  {
    "name": "mlb_teams_history",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "ref.teams"
    ],
    "description": "Franchise history (name/league/division changes over time) for one or more teams.",
    "base": "default",
    "path": "/teams/history",
    "params": [
      {
        "name": "teamIds",
        "in": "query",
        "type": "string_csv",
        "required": true,
        "description": "Team id(s)."
      },
      {
        "name": "startSeason",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "First season."
      },
      {
        "name": "endSeason",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Last season."
      }
    ]
  },
  {
    "name": "mlb_teams_affiliates",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "ref.teams"
    ],
    "description": "A club's affiliated teams across the minor-league levels.",
    "base": "default",
    "path": "/teams/affiliates",
    "params": [
      {
        "name": "teamIds",
        "in": "query",
        "type": "string_csv",
        "required": true,
        "description": "Parent team id(s)."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Season year."
      },
      {
        "name": "hydrate",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Embed related objects."
      }
    ]
  },
  {
    "name": "mlb_team_uniforms",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "ref.teams"
    ],
    "description": "Uniform assets / descriptions for one or more teams.",
    "base": "default",
    "path": "/uniforms/team",
    "params": [
      {
        "name": "teamIds",
        "in": "query",
        "type": "string_csv",
        "required": true,
        "description": "Team id(s)."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Season year."
      }
    ]
  },
  {
    "name": "mlb_conferences",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "sport.competitions_list"
    ],
    "description": "Conference catalogue (used by some leagues / amateur levels).",
    "base": "default",
    "path": "/conferences",
    "params": [
      {
        "name": "conferenceId",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Filter to one conference."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Season year."
      }
    ]
  },
  {
    "name": "mlb_people",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "ref.players"
    ],
    "description": "Batch player profiles for a list of personIds (the multi-id form of mlb_player).",
    "base": "default",
    "path": "/people",
    "params": [
      {
        "name": "personIds",
        "in": "query",
        "type": "string_csv",
        "required": true,
        "description": "Player id(s)."
      },
      {
        "name": "hydrate",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Embed related objects (e.g. 'currentTeam,stats(type=season)')."
      }
    ]
  },
  {
    "name": "mlb_people_changes",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "ref.players"
    ],
    "description": "Player records changed since a timestamp \u2014 a polling/sync helper (the people-side sibling of mlb_game_changes).",
    "base": "default",
    "path": "/people/changes",
    "params": [
      {
        "name": "updatedSince",
        "in": "query",
        "type": "string",
        "required": true,
        "description": "ISO timestamp (e.g. 2026-06-01T00:00:00Z)."
      },
      {
        "name": "fields",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Trim the response to these fields."
      }
    ]
  },
  {
    "name": "mlb_sports_players",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "ref.players"
    ],
    "description": "All players in a sport for a season \u2014 the full player catalogue (name \u2192 id resolution). sportId=1 for MLB.",
    "base": "default",
    "path": "/sports/{sportId}/players",
    "params": [
      {
        "name": "sportId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Sport id (1 = MLB)."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": true,
        "description": "Season year."
      },
      {
        "name": "hydrate",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Embed related objects."
      }
    ]
  },
  {
    "name": "mlb_season",
    "provider": "mlb",
    "group": "mlb.reference",
    "capabilities": [
      "ref.seasons"
    ],
    "description": "Single season detail by seasonId \u2014 key dates and game-count info.",
    "base": "default",
    "path": "/seasons/{seasonId}",
    "params": [
      {
        "name": "seasonId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Season year/id."
      },
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "default": 1,
        "description": "Sport id (1 = MLB)."
      }
    ]
  },
  {
    "name": "mlb_schedule_postseason",
    "provider": "mlb",
    "group": "mlb.schedule",
    "capabilities": [
      "sport.fixtures_by_date"
    ],
    "description": "Postseason schedule \u2014 all playoff games (optionally a single season / series type).",
    "base": "default",
    "path": "/schedule/postseason",
    "params": [
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "default": 1,
        "description": "Sport id (1 = MLB)."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Season year."
      },
      {
        "name": "gameTypes",
        "in": "query",
        "type": "string_csv",
        "required": false,
        "description": "Postseason game type code(s): F, D, L, W."
      },
      {
        "name": "hydrate",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Embed related objects."
      }
    ]
  },
  {
    "name": "mlb_schedule_postseason_series",
    "provider": "mlb",
    "group": "mlb.schedule",
    "capabilities": [
      "sport.fixtures_by_date"
    ],
    "description": "Postseason series view \u2014 games grouped by series (e.g. ALDS, NLCS, World Series).",
    "base": "default",
    "path": "/schedule/postseason/series",
    "params": [
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "default": 1,
        "description": "Sport id (1 = MLB)."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Season year."
      }
    ]
  },
  {
    "name": "mlb_schedule_postseason_tunein",
    "provider": "mlb",
    "group": "mlb.schedule",
    "capabilities": [
      "broadcast.schedule",
      "sport.fixtures_by_date"
    ],
    "description": "Postseason broadcast 'tune-in' info (where/when to watch playoff games).",
    "base": "default",
    "path": "/schedule/postseason/tuneIn",
    "params": [
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "default": 1,
        "description": "Sport id (1 = MLB)."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Season year."
      }
    ]
  },
  {
    "name": "mlb_schedule_tied",
    "provider": "mlb",
    "group": "mlb.schedule",
    "capabilities": [
      "sport.fixtures_by_date"
    ],
    "description": "Tie-breaker / tied games for a season.",
    "base": "default",
    "path": "/schedule/games/tied",
    "params": [
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": true,
        "description": "Season year."
      },
      {
        "name": "gameTypes",
        "in": "query",
        "type": "string_csv",
        "required": false,
        "description": "Game type code(s)."
      },
      {
        "name": "hydrate",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Embed related objects."
      }
    ]
  },
  {
    "name": "mlb_game_win_probability",
    "provider": "mlb",
    "group": "mlb.game",
    "capabilities": [
      "stats.win_probability"
    ],
    "description": "Win-probability time series for a game \u2014 WP after each play, with leverage index.",
    "base": "default",
    "path": "/game/{gamePk}/winProbability",
    "params": [
      {
        "name": "gamePk",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Game id."
      },
      {
        "name": "timecode",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Point-in-time snapshot (YYYYMMDD_HHMMSS)."
      }
    ]
  },
  {
    "name": "mlb_game_context_metrics",
    "provider": "mlb",
    "group": "mlb.game",
    "capabilities": [
      "stats.advanced_metrics"
    ],
    "description": "Context metrics for a game \u2014 leverage, win-probability and run-expectancy context for the current/most-recent state.",
    "base": "default",
    "path": "/game/{gamePk}/contextMetrics",
    "params": [
      {
        "name": "gamePk",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Game id."
      },
      {
        "name": "timecode",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Point-in-time snapshot."
      }
    ]
  },
  {
    "name": "mlb_game_content",
    "provider": "mlb",
    "group": "mlb.game",
    "capabilities": [
      "content.video"
    ],
    "description": "Editorial / media content for a game \u2014 highlights, recap, media, and (when present) the box-score-and-storylines bundle.",
    "base": "default",
    "path": "/game/{gamePk}/content",
    "params": [
      {
        "name": "gamePk",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Game id."
      }
    ]
  },
  {
    "name": "mlb_player_game_stats",
    "provider": "mlb",
    "group": "mlb.game",
    "capabilities": [
      "stats.player_match"
    ],
    "description": "One player's stat line for one specific game (batting/pitching/fielding for that gamePk).",
    "base": "default",
    "path": "/people/{personId}/stats/game/{gamePk}",
    "params": [
      {
        "name": "personId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Player id."
      },
      {
        "name": "gamePk",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Game id."
      }
    ]
  },
  {
    "name": "mlb_game_changes",
    "provider": "mlb",
    "group": "mlb.game",
    "capabilities": [
      "sport.fixtures_by_date"
    ],
    "description": "Games changed since a timestamp \u2014 a polling helper to detect updated games.",
    "base": "default",
    "path": "/game/changes",
    "params": [
      {
        "name": "updatedSince",
        "in": "query",
        "type": "string",
        "required": true,
        "description": "ISO timestamp (e.g. 2025-09-01T00:00:00Z)."
      },
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "default": 1,
        "description": "Sport id (1 = MLB)."
      },
      {
        "name": "fields",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Trim the response to these fields."
      }
    ]
  },
  {
    "name": "mlb_game_uniforms",
    "provider": "mlb",
    "group": "mlb.game",
    "capabilities": [
      "ref.teams"
    ],
    "description": "Uniforms worn in one or more games.",
    "base": "default",
    "path": "/uniforms/game",
    "params": [
      {
        "name": "gamePks",
        "in": "query",
        "type": "string_csv",
        "required": true,
        "description": "Game id(s)."
      }
    ]
  },
  {
    "name": "mlb_team_stats",
    "provider": "mlb",
    "group": "mlb.stats",
    "capabilities": [
      "stats.team_season"
    ],
    "description": "One team's aggregate stats \u2014 by season + group (hitting/pitching/fielding) and stat type.",
    "base": "default",
    "path": "/teams/{teamId}/stats",
    "params": [
      {
        "name": "teamId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Team id."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": true,
        "description": "Season year."
      },
      {
        "name": "group",
        "in": "query",
        "type": "string",
        "required": false,
        "default": "hitting",
        "description": "hitting | pitching | fielding."
      },
      {
        "name": "stats",
        "in": "query",
        "type": "string",
        "required": false,
        "default": "season",
        "description": "season | career | yearByYear | ..."
      },
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "default": 1,
        "description": "Sport id (1 = MLB)."
      }
    ]
  },
  {
    "name": "mlb_teams_stats",
    "provider": "mlb",
    "group": "mlb.stats",
    "capabilities": [
      "stats.team_season"
    ],
    "description": "Aggregate stats across all teams \u2014 league-wide team leaderboard by season + group. Sort + limit for top-N.",
    "base": "default",
    "path": "/teams/stats",
    "params": [
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": true,
        "description": "Season year."
      },
      {
        "name": "group",
        "in": "query",
        "type": "string",
        "required": false,
        "default": "hitting",
        "description": "hitting | pitching | fielding."
      },
      {
        "name": "stats",
        "in": "query",
        "type": "string",
        "required": false,
        "default": "season",
        "description": "Stat type."
      },
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "default": 1,
        "description": "Sport id (1 = MLB)."
      },
      {
        "name": "sortStat",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Stat to sort by."
      },
      {
        "name": "limit",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Max rows."
      }
    ]
  },
  {
    "name": "mlb_team_leaders",
    "provider": "mlb",
    "group": "mlb.stats",
    "capabilities": [
      "stats.leaders_season"
    ],
    "description": "A team's statistical leaders for given categories (e.g. homeRuns, era) in a season.",
    "base": "default",
    "path": "/teams/{teamId}/leaders",
    "params": [
      {
        "name": "teamId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Team id."
      },
      {
        "name": "leaderCategories",
        "in": "query",
        "type": "string_csv",
        "required": true,
        "description": "Category code(s): homeRuns, battingAverage, era, ..."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": true,
        "description": "Season year."
      },
      {
        "name": "leaderGameTypes",
        "in": "query",
        "type": "string_csv",
        "required": false,
        "description": "Game type code(s)."
      },
      {
        "name": "limit",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Top-N."
      }
    ]
  },
  {
    "name": "mlb_game_pace",
    "provider": "mlb",
    "group": "mlb.stats",
    "capabilities": [],
    "description": "Game-pace / tempo metrics for a season (pitches per game, time of game, etc.), optionally by team.",
    "base": "default",
    "path": "/gamePace",
    "params": [
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": true,
        "description": "Season year."
      },
      {
        "name": "teamIds",
        "in": "query",
        "type": "string_csv",
        "required": false,
        "description": "Filter to team(s)."
      },
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "default": 1,
        "description": "Sport id (1 = MLB)."
      }
    ]
  },
  {
    "name": "mlb_high_low",
    "provider": "mlb",
    "group": "mlb.stats",
    "capabilities": [],
    "description": "High / low stat records for an org level \u2014 top and bottom performances for a sortStat in a season.",
    "base": "default",
    "path": "/highLow/{orgType}",
    "params": [
      {
        "name": "orgType",
        "in": "path",
        "type": "string",
        "required": true,
        "enum": [
          "player",
          "team",
          "division",
          "league",
          "sport"
        ],
        "description": "Org level for the records."
      },
      {
        "name": "sortStat",
        "in": "query",
        "type": "string",
        "required": true,
        "description": "Stat to rank by (e.g. 'homeRuns'). See mlb_meta(type='statTypes')."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": true,
        "description": "Season year."
      },
      {
        "name": "gameType",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Game type code."
      },
      {
        "name": "limit",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Top-N."
      }
    ]
  },
  {
    "name": "mlb_transactions",
    "provider": "mlb",
    "group": "mlb.extra",
    "capabilities": [
      "sport.transactions"
    ],
    "description": "Roster transactions \u2014 signings, trades, call-ups, IL moves, DFA, etc. Filter by team, player, single date or date range.",
    "base": "default",
    "path": "/transactions",
    "params": [
      {
        "name": "teamId",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Filter to one team."
      },
      {
        "name": "playerId",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Filter to one player."
      },
      {
        "name": "date",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Single date (YYYY-MM-DD)."
      },
      {
        "name": "startDate",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Range start (YYYY-MM-DD); use with endDate."
      },
      {
        "name": "endDate",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Range end (YYYY-MM-DD)."
      },
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Sport id."
      }
    ]
  },
  {
    "name": "mlb_free_agents",
    "provider": "mlb",
    "group": "mlb.extra",
    "capabilities": [
      "sport.transactions"
    ],
    "description": "Free agents for a season \u2014 players and their from/to-team signing info.",
    "base": "default",
    "path": "/people/freeAgents",
    "params": [
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": true,
        "description": "Season year."
      },
      {
        "name": "leagueId",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "League id(s): 103=AL, 104=NL."
      },
      {
        "name": "order",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Sort order."
      }
    ]
  },
  {
    "name": "mlb_draft_prospects",
    "provider": "mlb",
    "group": "mlb.extra",
    "capabilities": [
      "sport.draft"
    ],
    "description": "Draft prospects for a year (the pre-draft prospect board).",
    "base": "default",
    "path": "/draft/prospects/{year}",
    "params": [
      {
        "name": "year",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Draft year."
      },
      {
        "name": "limit",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Max prospects."
      },
      {
        "name": "round",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "Filter to a round."
      }
    ]
  },
  {
    "name": "mlb_jobs",
    "provider": "mlb",
    "group": "mlb.extra",
    "capabilities": [
      "ref.officials"
    ],
    "description": "People holding a job type for a season \u2014 jobType e.g. UMPR (umpires), SCORER, DATACASTER, BROADCASTER, COACH.",
    "base": "default",
    "path": "/jobs",
    "params": [
      {
        "name": "jobType",
        "in": "query",
        "type": "string",
        "required": true,
        "description": "Job type code (see mlb_meta(type='jobTypes'))."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Season year."
      },
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "default": 1,
        "description": "Sport id (1 = MLB)."
      }
    ]
  },
  {
    "name": "mlb_umpires",
    "provider": "mlb",
    "group": "mlb.extra",
    "capabilities": [
      "ref.officials"
    ],
    "description": "Current umpire crew list.",
    "base": "default",
    "path": "/jobs/umpires",
    "params": [
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Sport id."
      },
      {
        "name": "date",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "As-of date."
      }
    ]
  },
  {
    "name": "mlb_datacasters",
    "provider": "mlb",
    "group": "mlb.extra",
    "capabilities": [
      "ref.officials"
    ],
    "description": "Datacaster (official scorer-adjacent stringer) assignments.",
    "base": "default",
    "path": "/jobs/datacasters",
    "params": [
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Sport id."
      },
      {
        "name": "date",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "As-of date."
      }
    ]
  },
  {
    "name": "mlb_official_scorers",
    "provider": "mlb",
    "group": "mlb.extra",
    "capabilities": [
      "ref.officials"
    ],
    "description": "Official scorer assignments.",
    "base": "default",
    "path": "/jobs/officialScorers",
    "params": [
      {
        "name": "sportId",
        "in": "query",
        "type": "integer",
        "required": false,
        "description": "Sport id."
      },
      {
        "name": "date",
        "in": "query",
        "type": "string",
        "required": false,
        "description": "As-of date."
      }
    ]
  },
  {
    "name": "mlb_home_run_derby",
    "provider": "mlb",
    "group": "mlb.extra",
    "capabilities": [],
    "description": "Home Run Derby bracket + results for a derby gamePk.",
    "base": "default",
    "path": "/homeRunDerby/{gamePk}",
    "params": [
      {
        "name": "gamePk",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "Derby game id."
      }
    ]
  },
  {
    "name": "mlb_allstar_ballot",
    "provider": "mlb",
    "group": "mlb.extra",
    "capabilities": [],
    "description": "All-Star Game ballot candidates for a league + season.",
    "base": "default",
    "path": "/league/{leagueId}/allStarBallot",
    "params": [
      {
        "name": "leagueId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "League id (103=AL, 104=NL)."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": true,
        "description": "Season year."
      }
    ]
  },
  {
    "name": "mlb_allstar_writeins",
    "provider": "mlb",
    "group": "mlb.extra",
    "capabilities": [],
    "description": "All-Star write-in candidates for a league + season.",
    "base": "default",
    "path": "/league/{leagueId}/allStarWriteIns",
    "params": [
      {
        "name": "leagueId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "League id (103=AL, 104=NL)."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": true,
        "description": "Season year."
      }
    ]
  },
  {
    "name": "mlb_allstar_final_vote",
    "provider": "mlb",
    "group": "mlb.extra",
    "capabilities": [],
    "description": "All-Star 'Final Vote' candidates for a league + season.",
    "base": "default",
    "path": "/league/{leagueId}/allStarFinalVote",
    "params": [
      {
        "name": "leagueId",
        "in": "path",
        "type": "integer",
        "required": true,
        "description": "League id (103=AL, 104=NL)."
      },
      {
        "name": "season",
        "in": "query",
        "type": "integer",
        "required": true,
        "description": "Season year."
      }
    ]
  },
  {
    "name": "mlb_meta",
    "provider": "mlb",
    "group": "mlb.meta",
    "capabilities": [],
    "description": "Meta lookup \u2014 fetch the valid values for a parameter used elsewhere (stat types, positions, game types, pitch codes, etc.). One tool over the API's /{type} endpoint.",
    "base": "default",
    "path": "/{type}",
    "params": [
      {
        "name": "type",
        "in": "path",
        "type": "string",
        "required": true,
        "enum": [
          "awards",
          "baseballStats",
          "eventTypes",
          "gameStatus",
          "gameTypes",
          "hitTrajectories",
          "jobTypes",
          "languages",
          "leagueLeaderTypes",
          "logicalEvents",
          "metrics",
          "pitchCodes",
          "pitchTypes",
          "platforms",
          "positions",
          "reviewReasons",
          "rosterTypes",
          "scheduleEventTypes",
          "situationCodes",
          "sky",
          "standingsTypes",
          "statGroups",
          "statTypes",
          "windDirection"
        ],
        "description": "Which lookup table to return."
      }
    ]
  },
  {
    "name": "nba_scoreboard_today",
    "provider": "nba",
    "group": "nba.public.cdn",
    "capabilities": [
      "sport.fixtures_by_date",
      "sport.match_score",
      "sport.in_play"
    ],
    "description": "Today's games from the live CDN scoreboard: matchups, period/clock state, live scores and game ids. The fastest way to get today's gameId values for nba_boxscore / nba_playbyplay.",
    "base": "cdn",
    "path": "/static/json/liveData/scoreboard/todaysScoreboard_00.json",
    "params": []
  },
  {
    "name": "nba_schedule",
    "provider": "nba",
    "group": "nba.public.cdn",
    "capabilities": [
      "sport.fixtures_by_date",
      "sport.season_summary",
      "ref.seasons"
    ],
    "description": "Full league schedule for the current season (every game, date, broadcasters, arena). Large payload (~8 MB) \u2014 prefer nba_scoreboard_today for just today.",
    "base": "cdn",
    "path": "/static/json/staticData/scheduleLeagueV2_1.json",
    "params": []
  },
  {
    "name": "nba_boxscore",
    "provider": "nba",
    "group": "nba.public.cdn",
    "capabilities": [
      "sport.match_boxscore",
      "stats.player_match",
      "sport.match_score"
    ],
    "description": "Live/final box score for one game from the CDN: per-player and per-team stat lines, by period. gameId comes from nba_scoreboard_today or nba_schedule.",
    "base": "cdn",
    "path": "/static/json/liveData/boxscore/boxscore_{gameId}.json",
    "params": [
      {
        "name": "gameId",
        "in": "path",
        "type": "string",
        "required": true,
        "description": "10-digit NBA game id, e.g. 0022300001 (from nba_scoreboard_today / nba_schedule)."
      }
    ]
  },
  {
    "name": "nba_playbyplay",
    "provider": "nba",
    "group": "nba.public.cdn",
    "capabilities": [
      "stats.play_by_play"
    ],
    "description": "Event-level play-by-play log for one game from the CDN: every action with clock, score, player and description. gameId from nba_scoreboard_today / nba_schedule.",
    "base": "cdn",
    "path": "/static/json/liveData/playbyplay/playbyplay_{gameId}.json",
    "params": [
      {
        "name": "gameId",
        "in": "path",
        "type": "string",
        "required": true,
        "description": "10-digit NBA game id, e.g. 0022300001."
      }
    ]
  },
  {
    "name": "nba_odds_today",
    "provider": "nba",
    "group": "nba.public.cdn",
    "capabilities": [
      "sport.prices"
    ],
    "description": "Sportsbook odds for today's games from the live CDN odds feed (spread, money line, total per game and book).",
    "base": "cdn",
    "path": "/static/json/liveData/odds/odds_todaysGames.json",
    "params": []
  }
];

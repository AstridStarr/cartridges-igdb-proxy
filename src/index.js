// SPDX-License-Identifier: GPL-3.0-or-later

const KV_TOKEN_KEY = "twitch_oauth_token";
const IGDB_API_BASE = "https://api.igdb.com/v4";
const TWITCH_TOKEN_URL = "https://id.twitch.tv/oauth2/token";

const SEARCH_CACHE_TTL_SEC = 3600;       // 1 hour
const SEARCH_SWR_SEC = 600;              // 10 min stale-while-revalidate
const HOME_CACHE_TTL_SEC = 3600;         // 1 hour
const HOME_SWR_SEC = 600;                // 10 min stale-while-revalidate
const GAME_DETAIL_CACHE_TTL_SEC = 86400; // 24 hours
const GAME_DETAIL_SWR_SEC = 3600;        // 1 hour stale-while-revalidate

const SEARCH_POOL_LIMIT = 100;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

// IGDB game_type IDs:
// 0=Main Game, 1=DLC, 2=Expansion, 3=Bundle, 4=Standalone Expansion,
// 5=Mod, 6=Episode, 7=Season, 8=Remake, 9=Remaster, 10=Expanded Game,
// 11=Port, 12=Fork, 13=Pack, 14=Update
const SEARCH_ALLOWED_GAME_TYPES = "(0,8,9,10)";

const SEARCH_FIELDS = [
  "id",
  "name",
  "slug",
  "summary",
  "game_type",
  "first_release_date",
  "rating",
  "rating_count",
  "aggregated_rating",
  "aggregated_rating_count",
  "total_rating",
  "total_rating_count",
  "hypes",
  "cover.image_id",
  "genres.name",
  "platforms.name",
  "platforms.abbreviation",
  "external_games.external_game_source",
  "external_games.category",
  "external_games.uid",
  "external_games.url",
].join(",");

const HOME_CARD_FIELDS = [
  "id",
  "name",
  "slug",
  "summary",
  "first_release_date",
  "rating",
  "rating_count",
  "aggregated_rating",
  "aggregated_rating_count",
  "total_rating",
  "total_rating_count",
  "hypes",
  "cover.image_id",
  "genres.name",
  "platforms.name",
  "platforms.abbreviation",
].join(",");

const DETAIL_FIELDS = [
  "id",
  "name",
  "slug",
  "summary",
  "storyline",
  "game_type",
  "first_release_date",
  "rating",
  "rating_count",
  "aggregated_rating",
  "aggregated_rating_count",
  "total_rating",
  "total_rating_count",
  "hypes",
  "cover.image_id",
  "screenshots.image_id",
  "artworks.image_id",
  "genres.name",
  "themes.name",
  "platforms.name",
  "platforms.abbreviation",
  "involved_companies.company.name",
  "involved_companies.developer",
  "involved_companies.publisher",
  "external_games.external_game_source",
  "external_games.category",
  "external_games.uid",
  "external_games.url",
  "websites.category",
  "websites.url",
  "parent_game.id",
  "parent_game.name",
  "parent_game.cover.image_id",
  "parent_game.first_release_date",
  "version_parent.id",
  "version_parent.name",
  "version_parent.cover.image_id",
  "version_parent.first_release_date",
  "dlcs.id",
  "dlcs.name",
  "dlcs.cover.image_id",
  "dlcs.first_release_date",
  "expansions.id",
  "expansions.name",
  "expansions.cover.image_id",
  "expansions.first_release_date",
  "standalone_expansions.id",
  "standalone_expansions.name",
  "standalone_expansions.cover.image_id",
  "standalone_expansions.first_release_date",
  "remakes.id",
  "remakes.name",
  "remakes.cover.image_id",
  "remakes.first_release_date",
  "remasters.id",
  "remasters.name",
  "remasters.cover.image_id",
  "remasters.first_release_date",
  "collections.name",
  "collections.games.id",
  "collections.games.name",
  "collections.games.game_type",
  "collections.games.cover.image_id",
  "collections.games.first_release_date",
  "similar_games.id",
  "similar_games.name",
  "similar_games.cover.image_id",
  "similar_games.first_release_date",
].join(",");

let memoryToken = null;
let inFlightTokenPromise = null;

export function resetMemoryTokenForTests() {
  memoryToken = null;
  inFlightTokenPromise = null;
}

function jsonResponse(payload, status = 200, extraHeaders = {}, isHead = false) {
  return new Response(isHead ? null : JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function toHeadIfNeeded(response, isHead) {
  if (!isHead) return response;
  return new Response(null, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}

function getEdgeCache(env) {
  if (env && env.__TEST_CACHE) return env.__TEST_CACHE;
  if (typeof caches !== "undefined" && caches.default) return caches.default;
  return null;
}

export function escapeApicalypseString(input) {
  return String(input || "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/[;\r\n]/g, " ")
    .trim();
}

export function normalizeTitle(str) {
  return String(str || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function popularityScore(game) {
  const ratingCount = Number(game.total_rating_count || game.rating_count || 0);
  const hypes = Number(game.hypes || 0);
  const rating = Number(game.total_rating || game.rating || 0);
  return ratingCount * 10 + hypes * 8 + rating * 0.2;
}

export function titleMatchScore(gameName, rawQuery) {
  const name = normalizeTitle(gameName);
  const q = normalizeTitle(rawQuery);
  if (!name || !q) return 0;
  if (name === q) return 100;
  if (name.startsWith(q + " ")) return 80;
  if (name.startsWith(q)) return 70;
  if ((" " + name + " ").includes(" " + q + " ")) return 55;
  if (name.includes(q)) return 35;
  const qTokens = q.split(" ").filter(Boolean);
  const matched = qTokens.filter((t) => name.includes(t)).length;
  return qTokens.length > 0 ? Math.round((matched / qTokens.length) * 25) : 0;
}

export function rankSearchResults(games, rawQuery, sortMode) {
  const list = [...games];
  if (sortMode === "popular") {
    list.sort((a, b) => {
      const popDiff = popularityScore(b) - popularityScore(a);
      if (Math.abs(popDiff) > 0.01) return popDiff;
      return titleMatchScore(b.name, rawQuery) - titleMatchScore(a.name, rawQuery);
    });
    return list;
  }

  if (sortMode === "newest") {
    list.sort((a, b) => {
      const dateA = Number.isFinite(a.first_release_date) ? a.first_release_date : -Infinity;
      const dateB = Number.isFinite(b.first_release_date) ? b.first_release_date : -Infinity;
      if (dateB !== dateA) return dateB - dateA;
      return popularityScore(b) - popularityScore(a);
    });
    return list;
  }

  // Default: "relevant" — combines title match quality with log-scaled popularity
  const score = (g) => {
    const match = titleMatchScore(g.name, rawQuery);
    const pop = Math.log10(1 + popularityScore(g)) * 18;
    const coverBonus = g.cover && g.cover.image_id ? 3 : 0;
    return match + pop + coverBonus;
  };
  list.sort((a, b) => score(b) - score(a));
  return list;
}

export function extractSteamAppId(game) {
  if (!game) {
    return null;
  }
  if (Array.isArray(game.external_games)) {
    for (const ext of game.external_games) {
      if (
        ext &&
        (ext.external_game_source === 1 || ext.category === 1) &&
        ext.uid &&
        /^\d+$/.test(String(ext.uid))
      ) {
        return Number(ext.uid);
      }
      if (ext && typeof ext.url === "string") {
        const match = ext.url.match(/store\.steampowered\.com\/app\/(\d+)/i);
        if (match) {
          return Number(match[1]);
        }
      }
    }
  }
  if (Array.isArray(game.websites)) {
    for (const site of game.websites) {
      if (site && typeof site.url === "string") {
        const match = site.url.match(/store\.steampowered\.com\/app\/(\d+)/i);
        if (match) {
          return Number(match[1]);
        }
      }
    }
  }
  return null;
}

function normalizeGameSummary(game) {
  return {
    ...game,
    steam_app_id: extractSteamAppId(game),
  };
}

function toRelatedRef(item, relation) {
  if (!item || typeof item !== "object" || !Number.isInteger(item.id) || !item.name) {
    return null;
  }
  return {
    id: item.id,
    name: item.name,
    cover_image_id: item.cover && typeof item.cover.image_id === "string" ? item.cover.image_id : null,
    first_release_date: Number.isFinite(item.first_release_date) ? item.first_release_date : null,
    relation,
  };
}

export function relationFromCollectionGameType(gameType) {
  switch (gameType) {
    case 1:  // DLC / Addon
    case 14: // Update / Free content pack
      return "dlc";
    case 2:  // Expansion
    case 4:  // Standalone Expansion
      return "expansion";
    case 8:
      return "remake";
    case 9:
      return "remaster";
    case 3:  // Bundle
    case 10: // Expanded Game
    case 13: // Pack
      return "edition";
    case 5:  // Mod
    case 11: // Port
    case 12: // Fork
      return null; // exclude unofficial mods/ports/forks
    default:
      return "series";
  }
}

export function extractRelatedGames(game, versionBlocks) {
  const seen = new Set([game.id]);
  const out = [];

  const pushRef = (item, relation) => {
    if (!relation) return;
    const ref = toRelatedRef(item, relation);
    if (!ref || seen.has(ref.id)) {
      return;
    }
    seen.add(ref.id);
    out.push(ref);
  };

  if (game.parent_game) pushRef(game.parent_game, "parent");
  if (game.version_parent) pushRef(game.version_parent, "parent");

  for (const item of game.expansions || []) pushRef(item, "expansion");
  for (const item of game.standalone_expansions || []) pushRef(item, "expansion");
  for (const item of game.dlcs || []) pushRef(item, "dlc");
  for (const item of game.remakes || []) pushRef(item, "remake");
  for (const item of game.remasters || []) pushRef(item, "remaster");

  if (Array.isArray(versionBlocks)) {
    for (const v of versionBlocks) {
      for (const item of v?.games || []) {
        pushRef(item, "edition");
      }
    }
  }

  for (const col of game.collections || []) {
    const sorted = [...(col?.games || [])].sort((a, b) => {
      const dateA = Number.isFinite(a?.first_release_date)
        ? a.first_release_date
        : Number.MAX_SAFE_INTEGER;
      const dateB = Number.isFinite(b?.first_release_date)
        ? b.first_release_date
        : Number.MAX_SAFE_INTEGER;
      return dateA - dateB;
    });
    for (const item of sorted) {
      const relation = relationFromCollectionGameType(item?.game_type);
      pushRef(item, relation);
    }
  }

  return out.slice(0, 24);
}

export function extractSimilarGames(game) {
  const seen = new Set([game.id]);
  const out = [];
  for (const item of game.similar_games || []) {
    const ref = toRelatedRef(item, "similar");
    if (!ref || seen.has(ref.id)) continue;
    seen.add(ref.id);
    out.push(ref);
  }
  return out.slice(0, 16);
}

export function normalizeTimeToBeat(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const hastily = Number.isFinite(raw.hastily) && raw.hastily > 0 ? Math.round(raw.hastily) : null;
  const normally = Number.isFinite(raw.normally) && raw.normally > 0 ? Math.round(raw.normally) : null;
  const completely = Number.isFinite(raw.completely) && raw.completely > 0 ? Math.round(raw.completely) : null;
  const count = Number.isFinite(raw.count) && raw.count > 0 ? Math.round(raw.count) : null;

  if (hastily === null && normally === null && completely === null) {
    return null;
  }
  return { hastily, normally, completely, count };
}

export async function getTwitchToken(env, forceRefresh = false) {
  if (!env.TWITCH_CLIENT_ID || !env.TWITCH_CLIENT_SECRET) {
    throw new Error("Missing Worker Twitch credentials.");
  }

  const nowSec = Math.floor(Date.now() / 1000);

  if (!forceRefresh && memoryToken && memoryToken.expires_at > nowSec + 3600) {
    return memoryToken.access_token;
  }

  if (inFlightTokenPromise) {
    return inFlightTokenPromise;
  }

  const fetchToken = async () => {
    if (!forceRefresh && env.IGDB_KV) {
      const cached = await env.IGDB_KV.get(KV_TOKEN_KEY, { type: "json" });
      if (cached && cached.access_token && cached.expires_at > nowSec + 3600) {
        memoryToken = cached;
        return cached.access_token;
      }
    }

    const formBody = new URLSearchParams({
      client_id: env.TWITCH_CLIENT_ID,
      client_secret: env.TWITCH_CLIENT_SECRET,
      grant_type: "client_credentials",
    });

    const resp = await fetch(TWITCH_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: formBody.toString(),
    });
    if (!resp.ok) {
      const body = await resp.text();
      console.error(`Twitch OAuth failed (${resp.status}): ${body.slice(0, 300)}`);
      throw new Error(`Twitch OAuth failed (${resp.status})`);
    }

    const data = await resp.json();
    if (!data || typeof data.access_token !== "string" || !data.access_token.trim()) {
      throw new Error("Twitch OAuth returned no access_token");
    }
    const expiresIn = Number(data.expires_in || 3600);
    const record = {
      access_token: data.access_token.trim(),
      expires_at: nowSec + expiresIn,
    };
    memoryToken = record;

    const kvTtl = Math.max(300, expiresIn - 3600);
    if (env.IGDB_KV) {
      await env.IGDB_KV.put(KV_TOKEN_KEY, JSON.stringify(record), { expirationTtl: kvTtl });
    }

    return record.access_token;
  };

  inFlightTokenPromise = fetchToken().finally(() => {
    inFlightTokenPromise = null;
  });
  return inFlightTokenPromise;
}

async function queryIgdb(env, endpoint, apicalypseBody) {
  let token = await getTwitchToken(env, false);

  const send = async (bearer) =>
    fetch(`${IGDB_API_BASE}/${endpoint}`, {
      method: "POST",
      headers: {
        "Client-ID": env.TWITCH_CLIENT_ID,
        Authorization: `Bearer ${bearer}`,
        Accept: "application/json",
        "Content-Type": "text/plain",
      },
      body: apicalypseBody,
    });

  let resp = await send(token);
  if (resp.status === 401) {
    memoryToken = null;
    token = await getTwitchToken(env, true);
    resp = await send(token);
  }

  return resp;
}

async function withEdgeCache(request, env, ctx, cacheKeyUrl, compute) {
  const isHead = request.method === "HEAD";
  const cache = getEdgeCache(env);
  const cacheKey = new Request(cacheKeyUrl, { method: "GET" });

  if (cache) {
    const cached = await cache.match(cacheKey);
    if (cached) {
      return toHeadIfNeeded(cached, isHead);
    }
  }

  const response = await compute();
  if (cache && response.headers.get("Cache-Control")?.startsWith("public")) {
    const putPromise = cache.put(cacheKey, response.clone());
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(putPromise);
    } else {
      await putPromise;
    }
  }
  return toHeadIfNeeded(response, isHead);
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const isHead = request.method === "HEAD";
    if (request.method !== "GET" && !isHead) {
      return jsonResponse(
        { error: "Method not allowed. Use GET." },
        405,
        { "Cache-Control": "no-store" }
      );
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (path === "/" || path === "/health") {
      return jsonResponse(
        { status: "ok", service: "cartridges-igdb-proxy" },
        200,
        { "Cache-Control": "no-store" },
        isHead
      );
    }

    // Endpoint 1: GET /home (Trending, Coming Soon, Most Anticipated, Recent, Top Rated)
    if (path === "/home" || path === "/discover") {
      const limit = Math.min(
        25,
        Math.max(5, Number.parseInt(url.searchParams.get("limit") || "15", 10) || 15)
      );
      const canonicalUrl = `${url.origin}/home?limit=${limit}`;

      return withEdgeCache(request, env, ctx, canonicalUrl, async () => {
        const nowSec = Math.floor(Date.now() / 1000);
        const recentWindowSec = nowSec - 90 * 86400;
        const comingSoonHorizonSec = nowSec + 120 * 86400;
        const anticipatedHorizonSec = nowSec + 730 * 86400;

        try {
          const multiBody = [
            `query popularity_primitives "popular_ids" {`,
            `  fields game_id, value;`,
            `  where popularity_type = 1;`,
            `  sort value desc;`,
            `  limit ${limit * 2};`,
            `};`,
            `query games "coming_soon" {`,
            `  fields ${HOME_CARD_FIELDS};`,
            `  where cover != null & first_release_date > ${nowSec} & first_release_date <= ${comingSoonHorizonSec} & hypes >= 1;`,
            `  sort first_release_date asc;`,
            `  limit ${limit};`,
            `};`,
            `query games "most_anticipated" {`,
            `  fields ${HOME_CARD_FIELDS};`,
            `  where cover != null & first_release_date > ${nowSec} & first_release_date <= ${anticipatedHorizonSec} & hypes != null;`,
            `  sort hypes desc;`,
            `  limit ${limit};`,
            `};`,
            `query games "recent" {`,
            `  fields ${HOME_CARD_FIELDS};`,
            `  where cover != null & first_release_date >= ${recentWindowSec} & first_release_date <= ${nowSec} & total_rating_count >= 5;`,
            `  sort first_release_date desc;`,
            `  limit ${limit};`,
            `};`,
            `query games "top_rated" {`,
            `  fields ${HOME_CARD_FIELDS};`,
            `  where cover != null & total_rating != null & total_rating_count >= 100;`,
            `  sort total_rating desc;`,
            `  limit ${limit};`,
            `};`,
          ].join("\n");

          const multiResp = await queryIgdb(env, "multiquery", multiBody);
          if (multiResp.status === 429) {
            return jsonResponse(
              { error: "Upstream IGDB rate limit exceeded" },
              429,
              { "Retry-After": "2", "Cache-Control": "no-store" }
            );
          }
          if (!multiResp.ok) {
            const text = await multiResp.text();
            console.error(`IGDB /home multiquery failed (${multiResp.status}): ${text.slice(0, 300)}`);
            return jsonResponse(
              { error: "IGDB upstream error", status: multiResp.status },
              502,
              { "Cache-Control": "no-store" }
            );
          }

          const blocks = await multiResp.json();
          const byName = Object.create(null);
          if (Array.isArray(blocks)) {
            for (const block of blocks) {
              if (block && typeof block.name === "string" && Array.isArray(block.result)) {
                byName[block.name] = block.result;
              }
            }
          }

          const popularIds = (byName.popular_ids || [])
            .map((item) => Number(item.game_id))
            .filter((id) => Number.isInteger(id) && id > 0);

          let trending = [];
          if (popularIds.length > 0) {
            const idList = Array.from(new Set(popularIds)).slice(0, limit * 2);
            const trendingResp = await queryIgdb(
              env,
              "games",
              `fields ${HOME_CARD_FIELDS}; where id = (${idList.join(",")}) & cover != null; limit ${idList.length};`
            );
            if (trendingResp.ok) {
              const rawTrending = await trendingResp.json();
              const mapById = new Map(
                (Array.isArray(rawTrending) ? rawTrending : []).map((g) => [g.id, g])
              );
              trending = idList
                .map((id) => mapById.get(id))
                .filter(Boolean)
                .slice(0, limit);
            }
          }

          if (trending.length === 0) {
            trending = (byName.recent || []).slice(0, limit);
          }

          return jsonResponse(
            {
              trending,
              coming_soon: byName.coming_soon || [],
              most_anticipated: byName.most_anticipated || [],
              recent: byName.recent || [],
              top_rated: byName.top_rated || [],
              generated_at: nowSec,
            },
            200,
            {
              "Cache-Control": `public, max-age=${HOME_CACHE_TTL_SEC}, stale-while-revalidate=${HOME_SWR_SEC}`,
            }
          );
        } catch (err) {
          console.error("Proxy /home internal error:", err);
          return jsonResponse(
            { error: "Proxy internal error" },
            500,
            { "Cache-Control": "no-store" }
          );
        }
      });
    }

    // Endpoint 2: GET /search?q=<query>&limit=<1..50>&offset=<0+>&sort=<relevant|popular|newest>
    if (path === "/search") {
      const rawQuery = (url.searchParams.get("q") || "").trim();
      if (rawQuery.length < 2 || rawQuery.length > 120) {
        return jsonResponse(
          { error: "Query parameter 'q' must be between 2 and 120 characters." },
          400,
          { "Cache-Control": "no-store" },
          isHead
        );
      }

      const limit = Math.min(
        50,
        Math.max(1, Number.parseInt(url.searchParams.get("limit") || "20", 10) || 20)
      );
      const offset = Math.max(
        0,
        Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0
      );
      const rawSort = (url.searchParams.get("sort") || "relevant").trim().toLowerCase();
      const sortMode = ["relevant", "popular", "newest"].includes(rawSort) ? rawSort : "relevant";

      const canonicalParams = new URLSearchParams({
        q: rawQuery.toLowerCase(),
        limit: String(limit),
        offset: String(offset),
        sort: sortMode,
      });
      const canonicalUrl = `${url.origin}/search?${canonicalParams.toString()}`;

      return withEdgeCache(request, env, ctx, canonicalUrl, async () => {
        const escaped = escapeApicalypseString(rawQuery);
        const queryBody = [
          `search "${escaped}";`,
          `fields ${SEARCH_FIELDS};`,
          `where game_type = ${SEARCH_ALLOWED_GAME_TYPES} & version_parent = null;`,
          `limit ${SEARCH_POOL_LIMIT};`,
        ].join(" ");

        try {
          const igdbResp = await queryIgdb(env, "games", queryBody);
          if (igdbResp.status === 429) {
            return jsonResponse(
              { error: "Upstream IGDB rate limit exceeded" },
              429,
              { "Retry-After": "2", "Cache-Control": "no-store" }
            );
          }
          if (!igdbResp.ok) {
            const text = await igdbResp.text();
            console.error(`IGDB /search failed (${igdbResp.status}): ${text.slice(0, 300)}`);
            return jsonResponse(
              { error: "IGDB upstream error", status: igdbResp.status },
              502,
              { "Cache-Control": "no-store" }
            );
          }

          const games = await igdbResp.json();
          const normalized = Array.isArray(games) ? games.map(normalizeGameSummary) : [];
          const ranked = rankSearchResults(normalized, rawQuery, sortMode);
          const results = ranked.slice(offset, offset + limit);

          return jsonResponse(
            {
              results,
              count: results.length,
              total: ranked.length,
              has_more: offset + results.length < ranked.length,
              offset,
              limit,
              sort: sortMode,
            },
            200,
            {
              "Cache-Control": `public, max-age=${SEARCH_CACHE_TTL_SEC}, stale-while-revalidate=${SEARCH_SWR_SEC}`,
            }
          );
        } catch (err) {
          console.error("Proxy /search internal error:", err);
          return jsonResponse(
            { error: "Proxy internal error" },
            500,
            { "Cache-Control": "no-store" }
          );
        }
      });
    }

    // Endpoint 3: GET /game/:id (detail + steam_app_id + time_to_beat + related_games + similar_games)
    const gameMatch = path.match(/^\/game\/(\d+)$/);
    if (gameMatch) {
      const gameId = Number(gameMatch[1]);
      if (!Number.isSafeInteger(gameId) || gameId <= 0) {
        return jsonResponse(
          { error: "Invalid game id" },
          400,
          { "Cache-Control": "no-store" },
          isHead
        );
      }
      const canonicalUrl = `${url.origin}/game/${gameId}`;

      return withEdgeCache(request, env, ctx, canonicalUrl, async () => {
        const multiBody = [
          `query games "game" {`,
          `  fields ${DETAIL_FIELDS};`,
          `  where id = ${gameId};`,
          `  limit 1;`,
          `};`,
          `query game_time_to_beats "ttb" {`,
          `  fields game_id, hastily, normally, completely, count;`,
          `  where game_id = ${gameId};`,
          `  limit 1;`,
          `};`,
          `query game_versions "versions" {`,
          `  fields games.id, games.name, games.cover.image_id, games.first_release_date;`,
          `  where game = ${gameId};`,
          `  limit 10;`,
          `};`,
        ].join("\n");

        try {
          const igdbResp = await queryIgdb(env, "multiquery", multiBody);
          if (igdbResp.status === 429) {
            return jsonResponse(
              { error: "Upstream IGDB rate limit exceeded" },
              429,
              { "Retry-After": "2", "Cache-Control": "no-store" }
            );
          }
          if (!igdbResp.ok) {
            const text = await igdbResp.text();
            console.error(`IGDB /game/${gameId} failed (${igdbResp.status}): ${text.slice(0, 300)}`);
            return jsonResponse(
              { error: "IGDB upstream error", status: igdbResp.status },
              502,
              { "Cache-Control": "no-store" }
            );
          }

          const blocks = await igdbResp.json();
          let game = null;
          let ttb = null;
          let versions = [];
          if (Array.isArray(blocks)) {
            for (const block of blocks) {
              if (block?.name === "game" && Array.isArray(block.result) && block.result.length > 0) {
                game = block.result[0];
              }
              if (block?.name === "ttb" && Array.isArray(block.result) && block.result.length > 0) {
                ttb = normalizeTimeToBeat(block.result[0]);
              }
              if (block?.name === "versions" && Array.isArray(block.result)) {
                versions = block.result;
              }
            }
          }

          if (!game) {
            return jsonResponse({ error: "Game not found" }, 404, {
              "Cache-Control": "public, max-age=300",
            });
          }

          const relatedGames = extractRelatedGames(game, versions);
          const similarGames = extractSimilarGames(game);
          const steamAppId = extractSteamAppId(game);

          const {
            parent_game,
            version_parent,
            dlcs,
            expansions,
            standalone_expansions,
            remakes,
            remasters,
            collections,
            similar_games,
            ...cleanGame
          } = game;

          return jsonResponse(
            {
              ...cleanGame,
              steam_app_id: steamAppId,
              time_to_beat: ttb,
              related_games: relatedGames,
              similar_games: similarGames,
            },
            200,
            {
              "Cache-Control": `public, max-age=${GAME_DETAIL_CACHE_TTL_SEC}, stale-while-revalidate=${GAME_DETAIL_SWR_SEC}`,
            }
          );
        } catch (err) {
          console.error(`Proxy /game/${gameId} internal error:`, err);
          return jsonResponse(
            { error: "Proxy internal error" },
            500,
            { "Cache-Control": "no-store" }
          );
        }
      });
    }

    return jsonResponse(
      { error: "Not found. Routes: GET /health, GET /home, GET /search?q=..., GET /game/:id" },
      404,
      { "Cache-Control": "no-store" },
      isHead
    );
  },
};

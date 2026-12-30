// SPDX-License-Identifier: GPL-3.0-or-later

const KV_TOKEN_KEY = "twitch_oauth_token";
const IGDB_API_BASE = "https://api.igdb.com/v4";
const TWITCH_TOKEN_URL = "https://id.twitch.tv/oauth2/token";

const SEARCH_CACHE_TTL_SEC = 3600;       // 1 hour
const SEARCH_SWR_SEC = 600;              // 10 min stale-while-revalidate
const HOME_CACHE_TTL_SEC = 3600;         // 1 hour
const HOME_SWR_SEC = 600;                // 10 min stale-while-revalidate
const HOME_DEGRADED_TTL_SEC = 60;        // 1 min when trending lookup degrades
const GAME_DETAIL_CACHE_TTL_SEC = 86400; // 24 hours
const GAME_DETAIL_SWR_SEC = 3600;        // 1 hour stale-while-revalidate

const SEARCH_POOL_LIMIT = 100;
const MAX_SEARCH_OFFSET = SEARCH_POOL_LIMIT;
const CACHE_ORIGIN = "https://cache.cartridges.internal";
const CACHE_SCHEMA_VERSION = 9;
const TWITCH_TIMEOUT_MS = 8000;
const IGDB_TIMEOUT_MS = 10000;

// IGDB official "Erotic" theme ID used to filter NSFW content by default.
const EROTIC_THEME_ID = 42;
const NSFW_APICALYPSE_CLAUSE = `(themes = null | themes != (${EROTIC_THEME_ID}))`;

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

function corsHeaders(env) {
  const origin = env && typeof env.ALLOWED_ORIGIN === "string" ? env.ALLOWED_ORIGIN.trim() : "";
  if (!origin) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    Vary: "Origin",
  };
}

// IGDB game_type IDs:
// 0=Main Game, 1=DLC, 2=Expansion, 3=Bundle, 4=Standalone Expansion,
// 5=Mod, 6=Episode, 7=Season, 8=Remake, 9=Remaster, 10=Expanded Game,
// 11=Port, 12=Fork, 13=Pack, 14=Update
const SEARCH_ALLOWED_GAME_TYPES = "(0,8,9,10)";
const MAIN_GAME_TYPE_SET = new Set([0, 8, 9, 10]);
const MAIN_GAME_WHERE = `game_type = ${SEARCH_ALLOWED_GAME_TYPES} & version_parent = null`;

export function isMainGame(game) {
  if (!game) return false;
  if (game.version_parent != null) return false;
  if (game.game_type != null && !MAIN_GAME_TYPE_SET.has(Number(game.game_type))) {
    return false;
  }
  return true;
}

// IGDB mobile-only platform IDs & names:
// 34=Android, 39=iOS, 55=Legacy Mobile Device, 73=BlackBerry OS,
// 74=Windows Phone, 405=Windows Mobile, 415=WatchOS, 417=Palm OS
const MOBILE_PLATFORM_IDS = new Set([34, 39, 55, 73, 74, 405, 415, 417]);
const MOBILE_PLATFORM_NAMES = new Set([
  "android",
  "ios",
  "legacy mobile device",
  "mobile",
  "windows phone",
  "windows mobile",
  "blackberry os",
  "palm os",
  "watchos",
  "symbian",
  "j2me",
]);

export function isMobilePlatform(platform) {
  if (typeof platform === "number") return MOBILE_PLATFORM_IDS.has(platform);
  if (typeof platform === "string") return MOBILE_PLATFORM_NAMES.has(platform.trim().toLowerCase());
  if (platform && typeof platform === "object") {
    if (Number.isInteger(platform.id) && MOBILE_PLATFORM_IDS.has(platform.id)) return true;
    const name = typeof platform.name === "string" ? platform.name.trim().toLowerCase() : "";
    if (name && MOBILE_PLATFORM_NAMES.has(name)) return true;
  }
  return false;
}

export function isMobileOnlyGame(game) {
  if (!game || !Array.isArray(game.platforms) || game.platforms.length === 0) {
    return false;
  }
  return game.platforms.every(isMobilePlatform);
}

export function isNsfwTheme(theme) {
  if (typeof theme === "number") return theme === EROTIC_THEME_ID;
  if (typeof theme === "string") return theme.trim().toLowerCase() === "erotic";
  if (theme && typeof theme === "object") {
    if (Number(theme.id) === EROTIC_THEME_ID) return true;
    if (typeof theme.name === "string" && theme.name.trim().toLowerCase() === "erotic") {
      return true;
    }
  }
  return false;
}

const NSFW_TITLE_SUBSTRING_REGEX = /(?:hentai|futanari|ahegao|nukige|eroge)/i;
const NSFW_TITLE_WORD_REGEX =
  /(?:^|[^a-z0-9])(?:porn(?:o|ography)?|oppai|yiff|milf|bdsm|nsfw|xxx|lewd|ecchi|18\+|adults?\s+only|strip\s+(?:poker|blackjack|mahjong|puzzle)|sex\s+(?:with|simulator|game|chess|puzzle|clicker|fantasy|hotel|shop|club|party|beach|island|stories?|dungeon|academy|school|world|life|room|doll|toys?))(?=$|[^a-z0-9])/i;

export function isNsfwTitle(name) {
  if (typeof name !== "string" || !name.trim()) return false;
  return NSFW_TITLE_SUBSTRING_REGEX.test(name) || NSFW_TITLE_WORD_REGEX.test(name);
}

export function isNsfwGame(game) {
  if (!game) return false;
  if (Array.isArray(game.themes) && game.themes.some(isNsfwTheme)) {
    return true;
  }
  return isNsfwTitle(game.name);
}

function parseIncludeNsfw(searchParams) {
  const raw = (searchParams.get("nsfw") || "").trim().toLowerCase();
  return raw === "1" || raw === "true";
}

function parsePositiveIdList(raw, maxCount = 15) {
  if (typeof raw !== "string" || !raw.trim()) return [];
  const ids = new Set();
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (!/^\d+$/.test(trimmed)) continue;
    const id = Number(trimmed);
    if (Number.isInteger(id) && id >= 1 && id <= 999999) {
      ids.add(id);
    }
  }
  return Array.from(ids)
    .sort((a, b) => a - b)
    .slice(0, maxCount);
}

function parseYear(raw) {
  const trimmed = String(raw || "").trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const year = Number(trimmed);
  if (!Number.isInteger(year) || year < 1970 || year > 2100) return null;
  return year;
}

function parseMinRating(raw) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return null;
  const rating = Number(trimmed);
  if (!Number.isFinite(rating) || rating < 1 || rating > 100) return null;
  return rating;
}

function parseFilters(searchParams) {
  const platformIds = parsePositiveIdList(searchParams.get("platforms"));
  const genreIds = parsePositiveIdList(searchParams.get("genres"));
  const platformName = escapeApicalypseString(searchParams.get("platform") || "").slice(0, 80);
  const genreName = escapeApicalypseString(searchParams.get("genre") || "").slice(0, 80);
  const company = escapeApicalypseString(searchParams.get("company") || "").slice(0, 100);
  let yearFrom = parseYear(searchParams.get("year_from"));
  let yearTo = parseYear(searchParams.get("year_to"));
  if (yearFrom != null && yearTo != null && yearTo < yearFrom) {
    const originalFrom = yearFrom;
    yearFrom = yearTo;
    yearTo = originalFrom;
  }
  const minRating = parseMinRating(searchParams.get("min_rating"));
  const hasAny = Boolean(
    platformIds.length > 0 ||
      genreIds.length > 0 ||
      platformName ||
      genreName ||
      company ||
      yearFrom != null ||
      yearTo != null ||
      minRating != null
  );
  return {
    platformIds,
    genreIds,
    platformName,
    genreName,
    company,
    yearFrom,
    yearTo,
    minRating,
    hasAny,
  };
}

function buildFilterWhereClauses(filters) {
  const clauses = [];
  if (filters.platformIds.length > 0) {
    clauses.push(`platforms = (${filters.platformIds.join(",")})`);
  }
  if (filters.genreIds.length > 0) {
    clauses.push(`genres = (${filters.genreIds.join(",")})`);
  }
  if (filters.platformName) {
    clauses.push(`platforms.name ~ "${filters.platformName}"`);
  }
  if (filters.genreName) {
    clauses.push(`genres.name ~ "${filters.genreName}"`);
  }
  if (filters.company) {
    clauses.push(`involved_companies.company.name ~ "${filters.company}"`);
  }
  if (filters.yearFrom != null) {
    clauses.push(`first_release_date >= ${Math.floor(Date.UTC(filters.yearFrom, 0, 1) / 1000)}`);
  }
  if (filters.yearTo != null) {
    clauses.push(
      `first_release_date <= ${Math.floor(Date.UTC(filters.yearTo, 11, 31, 23, 59, 59) / 1000)}`
    );
  }
  if (filters.minRating != null) {
    clauses.push(`total_rating >= ${filters.minRating}`);
  }
  return clauses;
}

function serializeFilterKey(filters) {
  const parts = [];
  if (filters.platformIds.length > 0) {
    parts.push(`platforms=${filters.platformIds.join(",")}`);
  }
  if (filters.genreIds.length > 0) {
    parts.push(`genres=${filters.genreIds.join(",")}`);
  }
  if (filters.platformName) {
    parts.push(`platform=${encodeURIComponent(filters.platformName)}`);
  }
  if (filters.genreName) {
    parts.push(`genre=${encodeURIComponent(filters.genreName)}`);
  }
  if (filters.company) {
    parts.push(`company=${encodeURIComponent(filters.company)}`);
  }
  if (filters.yearFrom != null) {
    parts.push(`year_from=${filters.yearFrom}`);
  }
  if (filters.yearTo != null) {
    parts.push(`year_to=${filters.yearTo}`);
  }
  if (filters.minRating != null) {
    parts.push(`min_rating=${filters.minRating}`);
  }
  return parts.join("&");
}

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
  "themes",
  "platforms.name",
  "platforms.abbreviation",
  "involved_companies.company.name",
  "involved_companies.developer",
  "involved_companies.publisher",
  "external_games.external_game_source",
  "external_games.category",
  "external_games.uid",
  "external_games.url",
].join(",");

const HOME_CARD_FIELDS = [
  "id",
  "name",
  "game_type",
  "first_release_date",
  "cover.image_id",
  "platforms.name",
  "themes",
].join(",");

const DETAIL_FIELDS = [
  "id",
  "name",
  "slug",
  "url",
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
  "videos.name",
  "videos.video_id",
  "genres.name",
  "themes.id",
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
  "parent_game.themes",
  "version_parent.id",
  "version_parent.name",
  "version_parent.cover.image_id",
  "version_parent.first_release_date",
  "version_parent.themes",
  "dlcs.id",
  "dlcs.name",
  "dlcs.cover.image_id",
  "dlcs.first_release_date",
  "dlcs.themes",
  "expansions.id",
  "expansions.name",
  "expansions.cover.image_id",
  "expansions.first_release_date",
  "expansions.themes",
  "standalone_expansions.id",
  "standalone_expansions.name",
  "standalone_expansions.cover.image_id",
  "standalone_expansions.first_release_date",
  "standalone_expansions.themes",
  "remakes.id",
  "remakes.name",
  "remakes.cover.image_id",
  "remakes.first_release_date",
  "remakes.themes",
  "remasters.id",
  "remasters.name",
  "remasters.cover.image_id",
  "remasters.first_release_date",
  "remasters.themes",
  "collections.name",
  "collections.games.id",
  "collections.games.name",
  "collections.games.game_type",
  "collections.games.cover.image_id",
  "collections.games.first_release_date",
  "collections.games.platforms.name",
  "collections.games.themes",
  "collections.games.version_parent",
  "similar_games.id",
  "similar_games.name",
  "similar_games.cover.image_id",
  "similar_games.first_release_date",
  "similar_games.platforms.name",
  "similar_games.themes",
  "similar_games.game_type",
  "similar_games.version_parent",
].join(",");

let memoryToken = null;
let inFlightTokenPromise = null;
let inFlightForceRefreshPromise = null;

export function resetMemoryTokenForTests() {
  memoryToken = null;
  inFlightTokenPromise = null;
  inFlightForceRefreshPromise = null;
}

function isTimeoutError(err) {
  return Boolean(err && (err.name === "TimeoutError" || err.name === "AbortError"));
}

function errorResponse(err, context, env) {
  console.error(`${context}:`, err);
  if (isTimeoutError(err)) {
    return jsonResponse(
      { error: "Upstream IGDB request timed out" },
      504,
      { "Cache-Control": "no-store" },
      false,
      env
    );
  }
  return jsonResponse(
    { error: "Proxy internal error" },
    500,
    { "Cache-Control": "no-store" },
    false,
    env
  );
}

function jsonResponse(payload, status = 200, extraHeaders = {}, isHead = false, env = null) {
  return new Response(isHead ? null : JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...SECURITY_HEADERS,
      ...corsHeaders(env),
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
    .replace(/[\x00-\x1f\x7f]/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/[;\r\n]/g, " ")
    .replace(/\s+/g, " ")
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

function titleMatchScoreNormalized(gameName, normalizedQuery, queryTokens) {
  const name = normalizeTitle(gameName);
  if (!name || !normalizedQuery) return 0;
  if (name === normalizedQuery) return 100;
  if (name.startsWith(normalizedQuery + " ")) return 80;
  if (name.startsWith(normalizedQuery)) return 70;
  if ((" " + name + " ").includes(" " + normalizedQuery + " ")) return 55;
  if (name.includes(normalizedQuery)) return 35;
  const matched = queryTokens.filter((t) => name.includes(t)).length;
  return queryTokens.length > 0 ? Math.round((matched / queryTokens.length) * 25) : 0;
}

export function titleMatchScore(gameName, rawQuery) {
  const q = normalizeTitle(rawQuery);
  const qTokens = q ? q.split(" ").filter(Boolean) : [];
  return titleMatchScoreNormalized(gameName, q, qTokens);
}

export function rankSearchResults(games, rawQuery, sortMode) {
  if (games.length <= 1) return [...games];
  const normalizedQuery = normalizeTitle(rawQuery);
  const queryTokens = normalizedQuery ? normalizedQuery.split(" ").filter(Boolean) : [];

  const scored = games.map((game) => {
    const pop = popularityScore(game);
    const match = sortMode === "newest" ? 0 : titleMatchScoreNormalized(game.name, normalizedQuery, queryTokens);
    const relevance =
      sortMode === "relevant" || (sortMode !== "popular" && sortMode !== "newest")
        ? match + Math.log10(1 + pop) * 18 + (game.cover && game.cover.image_id ? 3 : 0)
        : 0;
    return { game, pop, match, relevance };
  });

  if (sortMode === "popular") {
    scored.sort((a, b) => {
      const popDiff = b.pop - a.pop;
      if (Math.abs(popDiff) > 0.01) return popDiff;
      return b.match - a.match;
    });
    return scored.map((entry) => entry.game);
  }

  if (sortMode === "newest") {
    scored.sort((a, b) => {
      const dateA = Number.isFinite(a.game.first_release_date) ? a.game.first_release_date : -Infinity;
      const dateB = Number.isFinite(b.game.first_release_date) ? b.game.first_release_date : -Infinity;
      if (dateB !== dateA) return dateB - dateA;
      return b.pop - a.pop;
    });
    return scored.map((entry) => entry.game);
  }

  // Default: "relevant" — combines title match quality with log-scaled popularity
  scored.sort((a, b) => b.relevance - a.relevance);
  return scored.map((entry) => entry.game);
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
  const { themes, external_games, websites, ...rest } = game;
  return {
    ...rest,
    steam_app_id: extractSteamAppId(game),
  };
}

function stripHomeCard(game) {
  const { themes, game_type, ...rest } = game;
  return rest;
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
    case 0:  // Main Game
    case 10: // Expanded Game
    case null:
    case undefined:
      return "series";
    case 8:
      return "remake";
    case 9:
      return "remaster";
    default:
      // Exclude DLCs, expansions, bundles, episodes, seasons, mods, ports, forks, packs, updates
      return null;
  }
}

export function extractRelatedGames(game, versionBlocks = [], includeNsfw = false, childDlcs = []) {
  const seen = new Set([game.id]);
  const out = [];

  const pushRef = (item, relation) => {
    if (!relation) return;
    if (!includeNsfw && isNsfwGame(item)) return;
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
  for (const item of childDlcs || []) {
    const relation = item?.game_type === 2 || item?.game_type === 4 ? "expansion" : "dlc";
    pushRef(item, relation);
  }
  for (const item of game.remakes || []) pushRef(item, "remake");
  for (const item of game.remasters || []) pushRef(item, "remaster");

  // Intentionally ignore versionBlocks so alternative editions do not clutter related_games.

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
      if (!isMainGame(item) || isMobileOnlyGame(item)) continue;
      const relation = relationFromCollectionGameType(item?.game_type);
      if (!relation) continue;
      pushRef(item, relation);
    }
  }

  return out.slice(0, 24);
}

export function extractSimilarGames(game, includeNsfw = false) {
  const seen = new Set([game.id]);
  const out = [];
  for (const item of game.similar_games || []) {
    if (!isMainGame(item)) continue;
    if (isMobileOnlyGame(item)) continue;
    if (!includeNsfw && isNsfwGame(item)) continue;
    const ref = toRelatedRef(item, "similar");
    if (!ref || seen.has(ref.id)) continue;
    seen.add(ref.id);
    out.push(ref);
  }
  return out.slice(0, 16);
}

const YOUTUBE_ID_REGEX = /^[A-Za-z0-9_-]{11}$/;

function videoPriority(name) {
  const lower = String(name || "").toLowerCase();
  if (lower.includes("launch trailer")) return 0;
  if (lower.includes("official trailer")) return 1;
  if (lower.includes("gameplay trailer")) return 2;
  if (lower.includes("trailer")) return 3;
  if (lower.includes("teaser")) return 4;
  return 5;
}

export function extractVideos(game) {
  if (!game || !Array.isArray(game.videos)) return [];
  const seen = new Set();
  const list = [];
  for (const item of game.videos) {
    if (!item || typeof item !== "object") continue;
    const videoId = typeof item.video_id === "string" ? item.video_id.trim() : "";
    if (!YOUTUBE_ID_REGEX.test(videoId) || seen.has(videoId)) continue;
    seen.add(videoId);
    const name = typeof item.name === "string" && item.name.trim() ? item.name.trim() : "Trailer";
    list.push({ name, video_id: videoId });
  }
  list.sort((a, b) => videoPriority(a.name) - videoPriority(b.name));
  return list.slice(0, 8);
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

  if (forceRefresh && inFlightForceRefreshPromise) {
    return inFlightForceRefreshPromise;
  }
  if (!forceRefresh && inFlightTokenPromise) {
    return inFlightTokenPromise;
  }

  const fetchToken = async () => {
    if (!forceRefresh && env.IGDB_KV) {
      try {
        const cached = await env.IGDB_KV.get(KV_TOKEN_KEY, { type: "json" });
        if (cached && cached.access_token && cached.expires_at > nowSec + 3600) {
          memoryToken = cached;
          return cached.access_token;
        }
      } catch (kvErr) {
        console.error("IGDB_KV get failed, continuing with OAuth:", kvErr);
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
      signal: AbortSignal.timeout(TWITCH_TIMEOUT_MS),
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
      try {
        await env.IGDB_KV.put(KV_TOKEN_KEY, JSON.stringify(record), { expirationTtl: kvTtl });
      } catch (kvErr) {
        console.error("IGDB_KV put failed, keeping in-memory token:", kvErr);
      }
    }

    return record.access_token;
  };

  if (forceRefresh) {
    const promise = fetchToken().finally(() => {
      if (inFlightForceRefreshPromise === promise) {
        inFlightForceRefreshPromise = null;
      }
    });
    inFlightForceRefreshPromise = promise;
    return promise;
  }

  const promise = fetchToken().finally(() => {
    if (inFlightTokenPromise === promise) {
      inFlightTokenPromise = null;
    }
  });
  inFlightTokenPromise = promise;
  return promise;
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
      signal: AbortSignal.timeout(IGDB_TIMEOUT_MS),
    });

  let resp = await send(token);
  if (resp.status === 401) {
    await resp.body?.cancel();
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

async function fetchIgdbJson(env, endpoint, apicalypseBody, context) {
  const resp = await queryIgdb(env, endpoint, apicalypseBody);
  if (resp.status === 429) {
    await resp.body?.cancel();
    return {
      response: jsonResponse(
        { error: "Upstream IGDB rate limit exceeded" },
        429,
        { "Retry-After": "2", "Cache-Control": "no-store" },
        false,
        env
      ),
    };
  }
  if (!resp.ok) {
    await resp.body?.cancel();
    console.error(`IGDB ${context} failed (${resp.status})`);
    return {
      response: jsonResponse(
        { error: "IGDB upstream error", status: resp.status },
        502,
        { "Cache-Control": "no-store" },
        false,
        env
      ),
    };
  }
  return { data: await resp.json() };
}

export default {
  async fetch(request, env, ctx) {
    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: { ...SECURITY_HEADERS, ...corsHeaders(env) },
      });
    }

    const isHead = request.method === "HEAD";
    if (request.method !== "GET" && !isHead) {
      return jsonResponse(
        { error: "Method not allowed. Use GET." },
        405,
        { "Cache-Control": "no-store" },
        false,
        env
      );
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (path === "/" || path === "/health") {
      return jsonResponse(
        { status: "ok", service: "cartridges-igdb-proxy" },
        200,
        { "Cache-Control": "no-store" },
        isHead,
        env
      );
    }

    // Endpoint 1: GET /home (Trending, Top Rated, Most Anticipated)
    if (path === "/home" || path === "/discover") {
      const limit = Math.min(
        25,
        Math.max(5, Number.parseInt(url.searchParams.get("limit") || "15", 10) || 15)
      );
      const includeNsfw = parseIncludeNsfw(url.searchParams);
      const nsfwClause = includeNsfw ? "" : ` & ${NSFW_APICALYPSE_CLAUSE}`;
      const canonicalUrl = `${CACHE_ORIGIN}/home?limit=${limit}&nsfw=${includeNsfw ? "1" : "0"}&v=${CACHE_SCHEMA_VERSION}`;
      const fetchLimit = Math.min(60, limit * 3);
      const popularFetchLimit = Math.min(100, limit * 4);

      return withEdgeCache(request, env, ctx, canonicalUrl, async () => {
        const nowSec = Math.floor(Date.now() / 1000);
        const anticipatedHorizonSec = nowSec + 730 * 86400;

        try {
          const multiBody = [
            `query popularity_primitives "popular_ids" {`,
            `  fields game_id, value;`,
            `  where popularity_type = 1;`,
            `  sort value desc;`,
            `  limit ${popularFetchLimit};`,
            `};`,
            `query games "top_rated" {`,
            `  fields ${HOME_CARD_FIELDS};`,
            `  where cover != null & total_rating != null & total_rating_count >= 100 & ${MAIN_GAME_WHERE}${nsfwClause};`,
            `  sort total_rating desc;`,
            `  limit ${fetchLimit};`,
            `};`,
            `query games "most_anticipated" {`,
            `  fields ${HOME_CARD_FIELDS};`,
            `  where cover != null & first_release_date > ${nowSec} & first_release_date <= ${anticipatedHorizonSec} & hypes != null & ${MAIN_GAME_WHERE}${nsfwClause};`,
            `  sort hypes desc;`,
            `  limit ${fetchLimit};`,
            `};`,
          ].join("\n");

          const multiResp = await queryIgdb(env, "multiquery", multiBody);
          if (multiResp.status === 429) {
            await multiResp.body?.cancel();
            return jsonResponse(
              { error: "Upstream IGDB rate limit exceeded" },
              429,
              { "Retry-After": "2", "Cache-Control": "no-store" },
              false,
              env
            );
          }
          if (!multiResp.ok) {
            const text = await multiResp.text();
            console.error(`IGDB /home multiquery failed (${multiResp.status}): ${text.slice(0, 300)}`);
            return jsonResponse(
              { error: "IGDB upstream error", status: multiResp.status },
              502,
              { "Cache-Control": "no-store" },
              false,
              env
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

          const allowGame = (g) =>
            g && isMainGame(g) && !isMobileOnlyGame(g) && (includeNsfw || !isNsfwGame(g));

          const popularIds = (byName.popular_ids || [])
            .map((item) => Number(item.game_id))
            .filter((id) => Number.isInteger(id) && id > 0);

          let trending = [];
          let trendingDegraded = false;
          if (popularIds.length > 0) {
            const idList = Array.from(new Set(popularIds)).slice(0, popularFetchLimit);
            const trendingResp = await queryIgdb(
              env,
              "games",
              `fields ${HOME_CARD_FIELDS}; where id = (${idList.join(",")}) & cover != null & ${MAIN_GAME_WHERE}${nsfwClause}; limit ${idList.length};`
            );
            if (trendingResp.ok) {
              const rawTrending = await trendingResp.json();
              const mapById = new Map(
                (Array.isArray(rawTrending) ? rawTrending : []).map((g) => [g.id, g])
              );
              trending = idList
                .map((id) => mapById.get(id))
                .filter(allowGame)
                .slice(0, limit)
                .map(stripHomeCard);
            } else {
              await trendingResp.body?.cancel();
              trendingDegraded = true;
            }
          }

          const filterSection = (items) =>
            (Array.isArray(items) ? items : [])
              .filter(allowGame)
              .slice(0, limit)
              .map(stripHomeCard);

          const topRated = filterSection(byName.top_rated);
          const mostAnticipated = filterSection(byName.most_anticipated);

          if (trending.length === 0) {
            trending = topRated.slice(0, limit);
          }

          return jsonResponse(
            {
              trending,
              top_rated: topRated,
              most_anticipated: mostAnticipated,
              generated_at: nowSec,
            },
            200,
            {
              "Cache-Control": trendingDegraded
                ? `public, max-age=${HOME_DEGRADED_TTL_SEC}`
                : `public, max-age=${HOME_CACHE_TTL_SEC}, stale-while-revalidate=${HOME_SWR_SEC}`,
            },
            false,
            env
          );
        } catch (err) {
          return errorResponse(err, "Proxy /home internal error", env);
        }
      });
    }

    // Endpoint 2: GET /search?q=<query>&filters&limit=<1..50>&offset=<0..500>&sort=<relevant|popular|newest>&nsfw=<0|1>
    if (path === "/search") {
      const rawQuery = (url.searchParams.get("q") || "").replace(/\s+/g, " ").trim();
      const escaped = escapeApicalypseString(rawQuery);
      const filters = parseFilters(url.searchParams);
      const invalidQuery =
        rawQuery.length < 2 || rawQuery.length > 120 || escaped.length < 2;

      if ((!filters.hasAny && invalidQuery) || (rawQuery.length > 0 && invalidQuery)) {
        return jsonResponse(
          { error: "Query parameter 'q' must be between 2 and 120 characters." },
          400,
          { "Cache-Control": "no-store" },
          isHead,
          env
        );
      }

      const limit = Math.min(
        50,
        Math.max(1, Number.parseInt(url.searchParams.get("limit") || "20", 10) || 20)
      );
      const offset = Math.min(
        500,
        Math.max(0, Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0)
      );
      const rawSort = (url.searchParams.get("sort") || "relevant").trim().toLowerCase();
      const sortMode = ["relevant", "popular", "newest"].includes(rawSort) ? rawSort : "relevant";
      const includeNsfw = parseIncludeNsfw(url.searchParams);

      if (escaped.length >= 2) {
        if (offset >= SEARCH_POOL_LIMIT) {
          return jsonResponse(
            {
              results: [],
              count: 0,
              total: 0,
              has_more: false,
              offset,
              limit,
              sort: sortMode,
              next_offset: offset,
            },
            200,
            { "Cache-Control": `public, max-age=${SEARCH_CACHE_TTL_SEC}` },
            isHead,
            env
          );
        }

        const filterKey = filters.hasAny ? `&${serializeFilterKey(filters)}` : "";
        const poolCacheUrl = `${CACHE_ORIGIN}/search-pool?q=${encodeURIComponent(escaped.toLowerCase())}&nsfw=${includeNsfw ? "1" : "0"}${filterKey}&v=${CACHE_SCHEMA_VERSION}`;
        const whereClauses = [MAIN_GAME_WHERE, ...buildFilterWhereClauses(filters)];
        if (!includeNsfw) whereClauses.push(NSFW_APICALYPSE_CLAUSE);
        const poolResp = await withEdgeCache(
          new Request(poolCacheUrl, { method: "GET" }),
          env,
          ctx,
          poolCacheUrl,
          async () => {
            const queryBody = [
              `search "${escaped}";`,
              `fields ${SEARCH_FIELDS};`,
              `where ${whereClauses.join(" & ")};`,
              `limit ${SEARCH_POOL_LIMIT};`,
            ].join(" ");

            try {
              const igdbResp = await queryIgdb(env, "games", queryBody);
              if (igdbResp.status === 429) {
                await igdbResp.body?.cancel();
                return jsonResponse(
                  { error: "Upstream IGDB rate limit exceeded" },
                  429,
                  { "Retry-After": "2", "Cache-Control": "no-store" },
                  false,
                  env
                );
              }
              if (!igdbResp.ok) {
                await igdbResp.body?.cancel();
                console.error(`IGDB /search failed (${igdbResp.status})`);
                return jsonResponse(
                  { error: "IGDB upstream error", status: igdbResp.status },
                  502,
                  { "Cache-Control": "no-store" },
                  false,
                  env
                );
              }

              const games = await igdbResp.json();
              const normalized = Array.isArray(games)
                ? games
                    .filter(
                      (g) =>
                        isMainGame(g) &&
                        !isMobileOnlyGame(g) &&
                        (includeNsfw || !isNsfwGame(g))
                    )
                    .map(normalizeGameSummary)
                : [];

              return jsonResponse(
                normalized,
                200,
                {
                  "Cache-Control": `public, max-age=${SEARCH_CACHE_TTL_SEC}, stale-while-revalidate=${SEARCH_SWR_SEC}`,
                },
                false,
                env
              );
            } catch (err) {
              return errorResponse(err, "Proxy /search internal error", env);
            }
          }
        );

        if (!poolResp.ok) {
          return toHeadIfNeeded(poolResp, isHead);
        }

        const normalized = await poolResp.json();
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
            next_offset: offset + results.length,
          },
          200,
          {
            "Cache-Control": `public, max-age=${SEARCH_CACHE_TTL_SEC}, stale-while-revalidate=${SEARCH_SWR_SEC}`,
          },
          isHead,
          env
        );
      }

      // Case B: filter-only browsing through /search with native pagination.
      const whereClauses = [MAIN_GAME_WHERE, "cover != null", ...buildFilterWhereClauses(filters)];
      let sortClause = "sort total_rating_count desc;";
      if (sortMode === "newest") {
        whereClauses.push("first_release_date != null");
        sortClause = "sort first_release_date desc;";
      } else if (sortMode === "popular" || sortMode === "relevant") {
        sortClause = "sort total_rating_count desc;";
      }
      if (!includeNsfw) whereClauses.push(NSFW_APICALYPSE_CLAUSE);

      const filterCacheUrl = `${CACHE_ORIGIN}/search-filter?${serializeFilterKey(filters)}&sort=${sortMode}&limit=${limit}&offset=${offset}&nsfw=${includeNsfw ? "1" : "0"}&v=${CACHE_SCHEMA_VERSION}`;
      const filterResp = await withEdgeCache(
        new Request(filterCacheUrl, { method: "GET" }),
        env,
        ctx,
        filterCacheUrl,
        async () => {
          const queryBody = `fields ${SEARCH_FIELDS}; where ${whereClauses.join(" & ")}; ${sortClause} limit ${limit + 1}; offset ${offset};`;
          try {
            const result = await fetchIgdbJson(env, "games", queryBody, "/search filter");
            if (result.response) return result.response;
            const raw = Array.isArray(result.data) ? result.data : [];
            const hasMore = raw.length > limit;
            const results = raw
              .slice(0, limit)
              .filter(
                (g) =>
                  isMainGame(g) &&
                  !isMobileOnlyGame(g) &&
                  (includeNsfw || !isNsfwGame(g))
              )
              .map(normalizeGameSummary);
            return jsonResponse(
              { results, has_more: hasMore },
              200,
              {
                "Cache-Control": `public, max-age=${SEARCH_CACHE_TTL_SEC}, stale-while-revalidate=${SEARCH_SWR_SEC}`,
              },
              false,
              env
            );
          } catch (err) {
            return errorResponse(err, "Proxy /search internal error", env);
          }
        }
      );

      if (!filterResp.ok) {
        return toHeadIfNeeded(filterResp, isHead);
      }

      const payload = await filterResp.json();
      const results = Array.isArray(payload.results) ? payload.results : [];
      return jsonResponse(
        {
          results,
          count: results.length,
          total: null,
          has_more: Boolean(payload.has_more),
          offset,
          next_offset: offset + limit,
          limit,
          sort: sortMode,
        },
        200,
        {
          "Cache-Control": `public, max-age=${SEARCH_CACHE_TTL_SEC}, stale-while-revalidate=${SEARCH_SWR_SEC}`,
        },
        isHead,
        env
      );
    }

    // Endpoint 3: GET /browse
    if (path === "/browse") {
      const section = (url.searchParams.get("section") || "").trim().toLowerCase();
      if (section && !["trending", "top_rated", "most_anticipated"].includes(section)) {
        return jsonResponse(
          { error: "Invalid section. Use trending, top_rated, or most_anticipated." },
          400,
          { "Cache-Control": "no-store" },
          isHead,
          env
        );
      }
      const filters = parseFilters(url.searchParams);
      if (!section && !filters.hasAny) {
        return jsonResponse(
          { error: "Provide a section or at least one filter." },
          400,
          { "Cache-Control": "no-store" },
          isHead,
          env
        );
      }

      const limit = Math.min(
        50,
        Math.max(1, Number.parseInt(url.searchParams.get("limit") || "20", 10) || 20)
      );
      const offset = Math.min(
        500,
        Math.max(0, Number.parseInt(url.searchParams.get("offset") || "0", 10) || 0)
      );
      const rawSort = (url.searchParams.get("sort") || "popular").trim().toLowerCase();
      const sortMode = ["popular", "rating", "newest"].includes(rawSort) ? rawSort : "popular";
      const includeNsfw = parseIncludeNsfw(url.searchParams);
      const nsfwClause = includeNsfw ? "" : ` & ${NSFW_APICALYPSE_CLAUSE}`;

      if (section === "trending") {
        const poolCacheUrl = `${CACHE_ORIGIN}/browse-trending-pool?nsfw=${includeNsfw ? "1" : "0"}&v=${CACHE_SCHEMA_VERSION}`;
        const poolResp = await withEdgeCache(
          new Request(poolCacheUrl, { method: "GET" }),
          env,
          ctx,
          poolCacheUrl,
          async () => {
            try {
              const popResult = await fetchIgdbJson(
                env,
                "popularity_primitives",
                `fields game_id, value; where popularity_type = 1; sort value desc; limit 200;`,
                "/browse trending popularity"
              );
              if (popResult.response) return popResult.response;
              const seen = new Set();
              const idList = [];
              for (const item of Array.isArray(popResult.data) ? popResult.data : []) {
                const id = Number(item && item.game_id);
                if (Number.isInteger(id) && id > 0 && !seen.has(id)) {
                  seen.add(id);
                  idList.push(id);
                }
              }
              let pool = [];
              if (idList.length > 0) {
                const gamesBody = `fields ${SEARCH_FIELDS}; where id = (${idList.join(",")}) & cover != null & ${MAIN_GAME_WHERE}${nsfwClause}; limit ${idList.length};`;
                const gamesResult = await fetchIgdbJson(
                  env,
                  "games",
                  gamesBody,
                  "/browse trending games"
                );
                if (gamesResult.response) return gamesResult.response;
                const rows = Array.isArray(gamesResult.data) ? gamesResult.data : [];
                const mapById = new Map(rows.map((g) => [g.id, g]));
                pool = idList
                  .map((id) => mapById.get(id))
                  .filter(
                    (g) =>
                      g &&
                      isMainGame(g) &&
                      !isMobileOnlyGame(g) &&
                      (includeNsfw || !isNsfwGame(g))
                  )
                  .map(normalizeGameSummary);
              }
              return jsonResponse(
                pool,
                200,
                {
                  "Cache-Control": `public, max-age=${HOME_CACHE_TTL_SEC}, stale-while-revalidate=${HOME_SWR_SEC}`,
                },
                false,
                env
              );
            } catch (err) {
              return errorResponse(err, "Proxy /browse internal error", env);
            }
          }
        );

        if (!poolResp.ok) {
          return toHeadIfNeeded(poolResp, isHead);
        }
        const pool = await poolResp.json();
        const all = Array.isArray(pool) ? pool : [];
        const results = all.slice(offset, offset + limit);
        return jsonResponse(
          {
            results,
            count: results.length,
            total: all.length,
            has_more: offset + results.length < all.length,
            offset,
            next_offset: offset + results.length,
            limit,
            section,
          },
          200,
          {
            "Cache-Control": `public, max-age=${HOME_CACHE_TTL_SEC}, stale-while-revalidate=${HOME_SWR_SEC}`,
          },
          isHead,
          env
        );
      }

      const nowSec = Math.floor(Date.now() / 1000);
      let queryBody = "";
      let cacheUrl = "";
      let cacheTtl = HOME_CACHE_TTL_SEC;
      let cacheSwr = HOME_SWR_SEC;

      if (section === "top_rated") {
        queryBody = `fields ${SEARCH_FIELDS}; where cover != null & total_rating != null & total_rating_count >= 100 & ${MAIN_GAME_WHERE}${nsfwClause}; sort total_rating desc; limit ${limit + 1}; offset ${offset};`;
        cacheUrl = `${CACHE_ORIGIN}/browse?section=top_rated&limit=${limit}&offset=${offset}&nsfw=${includeNsfw ? "1" : "0"}&v=${CACHE_SCHEMA_VERSION}`;
      } else if (section === "most_anticipated") {
        const anticipatedHorizonSec = nowSec + 730 * 86400;
        queryBody = `fields ${SEARCH_FIELDS}; where cover != null & first_release_date > ${nowSec} & first_release_date <= ${anticipatedHorizonSec} & hypes != null & ${MAIN_GAME_WHERE}${nsfwClause}; sort hypes desc; limit ${limit + 1}; offset ${offset};`;
        cacheUrl = `${CACHE_ORIGIN}/browse?section=most_anticipated&limit=${limit}&offset=${offset}&nsfw=${includeNsfw ? "1" : "0"}&v=${CACHE_SCHEMA_VERSION}`;
      } else {
        const whereClauses = [MAIN_GAME_WHERE, "cover != null", ...buildFilterWhereClauses(filters)];
        let sortClause = "sort total_rating_count desc;";
        if (sortMode === "rating") {
          whereClauses.push("total_rating != null", "total_rating_count >= 10");
          sortClause = "sort total_rating desc;";
        } else if (sortMode === "newest") {
          whereClauses.push("first_release_date != null");
          sortClause = "sort first_release_date desc;";
        }
        if (!includeNsfw) whereClauses.push(NSFW_APICALYPSE_CLAUSE);
        queryBody = `fields ${SEARCH_FIELDS}; where ${whereClauses.join(" & ")}; ${sortClause} limit ${limit + 1}; offset ${offset};`;
        cacheUrl = `${CACHE_ORIGIN}/browse?${serializeFilterKey(filters)}&sort=${sortMode}&limit=${limit}&offset=${offset}&nsfw=${includeNsfw ? "1" : "0"}&v=${CACHE_SCHEMA_VERSION}`;
        cacheTtl = SEARCH_CACHE_TTL_SEC;
        cacheSwr = SEARCH_SWR_SEC;
      }

      const rawResp = await withEdgeCache(
        new Request(cacheUrl, { method: "GET" }),
        env,
        ctx,
        cacheUrl,
        async () => {
          try {
            const result = await fetchIgdbJson(
              env,
              "games",
              queryBody,
              section ? `/browse ${section}` : "/browse filters"
            );
            if (result.response) return result.response;
            const raw = Array.isArray(result.data) ? result.data : [];
            return jsonResponse(
              raw,
              200,
              {
                "Cache-Control": `public, max-age=${cacheTtl}, stale-while-revalidate=${cacheSwr}`,
              },
              false,
              env
            );
          } catch (err) {
            return errorResponse(err, "Proxy /browse internal error", env);
          }
        }
      );

      if (!rawResp.ok) {
        return toHeadIfNeeded(rawResp, isHead);
      }
      const raw = await rawResp.json();
      const list = Array.isArray(raw) ? raw : [];
      const hasMore = list.length > limit;
      const results = list
        .slice(0, limit)
        .filter(
          (g) =>
            isMainGame(g) && !isMobileOnlyGame(g) && (includeNsfw || !isNsfwGame(g))
        )
        .map(normalizeGameSummary);
      return jsonResponse(
        {
          results,
          count: results.length,
          total: null,
          has_more: hasMore,
          offset,
          next_offset: offset + limit,
          limit,
          section: section || null,
        },
        200,
        {
          "Cache-Control": `public, max-age=${cacheTtl}, stale-while-revalidate=${cacheSwr}`,
        },
        isHead,
        env
      );
    }

    // Endpoint 4: GET /game/:id?nsfw=<0|1>
    const gameMatch = path.match(/^\/game\/(\d+)$/);
    if (gameMatch) {
      const gameId = Number(gameMatch[1]);
      if (!Number.isSafeInteger(gameId) || gameId <= 0) {
        return jsonResponse(
          { error: "Invalid game id" },
          400,
          { "Cache-Control": "no-store" },
          isHead,
          env
        );
      }
      const includeNsfw = parseIncludeNsfw(url.searchParams);
      const canonicalUrl = `${CACHE_ORIGIN}/game/${gameId}?nsfw=${includeNsfw ? "1" : "0"}&v=${CACHE_SCHEMA_VERSION}`;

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
          `  fields games.id, games.name, games.cover.image_id, games.first_release_date, games.themes;`,
          `  where game = ${gameId};`,
          `  limit 10;`,
          `};`,
          `query games "child_dlcs" {`,
          `  fields id, name, cover.image_id, first_release_date, game_type, themes;`,
          `  where parent_game = ${gameId} & game_type = (1,2,4,14);`,
          `  sort first_release_date asc;`,
          `  limit 20;`,
          `};`,
        ].join("\n");

        try {
          const igdbResp = await queryIgdb(env, "multiquery", multiBody);
          if (igdbResp.status === 429) {
            await igdbResp.body?.cancel();
            return jsonResponse(
              { error: "Upstream IGDB rate limit exceeded" },
              429,
              { "Retry-After": "2", "Cache-Control": "no-store" },
              false,
              env
            );
          }
          if (!igdbResp.ok) {
            const text = await igdbResp.text();
            console.error(`IGDB /game/${gameId} failed (${igdbResp.status}): ${text.slice(0, 300)}`);
            return jsonResponse(
              { error: "IGDB upstream error", status: igdbResp.status },
              502,
              { "Cache-Control": "no-store" },
              false,
              env
            );
          }

          const blocks = await igdbResp.json();
          let game = null;
          let ttb = null;
          let versions = [];
          let childDlcs = [];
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
              if (block?.name === "child_dlcs" && Array.isArray(block.result)) {
                childDlcs = block.result;
              }
            }
          }

          if (!game) {
            return jsonResponse(
              { error: "Game not found" },
              404,
              { "Cache-Control": "public, max-age=300" },
              false,
              env
            );
          }

          const relatedGames = extractRelatedGames(game, versions, includeNsfw, childDlcs);
          const similarGames = extractSimilarGames(game, includeNsfw);
          const videos = extractVideos(game);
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
            external_games,
            websites,
            themes,
            videos: _rawVideos,
            ...cleanGame
          } = game;

          return jsonResponse(
            {
              ...cleanGame,
              steam_app_id: steamAppId,
              time_to_beat: ttb,
              related_games: relatedGames,
              similar_games: similarGames,
              videos,
            },
            200,
            {
              "Cache-Control": `public, max-age=${GAME_DETAIL_CACHE_TTL_SEC}, stale-while-revalidate=${GAME_DETAIL_SWR_SEC}`,
            },
            false,
            env
          );
        } catch (err) {
          return errorResponse(err, `Proxy /game/${gameId} internal error`, env);
        }
      });
    }

    return jsonResponse(
      { error: "Not found. Routes: GET /health, GET /home, GET /search?q=..., GET /browse, GET /game/:id" },
      404,
      { "Cache-Control": "no-store" },
      isHead,
      env
    );
  },
};

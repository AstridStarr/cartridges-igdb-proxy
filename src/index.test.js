// SPDX-License-Identifier: GPL-3.0-or-later

import test from "node:test";
import assert from "node:assert/strict";
import worker, {
  extractRelatedGames,
  extractSimilarGames,
  extractVideos,
  getTwitchToken,
  isMainGame,
  isMobileOnlyGame,
  isNsfwGame,
  normalizeTimeToBeat,
  rankSearchResults,
  relationFromCollectionGameType,
  resetMemoryTokenForTests,
} from "./index.js";

function createMemoryCache() {
  const store = new Map();
  return {
    async match(req) {
      const hit = store.get(req.url);
      return hit ? hit.clone() : undefined;
    },
    async put(req, resp) {
      store.set(req.url, resp.clone());
    },
    size: () => store.size,
  };
}

test("relationFromCollectionGameType maps only series-level main-family types", () => {
  assert.equal(relationFromCollectionGameType(0), "series");
  assert.equal(relationFromCollectionGameType(10), "series");
  assert.equal(relationFromCollectionGameType(undefined), "series");
  assert.equal(relationFromCollectionGameType(null), "series");
  assert.equal(relationFromCollectionGameType(8), "remake");
  assert.equal(relationFromCollectionGameType(9), "remaster");
  for (const gameType of [1, 2, 3, 4, 5, 6, 7, 11, 12, 13, 14]) {
    assert.equal(relationFromCollectionGameType(gameType), null, `game_type ${gameType}`);
  }
});

test("extractRelatedGames keeps only own add-ons and main-series collection games", () => {
  const game = {
    id: 1,
    parent_game: { id: 2, name: "Base Game" },
    version_parent: { id: 3, name: "Original Version" },
    dlcs: [{ id: 4, name: "Own DLC" }],
    expansions: [{ id: 5, name: "Own Expansion" }],
    standalone_expansions: [{ id: 6, name: "Own Standalone Expansion" }],
    remakes: [{ id: 7, name: "Own Remake" }],
    remasters: [{ id: 8, name: "Own Remaster" }],
    collections: [
      {
        name: "Hollow Knight",
        games: [
          { id: 10, name: "TBD Sequel", game_type: 0 },
          { id: 11, name: "Gun Mod", game_type: 5, first_release_date: 1600000000 },
          { id: 12, name: "Other Game DLC", game_type: 1, first_release_date: 1534982400 },
          { id: 15, name: "Other Game Expansion", game_type: 2, first_release_date: 1534982401 },
          { id: 16, name: "Other Game Bundle", game_type: 3, first_release_date: 1534982402 },
          { id: 17, name: "Alternate Version", game_type: 0, version_parent: { id: 1 }, first_release_date: 1534982403 },
          { id: 13, name: "Silksong", game_type: 0, first_release_date: 1756944000 },
          { id: 14, name: "Adult Spinoff", game_type: 0, first_release_date: 1700000000, themes: [42] },
          { id: 18, name: "Remade Classic", game_type: 8, first_release_date: 1710000000 },
          { id: 19, name: "Remastered Classic", game_type: 9, first_release_date: 1720000000 },
        ],
      },
    ],
  };

  assert.deepEqual(
    extractRelatedGames(
      game,
      [{ games: [{ id: 99, name: "Deluxe Edition" }] }],
      false
    ).map((r) => [r.name, r.relation]),
    [
      ["Base Game", "parent"],
      ["Original Version", "parent"],
      ["Own Expansion", "expansion"],
      ["Own Standalone Expansion", "expansion"],
      ["Own DLC", "dlc"],
      ["Own Remake", "remake"],
      ["Own Remaster", "remaster"],
      ["Remade Classic", "remake"],
      ["Remastered Classic", "remaster"],
      ["Silksong", "series"],
      ["TBD Sequel", "series"],
    ]
  );
  assert.equal(extractRelatedGames(game, [], true).some((r) => r.id === 14), true);
});

test("extractRelatedGames includes reverse-linked child DLCs and /game/:id requests child_dlcs", async () => {
  const game = {
    id: 258,
    dlcs: [{ id: 101, name: "Own DLC" }],
  };
  const childDlcs = [
    { id: 101, name: "Own DLC", game_type: 1 },
    { id: 102, name: "DLC Child", game_type: 1 },
    { id: 103, name: "Expansion Child", game_type: 2 },
    { id: 104, name: "Update Child", game_type: 14 },
  ];
  assert.deepEqual(
    extractRelatedGames(game, [], false, childDlcs).map((r) => [r.id, r.relation]),
    [
      [101, "dlc"],
      [102, "dlc"],
      [103, "expansion"],
      [104, "dlc"],
    ]
  );

  resetMemoryTokenForTests();
  const originalFetch = globalThis.fetch;
  let capturedMultiBody = "";
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).startsWith("https://id.twitch.tv/oauth2/token")) {
      return new Response(JSON.stringify({ access_token: "tok", expires_in: 7200 }), {
        status: 200,
      });
    }
    if (String(url) === "https://api.igdb.com/v4/multiquery") {
      capturedMultiBody = String(init.body);
      return new Response(
        JSON.stringify([
          { name: "game", result: [{ ...game, name: "Hollow Knight" }] },
          { name: "ttb", result: [] },
          { name: "versions", result: [] },
          { name: "child_dlcs", result: childDlcs },
        ]),
        { status: 200 }
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const env = {
      TWITCH_CLIENT_ID: "cid",
      TWITCH_CLIENT_SECRET: "sec",
      __TEST_CACHE: createMemoryCache(),
    };
    const resp = await worker.fetch(new Request("https://proxy.test/game/258"), env);
    assert.equal(resp.status, 200);
    assert.ok(capturedMultiBody.includes('query games "child_dlcs"'));
    assert.ok(capturedMultiBody.includes("where parent_game = 258 & game_type = (1,2,4,14);"));
    assert.equal(capturedMultiBody.includes('query game_versions "versions"'), false);
    const body = await resp.json();
    assert.deepEqual(
      body.related_games.map((r) => [r.id, r.relation]),
      [
        [101, "dlc"],
        [102, "dlc"],
        [103, "expansion"],
        [104, "dlc"],
      ]
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("extractSimilarGames excludes non-main games and NSFW titles unless includeNsfw is true", () => {
  const game = {
    id: 1,
    similar_games: [
      { id: 2, name: "Safe Game", themes: [1] },
      { id: 3, name: "Erotic Game", themes: [42] },
      { id: 4, name: "DLC Game", game_type: 1 },
      { id: 5, name: "Expansion Game", game_type: 2 },
      { id: 6, name: "Mod Game", game_type: 5 },
      { id: 7, name: "Alternate Version", game_type: 0, version_parent: { id: 9 } },
      { id: 8, name: "Mobile Game", platforms: [{ id: 34, name: "Android" }] },
    ],
  };
  assert.deepEqual(extractSimilarGames(game, false).map((g) => g.id), [2]);
  assert.deepEqual(extractSimilarGames(game, true).map((g) => g.id), [2, 3]);
});

test("normalizeTimeToBeat drops non-positive values and empty records", () => {
  assert.equal(normalizeTimeToBeat({ hastily: 0, normally: -1, completely: null }), null);
  assert.deepEqual(normalizeTimeToBeat({ hastily: 3600.4, normally: 7200, count: 12 }), {
    hastily: 3600,
    normally: 7200,
    completely: null,
    count: 12,
  });
});

test("rankSearchResults sorts by relevant, popular, and newest", () => {
  const games = [
    { id: 1, name: "Hollow", first_release_date: 1500000000, total_rating_count: 2 },
    {
      id: 2,
      name: "Hollow Knight",
      cover: { image_id: "co1" },
      first_release_date: 1487894400,
      total_rating_count: 2300,
      hypes: 3,
    },
    { id: 3, name: "Hollow Newest", first_release_date: 1800000000, total_rating_count: 0 },
  ];

  assert.equal(rankSearchResults(games, "hollow", "popular")[0].id, 2);
  assert.equal(rankSearchResults(games, "hollow", "newest")[0].id, 3);
  assert.equal(rankSearchResults(games, "hollow", "relevant")[0].id, 2);
});

test("/search filters NSFW by default, allows opt-in via nsfw=1, caches pool, and retries 401", async () => {
  resetMemoryTokenForTests();
  const originalFetch = globalThis.fetch;
  let tokenCount = 0;
  let igdbSearchCount = 0;
  const igdbBodies = [];

  globalThis.fetch = async (url, init = {}) => {
    if (String(url).startsWith("https://id.twitch.tv/oauth2/token")) {
      tokenCount += 1;
      assert.equal(String(url), "https://id.twitch.tv/oauth2/token");
      assert.ok(String(init.body).includes("client_secret=secret-123"));
      return new Response(
        JSON.stringify({ access_token: `tok-${tokenCount}`, expires_in: 7200 }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    if (String(url) === "https://api.igdb.com/v4/games") {
      igdbSearchCount += 1;
      if (igdbSearchCount === 1) {
        return new Response(JSON.stringify({ message: "expired" }), { status: 401 });
      }
      igdbBodies.push(String(init.body));
      assert.ok(String(init.body).includes("limit 100;"));
      return new Response(
        JSON.stringify([
          { id: 1, name: "Hades", first_release_date: 1600000000, total_rating_count: 500, themes: [1] },
          { id: 2, name: "Hades II", first_release_date: 1715000000, total_rating_count: 300 },
          { id: 3, name: "Hades III", first_release_date: 1800000000, total_rating_count: 100 },
          { id: 4, name: "Hades NSFW", first_release_date: 1810000000, total_rating_count: 900, themes: [42] },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const cache = createMemoryCache();
    const env = {
      TWITCH_CLIENT_ID: "cid-123",
      TWITCH_CLIENT_SECRET: "secret-123",
      __TEST_CACHE: cache,
    };

    const page1 = await worker.fetch(
      new Request("https://proxy.test/search?q=Hades&limit=2&offset=0&sort=popular"),
      env
    );
    assert.equal(page1.status, 200);
    assert.equal(page1.headers.get("Access-Control-Allow-Origin"), null);
    assert.equal(page1.headers.get("X-Content-Type-Options"), "nosniff");
    const body1 = await page1.json();
    assert.deepEqual(
      body1.results.map((g) => g.id),
      [1, 2]
    );
    assert.equal(body1.total, 3);
    assert.equal(body1.has_more, true);
    assert.equal(tokenCount, 2);
    assert.equal(igdbSearchCount, 2);
    assert.ok(igdbBodies[0].includes("themes != (42)"));

    // Page 2 and alternate sort reuse the same cached pool without hitting IGDB
    const page2 = await worker.fetch(
      new Request("https://proxy.test/search?q=Hades&limit=2&offset=2&sort=popular"),
      env
    );
    const body2 = await page2.json();
    assert.deepEqual(body2.results.map((g) => g.id), [3]);
    assert.equal(igdbSearchCount, 2);

    // Enabling nsfw=1 uses a separate cache entry without the theme 42 filter
    const withNsfw = await worker.fetch(
      new Request("https://proxy.test/search?q=Hades&limit=10&offset=0&sort=popular&nsfw=1"),
      env
    );
    const bodyNsfw = await withNsfw.json();
    assert.equal(bodyNsfw.total, 4);
    assert.equal(bodyNsfw.results[0].id, 4);
    assert.equal(igdbBodies[1].includes("themes != (42)"), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("/search rejects queries that collapse below 2 characters after escaping", async () => {
  resetMemoryTokenForTests();
  const env = {
    TWITCH_CLIENT_ID: "cid",
    TWITCH_CLIENT_SECRET: "sec",
    __TEST_CACHE: createMemoryCache(),
  };
  const resp = await worker.fetch(
    new Request("https://proxy.test/search?q=;;%0A"),
    env
  );
  assert.equal(resp.status, 400);
});

test("/home returns only trending, top_rated, and most_anticipated with NSFW filtered by default", async () => {
  resetMemoryTokenForTests();
  const originalFetch = globalThis.fetch;
  let capturedMultiBody = "";

  globalThis.fetch = async (url, init = {}) => {
    if (String(url).startsWith("https://id.twitch.tv/oauth2/token")) {
      return new Response(JSON.stringify({ access_token: "tok", expires_in: 7200 }), {
        status: 200,
      });
    }
    if (String(url) === "https://api.igdb.com/v4/multiquery") {
      capturedMultiBody = String(init.body);
      return new Response(
        JSON.stringify([
          { name: "popular_ids", result: [{ game_id: 1, value: 99 }, { game_id: 2, value: 80 }] },
          {
            name: "top_rated",
            result: [
              { id: 10, name: "Top Safe", cover: { image_id: "co1" } },
              { id: 11, name: "Top Adult", cover: { image_id: "co2" }, themes: [42] },
            ],
          },
          {
            name: "most_anticipated",
            result: [{ id: 20, name: "Hyped Safe", cover: { image_id: "co3" } }],
          },
        ]),
        { status: 200 }
      );
    }
    if (String(url) === "https://api.igdb.com/v4/games") {
      return new Response("rate limited", { status: 429 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const env = {
      TWITCH_CLIENT_ID: "cid",
      TWITCH_CLIENT_SECRET: "sec",
      __TEST_CACHE: createMemoryCache(),
    };
    const resp = await worker.fetch(new Request("https://proxy.test/home?limit=5"), env);
    assert.equal(resp.status, 200);
    assert.equal(resp.headers.get("Cache-Control"), "public, max-age=60");
    assert.equal(capturedMultiBody.includes("coming_soon"), false);
    assert.equal(capturedMultiBody.includes("\"recent\""), false);
    assert.equal(capturedMultiBody.includes("summary"), false);
    assert.ok(capturedMultiBody.includes("themes != (42)"));

    const body = await resp.json();
    assert.equal(body.coming_soon, undefined);
    assert.equal(body.recent, undefined);
    assert.deepEqual(body.top_rated.map((g) => g.id), [10]);
    assert.deepEqual(body.most_anticipated.map((g) => g.id), [20]);
    // Fallback when trending fails uses top_rated
    assert.deepEqual(body.trending.map((g) => g.id), [10]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("getTwitchToken forceRefresh bypasses an in-flight non-forced KV lookup", async () => {
  resetMemoryTokenForTests();
  const originalFetch = globalThis.fetch;
  let oauthCalls = 0;
  let releaseKv;
  const kvGate = new Promise((resolve) => {
    releaseKv = resolve;
  });

  globalThis.fetch = async () => {
    oauthCalls += 1;
    return new Response(JSON.stringify({ access_token: "fresh-tok", expires_in: 7200 }), {
      status: 200,
    });
  };

  try {
    const env = {
      TWITCH_CLIENT_ID: "cid",
      TWITCH_CLIENT_SECRET: "sec",
      IGDB_KV: {
        async get() {
          await kvGate;
          return { access_token: "stale-kv-tok", expires_at: Math.floor(Date.now() / 1000) + 7200 };
        },
        async put() {},
      },
    };

    const normalPromise = getTwitchToken(env, false);
    const forcedToken = await getTwitchToken(env, true);
    assert.equal(forcedToken, "fresh-tok");
    releaseKv();
    assert.equal(await normalPromise, "fresh-tok");
    // The late stale KV response must not overwrite the freshly refreshed in-memory token.
    assert.equal(await getTwitchToken(env, false), "fresh-tok");
    assert.equal(oauthCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("upstream 502 error response does not leak raw upstream detail", async () => {
  resetMemoryTokenForTests();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).startsWith("https://id.twitch.tv/oauth2/token")) {
      return new Response(JSON.stringify({ access_token: "tok", expires_in: 7200 }), {
        status: 200,
      });
    }
    return new Response("SECRET_INTERNAL_STACK_TRACE", { status: 500 });
  };
  try {
    const env = {
      TWITCH_CLIENT_ID: "cid",
      TWITCH_CLIENT_SECRET: "sec",
      __TEST_CACHE: createMemoryCache(),
    };
    const resp = await worker.fetch(new Request("https://proxy.test/game/123"), env);
    assert.equal(resp.status, 502);
    const payload = await resp.json();
    assert.equal(payload.error, "IGDB upstream error");
    assert.equal(payload.detail, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("isMobileOnlyGame and isNsfwGame classify games accurately", () => {
  assert.equal(isMobileOnlyGame({ id: 1, platforms: [{ id: 34, name: "Android" }, { id: 39, name: "iOS" }] }), true);
  assert.equal(isMobileOnlyGame({ id: 2, platforms: [{ id: 74, name: "Windows Phone" }] }), true);
  assert.equal(isMobileOnlyGame({ id: 3, platforms: [{ id: 6, name: "PC (Microsoft Windows)" }, { id: 34, name: "Android" }] }), false);
  assert.equal(isNsfwGame({ id: 10, themes: [42] }), true);
  assert.equal(isNsfwGame({ id: 11, themes: [{ id: 42, name: "Erotic" }] }), true);
  assert.equal(isNsfwGame({ id: 12, name: "Hentai World", themes: [{ id: 40, name: "Party" }] }), true);
  assert.equal(isNsfwGame({ id: 13, name: "Anime Puzzle (18+)" }), true);
  assert.equal(isNsfwGame({ id: 14, name: "The Sexy Brutale", themes: [{ id: 1, name: "Action" }] }), false);
  assert.equal(isNsfwGame({ id: 15, name: "Baldur's Gate III" }), false);
});

test("extractVideos validates YouTube IDs, deduplicates, and prioritizes trailers", () => {
  const game = {
    videos: [
      { name: "Dev Diary", video_id: "aaaaaaaaaaa" },
      { name: "Bad ID", video_id: "not-valid" },
      { name: "Gameplay Trailer", video_id: "bbbbbbbbbbb" },
      { name: "Launch Trailer", video_id: "ccccccccccc" },
      { name: "Duplicate Launch Trailer", video_id: "ccccccccccc" },
    ],
  };
  assert.deepEqual(extractVideos(game), [
    { name: "Launch Trailer", video_id: "ccccccccccc" },
    { name: "Gameplay Trailer", video_id: "bbbbbbbbbbb" },
    { name: "Dev Diary", video_id: "aaaaaaaaaaa" },
  ]);
});


test("/search includes involved_companies and strips external_games while normalizing escaped pool cache keys", async () => {
  resetMemoryTokenForTests();
  const originalFetch = globalThis.fetch;
  let searchCalls = 0;

  globalThis.fetch = async (url, init = {}) => {
    if (String(url).startsWith("https://id.twitch.tv/oauth2/token")) {
      return new Response(JSON.stringify({ access_token: "tok", expires_in: 7200 }), { status: 200 });
    }
    if (String(url) === "https://api.igdb.com/v4/games") {
      searchCalls += 1;
      assert.ok(String(init.body).includes("involved_companies.company.name"));
      return new Response(
        JSON.stringify([
          {
            id: 42,
            name: "Elden Ring",
            involved_companies: [{ company: { name: "FromSoftware" }, developer: true }],
            external_games: [{ external_game_source: 1, uid: "1245620" }],
            themes: [1],
          },
        ]),
        { status: 200 }
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const env = {
      TWITCH_CLIENT_ID: "cid",
      TWITCH_CLIENT_SECRET: "sec",
      __TEST_CACHE: createMemoryCache(),
    };
    const r1 = await worker.fetch(new Request("https://proxy.test/search?q=Elden+Ring"), env);
    assert.equal(r1.status, 200);
    const body1 = await r1.json();
    assert.equal(body1.results[0].steam_app_id, 1245620);
    assert.equal(body1.results[0].external_games, undefined);
    assert.equal(body1.results[0].themes, undefined);
    assert.equal(body1.results[0].involved_companies[0].company.name, "FromSoftware");

    // Escaped-equivalent query reuses cached pool
    const r2 = await worker.fetch(new Request("https://proxy.test/search?q=Elden;+Ring"), env);
    assert.equal(r2.status, 200);
    assert.equal(searchCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("/game/:id strips unused external_games, websites, and themes and maps upstream timeout to 504", async () => {
  resetMemoryTokenForTests();
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async (url) => {
    if (String(url).startsWith("https://id.twitch.tv/oauth2/token")) {
      return new Response(JSON.stringify({ access_token: "tok", expires_in: 7200 }), { status: 200 });
    }
    return new Response(
      JSON.stringify([
        {
          name: "game",
          result: [
            {
              id: 77,
              name: "Celeste",
              url: "https://www.igdb.com/games/celeste",
              themes: [{ id: 1, name: "Action" }],
              external_games: [{ external_game_source: 1, uid: "504230" }],
              websites: [{ category: 13, url: "https://store.steampowered.com/app/504230" }],
            },
          ],
        },
        { name: "ttb", result: [] },
        { name: "versions", result: [] },
      ]),
      { status: 200 }
    );
  };

  try {
    const env = {
      TWITCH_CLIENT_ID: "cid",
      TWITCH_CLIENT_SECRET: "sec",
      __TEST_CACHE: createMemoryCache(),
    };
    const resp = await worker.fetch(new Request("https://proxy.test/game/77"), env);
    assert.equal(resp.status, 200);
    const body = await resp.json();
    assert.equal(body.steam_app_id, 504230);
    assert.equal(body.url, "https://www.igdb.com/games/celeste");
    assert.equal(body.external_games, undefined);
    assert.equal(body.websites, undefined);
    assert.equal(body.themes, undefined);

    globalThis.fetch = async (url) => {
      if (String(url).startsWith("https://id.twitch.tv/oauth2/token")) {
        return new Response(JSON.stringify({ access_token: "tok", expires_in: 7200 }), { status: 200 });
      }
      throw new DOMException("Timed out", "TimeoutError");
    };
    const timeoutResp = await worker.fetch(new Request("https://proxy.test/game/78"), env);
    assert.equal(timeoutResp.status, 504);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("getTwitchToken tolerates KV failures and coalesces concurrent forceRefresh calls", async () => {
  resetMemoryTokenForTests();
  const originalFetch = globalThis.fetch;
  let oauthCalls = 0;

  globalThis.fetch = async () => {
    oauthCalls += 1;
    await new Promise((r) => setTimeout(r, 10));
    return new Response(JSON.stringify({ access_token: "tok-resilient", expires_in: 7200 }), {
      status: 200,
    });
  };

  try {
    const env = {
      TWITCH_CLIENT_ID: "cid",
      TWITCH_CLIENT_SECRET: "sec",
      IGDB_KV: {
        async get() {
          throw new Error("KV read error");
        },
        async put() {
          throw new Error("KV write limit exceeded");
        },
      },
    };
    const [t1, t2] = await Promise.all([getTwitchToken(env, true), getTwitchToken(env, true)]);
    assert.equal(t1, "tok-resilient");
    assert.equal(t2, "tok-resilient");
    assert.equal(oauthCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("isMainGame accepts main-family types and rejects DLCs, expansions, mods, updates, and versions", () => {
  assert.equal(isMainGame(null), false);
  assert.equal(isMainGame(undefined), false);
  assert.equal(isMainGame({ id: 1, game_type: 0 }), true);
  assert.equal(isMainGame({ id: 2, game_type: 8 }), true);
  assert.equal(isMainGame({ id: 3, game_type: 9 }), true);
  assert.equal(isMainGame({ id: 4, game_type: 10 }), true);
  assert.equal(isMainGame({ id: 5 }), true);
  assert.equal(isMainGame({ id: 6, game_type: null }), true);

  for (const gameType of [1, 2, 4, 5, 11, 14]) {
    assert.equal(isMainGame({ id: 7, game_type: gameType }), false, `game_type ${gameType}`);
  }
  assert.equal(isMainGame({ id: 8, game_type: 0, version_parent: { id: 100 } }), false);
  assert.equal(isMainGame({ id: 9, game_type: 0, version_parent: null }), true);
});

test("/home enforces main-game filtering in Apicalypse and drops DLC/version rows", async () => {
  resetMemoryTokenForTests();
  const originalFetch = globalThis.fetch;
  let capturedMultiBody = "";
  let capturedTrendingBody = "";

  globalThis.fetch = async (url, init = {}) => {
    if (String(url).startsWith("https://id.twitch.tv/oauth2/token")) {
      return new Response(JSON.stringify({ access_token: "tok", expires_in: 7200 }), {
        status: 200,
      });
    }
    if (String(url) === "https://api.igdb.com/v4/multiquery") {
      capturedMultiBody = String(init.body);
      return new Response(
        JSON.stringify([
          { name: "popular_ids", result: [{ game_id: 1, value: 99 }, { game_id: 2, value: 88 }] },
          {
            name: "top_rated",
            result: [
              { id: 10, name: "Top Main", game_type: 0, cover: { image_id: "co1" } },
              { id: 11, name: "Top DLC", game_type: 1, cover: { image_id: "co2" } },
              {
                id: 12,
                name: "Top Version",
                game_type: 0,
                version_parent: { id: 1 },
                cover: { image_id: "co3" },
              },
            ],
          },
          {
            name: "most_anticipated",
            result: [
              { id: 20, name: "Hyped Main", game_type: 8, cover: { image_id: "co4" } },
              { id: 21, name: "Hyped Mod", game_type: 5, cover: { image_id: "co5" } },
            ],
          },
        ]),
        { status: 200 }
      );
    }
    if (String(url) === "https://api.igdb.com/v4/games") {
      capturedTrendingBody = String(init.body);
      return new Response(
        JSON.stringify([
          { id: 1, name: "Trending DLC", game_type: 1, cover: { image_id: "co6" } },
          { id: 2, name: "Trending Main", game_type: 0, cover: { image_id: "co7" } },
        ]),
        { status: 200 }
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const env = {
      TWITCH_CLIENT_ID: "cid",
      TWITCH_CLIENT_SECRET: "sec",
      __TEST_CACHE: createMemoryCache(),
    };
    const resp = await worker.fetch(new Request("https://proxy.test/home?limit=5"), env);
    assert.equal(resp.status, 200);
    assert.ok(capturedMultiBody.includes("game_type = (0,8,9,10) & version_parent = null"));
    assert.ok(capturedTrendingBody.includes("game_type = (0,8,9,10) & version_parent = null"));

    const body = await resp.json();
    assert.deepEqual(body.trending.map((g) => g.id), [2]);
    assert.deepEqual(body.top_rated.map((g) => g.id), [10]);
    assert.deepEqual(body.most_anticipated.map((g) => g.id), [20]);
    assert.equal(body.top_rated[0].game_type, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("/search injects filter clauses with q and supports filter-only native pagination", async () => {
  resetMemoryTokenForTests();
  const originalFetch = globalThis.fetch;
  const bodies = [];

  globalThis.fetch = async (url, init = {}) => {
    if (String(url).startsWith("https://id.twitch.tv/oauth2/token")) {
      return new Response(JSON.stringify({ access_token: "tok", expires_in: 7200 }), {
        status: 200,
      });
    }
    if (String(url) === "https://api.igdb.com/v4/games") {
      bodies.push(String(init.body));
      if (bodies.length === 1) {
        return new Response(
          JSON.stringify([
            { id: 1, name: "Hades", game_type: 0, themes: [1] },
            { id: 2, name: "Hades DLC", game_type: 1, themes: [1] },
          ]),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify([
          { id: 10, name: "Filtered One", game_type: 0 },
          { id: 11, name: "Filtered Two", game_type: 0 },
          { id: 12, name: "Filtered Three", game_type: 0 },
        ]),
        { status: 200 }
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const env = {
      TWITCH_CLIENT_ID: "cid",
      TWITCH_CLIENT_SECRET: "sec",
      __TEST_CACHE: createMemoryCache(),
    };

    const withQuery = await worker.fetch(
      new Request(
        "https://proxy.test/search?q=Hades&platforms=48,6,6&genres=31,12&year_from=2015&year_to=2020&min_rating=80&limit=10"
      ),
      env
    );
    assert.equal(withQuery.status, 200);
    const queryBody = await withQuery.json();
    assert.deepEqual(queryBody.results.map((g) => g.id), [1]);
    assert.equal(queryBody.next_offset, 1);
    assert.ok(bodies[0].includes("search \"Hades\";"));
    assert.ok(bodies[0].includes("game_type = (0,8,9,10) & version_parent = null"));
    assert.ok(bodies[0].includes("platforms = (6,48)"));
    assert.ok(bodies[0].includes("genres = (12,31)"));
    assert.ok(
      bodies[0].includes(
        `first_release_date >= ${Math.floor(Date.UTC(2015, 0, 1) / 1000)}`
      )
    );
    assert.ok(
      bodies[0].includes(
        `first_release_date <= ${Math.floor(Date.UTC(2020, 11, 31, 23, 59, 59) / 1000)}`
      )
    );
    assert.ok(bodies[0].includes("total_rating >= 80"));
    assert.ok(bodies[0].includes("themes != (42)"));

    const filterOnly = await worker.fetch(
      new Request(
        "https://proxy.test/search?platforms=6&genre=Role-playing+%28RPG%29&sort=newest&limit=2&offset=0"
      ),
      env
    );
    assert.equal(filterOnly.status, 200);
    const filterBody = await filterOnly.json();
    assert.deepEqual(filterBody.results.map((g) => g.id), [10, 11]);
    assert.equal(filterBody.total, null);
    assert.equal(filterBody.has_more, true);
    assert.equal(filterBody.next_offset, 2);
    assert.equal(filterBody.sort, "newest");
    const query = bodies[1];
    assert.ok(!query.includes("search \""));
    assert.ok(query.includes("game_type = (0,8,9,10) & version_parent = null"));
    assert.ok(query.includes("cover != null"));
    assert.ok(query.includes("platforms = (6)"));
    assert.ok(query.includes('genres.name ~ "Role-playing (RPG)"'));
    assert.ok(query.includes("first_release_date != null"));
    assert.ok(query.includes("sort first_release_date desc;"));
    assert.ok(query.includes("limit 3; offset 0;"));
    assert.ok(query.includes("themes != (42)"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("/browse trending paginates a cached hydrated pool with accurate has_more and next_offset", async () => {
  resetMemoryTokenForTests();
  const originalFetch = globalThis.fetch;
  let popularityCalls = 0;
  let trendingGamesCalls = 0;

  globalThis.fetch = async (url, init = {}) => {
    if (String(url).startsWith("https://id.twitch.tv/oauth2/token")) {
      return new Response(JSON.stringify({ access_token: "tok", expires_in: 7200 }), {
        status: 200,
      });
    }
    if (String(url) === "https://api.igdb.com/v4/popularity_primitives") {
      popularityCalls += 1;
      assert.ok(String(init.body).includes("where popularity_type = 1;"));
      return new Response(
        JSON.stringify([
          { game_id: 1, value: 100 },
          { game_id: 2, value: 90 },
          { game_id: 3, value: 80 },
          { game_id: 4, value: 70 },
          { game_id: 2, value: 60 },
        ]),
        { status: 200 }
      );
    }
    if (String(url) === "https://api.igdb.com/v4/games") {
      trendingGamesCalls += 1;
      assert.ok(String(init.body).includes("game_type = (0,8,9,10) & version_parent = null"));
      assert.ok(String(init.body).includes("id = (1,2,3,4)"));
      return new Response(
        JSON.stringify([
          { id: 4, name: "Trending DLC", game_type: 1, cover: { image_id: "co4" } },
          { id: 3, name: "Third", game_type: 0, cover: { image_id: "co3" } },
          { id: 1, name: "First", game_type: 0, cover: { image_id: "co1" } },
          { id: 2, name: "Second", game_type: 0, cover: { image_id: "co2" } },
        ]),
        { status: 200 }
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const env = {
      TWITCH_CLIENT_ID: "cid",
      TWITCH_CLIENT_SECRET: "sec",
      __TEST_CACHE: createMemoryCache(),
    };

    const p1 = await worker.fetch(
      new Request("https://proxy.test/browse?section=trending&limit=2&offset=0"),
      env
    );
    assert.equal(p1.status, 200);
    const b1 = await p1.json();
    assert.deepEqual(b1.results.map((g) => g.id), [1, 2]);
    assert.equal(b1.count, 2);
    assert.equal(b1.total, 3);
    assert.equal(b1.has_more, true);
    assert.equal(b1.offset, 0);
    assert.equal(b1.next_offset, 2);
    assert.equal(b1.section, "trending");

    const p2 = await worker.fetch(
      new Request("https://proxy.test/browse?section=trending&limit=2&offset=2"),
      env
    );
    assert.equal(p2.status, 200);
    const b2 = await p2.json();
    assert.deepEqual(b2.results.map((g) => g.id), [3]);
    assert.equal(b2.count, 1);
    assert.equal(b2.total, 3);
    assert.equal(b2.has_more, false);
    assert.equal(b2.offset, 2);
    assert.equal(b2.next_offset, 3);
    assert.equal(popularityCalls, 1);
    assert.equal(trendingGamesCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("/browse top_rated requests one extra row and computes pagination metadata", async () => {
  resetMemoryTokenForTests();
  const originalFetch = globalThis.fetch;
  let capturedBody = "";

  globalThis.fetch = async (url, init = {}) => {
    if (String(url).startsWith("https://id.twitch.tv/oauth2/token")) {
      return new Response(JSON.stringify({ access_token: "tok", expires_in: 7200 }), {
        status: 200,
      });
    }
    if (String(url) === "https://api.igdb.com/v4/games") {
      capturedBody = String(init.body);
      return new Response(
        JSON.stringify([
          { id: 30, name: "First", game_type: 0 },
          { id: 31, name: "Second", game_type: 0 },
          { id: 32, name: "Third", game_type: 0 },
        ]),
        { status: 200 }
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const env = {
      TWITCH_CLIENT_ID: "cid",
      TWITCH_CLIENT_SECRET: "sec",
      __TEST_CACHE: createMemoryCache(),
    };
    const resp = await worker.fetch(
      new Request("https://proxy.test/browse?section=top_rated&limit=2&offset=0"),
      env
    );
    assert.equal(resp.status, 200);
    const body = await resp.json();
    assert.deepEqual(body.results.map((g) => g.id), [30, 31]);
    assert.equal(body.count, 2);
    assert.equal(body.total, null);
    assert.equal(body.has_more, true);
    assert.equal(body.next_offset, 2);
    assert.equal(body.limit, 2);
    assert.equal(body.section, "top_rated");
    assert.ok(capturedBody.includes("limit 3; offset 0;"));
    assert.ok(capturedBody.includes("sort total_rating desc;"));
    assert.ok(capturedBody.includes("cover != null & total_rating != null & total_rating_count >= 100"));
    assert.ok(capturedBody.includes("game_type = (0,8,9,10) & version_parent = null"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("/browse builds company and genre filters and rejects invalid or empty requests", async () => {
  resetMemoryTokenForTests();
  const originalFetch = globalThis.fetch;
  const bodies = [];

  globalThis.fetch = async (url, init = {}) => {
    if (String(url).startsWith("https://id.twitch.tv/oauth2/token")) {
      return new Response(JSON.stringify({ access_token: "tok", expires_in: 7200 }), {
        status: 200,
      });
    }
    if (String(url) === "https://api.igdb.com/v4/games") {
      bodies.push(String(init.body));
      return new Response(JSON.stringify([]), { status: 200 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const env = {
      TWITCH_CLIENT_ID: "cid",
      TWITCH_CLIENT_SECRET: "sec",
      __TEST_CACHE: createMemoryCache(),
    };

    const companyResp = await worker.fetch(
      new Request("https://proxy.test/browse?company=FromSoftware"),
      env
    );
    assert.equal(companyResp.status, 200);
    const companyBody = await companyResp.json();
    assert.equal(companyBody.section, null);
    assert.equal(companyBody.total, null);
    assert.ok(bodies[0].includes('involved_companies.company.name ~ "FromSoftware"'));
    assert.ok(bodies[0].includes("game_type = (0,8,9,10) & version_parent = null"));
    assert.ok(bodies[0].includes("cover != null"));
    assert.ok(bodies[0].includes("sort total_rating_count desc;"));

    const genreResp = await worker.fetch(
      new Request("https://proxy.test/browse?genre=Role-playing+(RPG)"),
      env
    );
    assert.equal(genreResp.status, 200);
    assert.ok(bodies[1].includes('genres.name ~ "Role-playing (RPG)"'));
    assert.ok(bodies[1].includes("game_type = (0,8,9,10) & version_parent = null"));

    const invalidSection = await worker.fetch(
      new Request("https://proxy.test/browse?section=unknown"),
      env
    );
    assert.equal(invalidSection.status, 400);

    const emptyBrowse = await worker.fetch(new Request("https://proxy.test/browse"), env);
    assert.equal(emptyBrowse.status, 400);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("/browse edge cache stores normalized results and has_more", async () => {
  resetMemoryTokenForTests();
  const originalFetch = globalThis.fetch;
  let igdbCalls = 0;

  globalThis.fetch = async (url) => {
    if (String(url).startsWith("https://id.twitch.tv/oauth2/token")) {
      return new Response(JSON.stringify({ access_token: "tok", expires_in: 7200 }), {
        status: 200,
      });
    }
    if (String(url) === "https://api.igdb.com/v4/games") {
      igdbCalls += 1;
      return new Response(
        JSON.stringify([
          {
            id: 30,
            name: "First",
            game_type: 0,
            themes: [1],
            external_games: [{ external_game_source: 1, uid: "123" }],
          },
          { id: 31, name: "Second", game_type: 0, themes: [2] },
          { id: 32, name: "Third", game_type: 0 },
        ]),
        { status: 200 }
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  try {
    const cache = createMemoryCache();
    const env = {
      TWITCH_CLIENT_ID: "cid",
      TWITCH_CLIENT_SECRET: "sec",
      __TEST_CACHE: cache,
    };
    const url = "https://proxy.test/browse?section=top_rated&limit=2&offset=0";

    const resp1 = await worker.fetch(new Request(url), env);
    assert.equal(resp1.status, 200);
    const body1 = await resp1.json();
    assert.deepEqual(body1.results.map((g) => g.id), [30, 31]);
    assert.equal(body1.results[0].steam_app_id, 123);
    assert.equal(body1.results[0].themes, undefined);
    assert.equal(body1.results[0].external_games, undefined);
    assert.equal(body1.has_more, true);

    const cachedResp = await cache.match(
      new Request(
        "https://cache.cartridges.internal/browse?section=top_rated&limit=2&offset=0&nsfw=0&v=10"
      )
    );
    assert.ok(cachedResp);
    const cachedPayload = await cachedResp.json();
    assert.deepEqual(Object.keys(cachedPayload).sort(), ["has_more", "results"]);
    assert.equal(cachedPayload.has_more, true);
    assert.equal(cachedPayload.results[0].themes, undefined);
    assert.equal(cachedPayload.results[0].external_games, undefined);

    const resp2 = await worker.fetch(new Request(url), env);
    assert.equal(resp2.status, 200);
    const body2 = await resp2.json();
    assert.deepEqual(body2.results.map((g) => g.id), [30, 31]);
    assert.equal(body2.results[0].themes, undefined);
    assert.equal(body2.results[0].external_games, undefined);
    assert.equal(igdbCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("optional RATE_LIMITER blocks with 429 Retry-After, allows, and fails open on errors", async () => {
  resetMemoryTokenForTests();
  const observedKeys = [];
  let outcome = { success: false };
  let shouldThrow = false;
  const env = {
    TWITCH_CLIENT_ID: "cid",
    TWITCH_CLIENT_SECRET: "sec",
    __TEST_CACHE: createMemoryCache(),
    RATE_LIMITER: {
      async limit({ key }) {
        observedKeys.push(key);
        if (shouldThrow) throw new Error("rate limiter unavailable");
        return outcome;
      },
    },
  };

  const blocked = await worker.fetch(
    new Request("https://proxy.test/search?q=a", {
      headers: { "CF-Connecting-IP": "203.0.113.5" },
    }),
    env
  );
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get("Retry-After"), "10");
  assert.equal(blocked.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await blocked.json(), {
    error: "Rate limit exceeded. Try again shortly.",
  });
  assert.deepEqual(observedKeys, ["203.0.113.5"]);

  outcome = { success: true };
  const allowed = await worker.fetch(
    new Request("https://proxy.test/search?q=a", {
      headers: { "CF-Connecting-IP": "203.0.113.5" },
    }),
    env
  );
  assert.equal(allowed.status, 400);
  assert.equal(observedKeys.length, 2);

  shouldThrow = true;
  const failedOpen = await worker.fetch(
    new Request("https://proxy.test/search?q=a"),
    env
  );
  assert.equal(failedOpen.status, 400);
  assert.deepEqual(observedKeys, ["203.0.113.5", "203.0.113.5", "anonymous"]);
});

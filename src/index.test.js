// SPDX-License-Identifier: GPL-3.0-or-later

import test from "node:test";
import assert from "node:assert/strict";
import worker, {
  extractRelatedGames,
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

test("relationFromCollectionGameType maps expected IGDB types and skips mods/ports/forks", () => {
  assert.equal(relationFromCollectionGameType(0), "series");
  assert.equal(relationFromCollectionGameType(1), "dlc");
  assert.equal(relationFromCollectionGameType(14), "dlc");
  assert.equal(relationFromCollectionGameType(2), "expansion");
  assert.equal(relationFromCollectionGameType(4), "expansion");
  assert.equal(relationFromCollectionGameType(8), "remake");
  assert.equal(relationFromCollectionGameType(9), "remaster");
  assert.equal(relationFromCollectionGameType(3), "edition");
  assert.equal(relationFromCollectionGameType(10), "edition");
  assert.equal(relationFromCollectionGameType(13), "edition");
  assert.equal(relationFromCollectionGameType(5), null);
  assert.equal(relationFromCollectionGameType(11), null);
  assert.equal(relationFromCollectionGameType(12), null);
});

test("extractRelatedGames sorts undated collection entries after dated entries and skips mods", () => {
  const game = {
    id: 1,
    collections: [
      {
        name: "Hollow Knight",
        games: [
          { id: 10, name: "TBD Sequel", game_type: 0 },
          { id: 11, name: "Gun Mod", game_type: 5, first_release_date: 1600000000 },
          { id: 12, name: "Godmaster", game_type: 1, first_release_date: 1534982400 },
          { id: 13, name: "Silksong", game_type: 0, first_release_date: 1756944000 },
        ],
      },
    ],
  };

  const related = extractRelatedGames(game, []);
  assert.deepEqual(
    related.map((r) => [r.name, r.relation]),
    [
      ["Godmaster", "dlc"],
      ["Silksong", "series"],
      ["TBD Sequel", "series"],
    ]
  );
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

test("/search sends Twitch credentials in POST form body, uses fixed 100 pool, caches hits, and retries 401", async () => {
  resetMemoryTokenForTests();
  const originalFetch = globalThis.fetch;
  const calls = [];
  let tokenCount = 0;
  let igdbSearchCount = 0;

  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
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
      assert.ok(String(init.body).includes("limit 100;"));
      return new Response(
        JSON.stringify([
          { id: 1, name: "Hades", total_rating_count: 500 },
          { id: 2, name: "Hades II", total_rating_count: 300 },
          { id: 3, name: "Hades III", total_rating_count: 100 },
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
    const body1 = await page1.json();
    assert.deepEqual(
      body1.results.map((g) => g.id),
      [1, 2]
    );
    assert.equal(body1.total, 3);
    assert.equal(body1.has_more, true);
    assert.equal(tokenCount, 2);
    assert.equal(igdbSearchCount, 2);

    // Same query hits edge cache without calling IGDB again
    const cachedHead = await worker.fetch(
      new Request("https://proxy.test/search?q=hades&limit=2&offset=0&sort=popular", {
        method: "HEAD",
      }),
      env
    );
    assert.equal(cachedHead.status, 200);
    assert.equal(await cachedHead.text(), "");
    assert.equal(igdbSearchCount, 2);

    // Page 2 slices the same fixed 100 pool deterministically
    const page2 = await worker.fetch(
      new Request("https://proxy.test/search?q=Hades&limit=2&offset=2&sort=popular"),
      env
    );
    const body2 = await page2.json();
    assert.deepEqual(
      body2.results.map((g) => g.id),
      [3]
    );
    assert.equal(body2.has_more, false);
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

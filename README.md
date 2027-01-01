# Cartridges IGDB Proxy

Lightweight, edge-cached Cloudflare Worker that proxies [IGDB v4](https://api-docs.igdb.com/) metadata for [Cartridges](https://github.com/AstridStarr/Cartridges) so users can browse and search games without creating Twitch developer credentials.

## Endpoints

| Endpoint | Purpose |
| :--- | :--- |
| `GET /home` | Discovery feed (`trending`, `top_rated`, `most_anticipated`). Supports `limit`, `nsfw=0\|1`. |
| `GET /search` | Main-game search with filters (`q`, `platforms`, `genres`, `year_from`, `year_to`, `min_rating`, `sort`, `limit`, `offset`, `nsfw`). |
| `GET /browse` | Paginated browsing by home `section` or by `platform`, `genre`, `company`, `sort`, `limit`, `offset`, `nsfw`. |
| `GET /game/:id` | Full game details, time-to-beat, screenshots, trailers, reverse-linked DLCs/expansions, series relations, and similar games. |

## Prerequisites

- A free [Cloudflare Workers](https://workers.cloudflare.com/) account
- [Node.js](https://nodejs.org/) 20+ and `npx wrangler`
- A Twitch Developer application ([dev.twitch.tv/console/apps](https://dev.twitch.tv/console/apps)) with a **Client ID** and **Client Secret**

## Self-Hosting & Deployment

1. **Clone the repository**

       git clone https://github.com/AstridStarr/cartridges-igdb-proxy.git
       cd cartridges-igdb-proxy

2. **Log in to Cloudflare**

       npx wrangler login

3. **Configure `wrangler.toml`**

   Copy `wrangler.example.toml` to `wrangler.toml` (or edit the existing `wrangler.toml`):

   - *(Recommended)* Create a KV namespace to share Twitch OAuth tokens across edge isolates:

         npx wrangler kv namespace create IGDB_KV

     Paste the returned `id` into `[[kv_namespaces]]` in `wrangler.toml`.
   - *(Optional)* Remove the `[[kv_namespaces]]` block if you prefer per-isolate in-memory token caching.
   - *(Optional)* For public instances, uncomment the `[[ratelimits]]` block in `wrangler.example.toml` to enable per-IP rate limiting.

4. **Set Twitch credentials as Worker secrets**

       npx wrangler secret put TWITCH_CLIENT_ID
       npx wrangler secret put TWITCH_CLIENT_SECRET

   *(Optional)* To restrict browser CORS access to a specific origin, also set `ALLOWED_ORIGIN`:

       npx wrangler secret put ALLOWED_ORIGIN

5. **Deploy**

       npm run deploy

## Local Development & Testing

Create a `.dev.vars` file (ignored by git) with your local credentials:

    TWITCH_CLIENT_ID=your_client_id
    TWITCH_CLIENT_SECRET=your_client_secret

Run the local dev server or unit test suite:

    npm run dev
    npm test

## Using Your Own Proxy with Cartridges

Open **Settings → Game data** in [Cartridges](https://github.com/AstridStarr/Cartridges), select **Custom proxy**, and paste your deployed `https://*.workers.dev` (or custom domain) URL—no app rebuild required.

## License

Licensed under the **GNU General Public License v3.0 or later (`GPL-3.0-or-later`)**. See [LICENSE](LICENSE).

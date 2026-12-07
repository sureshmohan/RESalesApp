# Property Sales History

Type an address, get the listing and sale history in a table. The RentCast key stays on the server; visitors need a shared password.

## Deploy on Vercel (free)

1. Create a free RentCast key at https://app.rentcast.io/app/api
2. Put this folder in a GitHub repo (standard SHA-1 format) or use `npx vercel` from this folder.
3. In Vercel: New Project, import the repo. No build settings needed.
4. Add a free Redis store: Project, Storage tab (or Marketplace), add Upstash Redis, connect it to this project. Vercel adds `KV_REST_API_URL` and `KV_REST_API_TOKEN` for you.
5. In Settings, Environment Variables, add:
   - `RENTCAST_API_KEY` = your RentCast key
   - `APP_PASSWORD` = a long passphrase you choose
   - `MONTHLY_LIMIT` = optional, defaults to 45 (RentCast free plan includes 50)
6. Redeploy (environment changes only apply to new deployments), open the site, enter the password once, and search.

## How the key and your quota are protected

- The browser only talks to `/api/lookup`. The RentCast key is read from an environment variable on the server and never sent to the page.
- Every request needs the `X-App-Password` header. Wrong password returns 401.
- Hard monthly cap: each fresh address search uses 2 RentCast requests. The count is kept in Redis and checked before RentCast is called. At `MONTHLY_LIMIT` the app stops calling RentCast and shows a limit message. RentCast has no cap setting of its own, so this is the cap.
- Repeat searches of the same address are cached for 24 hours in Redis and cost nothing.
- Each visitor IP is limited to 20 lookups an hour.
- If Redis is not connected, the app refuses to look anything up rather than run without a cap.

The cap counts by calendar month (UTC). RentCast bills from the day you activated the plan, so the two cycles may not line up exactly. The default of 45 leaves a small buffer.

## Notes

- The per-IP hourly limit is in memory and resets when the server restarts. The monthly cap and the cache are in Redis and do not.
- Local test: `npx vercel dev` with a `.env` file containing the two variables.

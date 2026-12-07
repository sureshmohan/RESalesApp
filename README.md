# Property Sales History

Type an address, get the listing and sale history in a table. The RentCast key stays on the server; visitors need a shared password.

## Deploy on Vercel (free)

1. Create a free RentCast key at https://app.rentcast.io/app/api
2. Put this folder in a GitHub repo (or use `npx vercel` from this folder).
3. In Vercel: New Project, import the repo. No build settings needed.
4. Project Settings, Environment Variables, add:
   - `RENTCAST_API_KEY` = your RentCast key
   - `APP_PASSWORD` = a long passphrase you choose
5. Deploy. Open the site, enter the password once, and search.

Changing an environment variable requires a redeploy.

## How the key is protected

- The browser only talks to `/api/lookup`. The RentCast key is read from an environment variable on the server and never sent to the page.
- Every request needs the `X-App-Password` header. Wrong password returns 401.
- Each visitor IP is limited to 20 lookups an hour, and repeat lookups of the same address within 24 hours are served from memory without using quota.
- In RentCast's dashboard you can also set a monthly spending cap or turn off overage so the free tier can never bill you.

## Notes

- The in-memory limit and cache reset when the server instance restarts. That is fine for a personal tool. For stricter limits, add Vercel KV or Upstash Redis.
- Local test: `npx vercel dev` with a `.env` file containing the two variables.

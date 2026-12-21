# Run statistics collector

A Cloudflare Worker (`worker.js`) with a D1 database (`schema.sql`) that receives one summary per run from the game
(`js/telemetry.js`). Free tier: 100,000 requests and 100,000 rows written a day, 5 GB stored — far more than the game needs.

Deployed at `https://mc-stats.midnight-cruise-1986.workers.dev` (the `ENDPOINT` in `js/telemetry.js`). With `ENDPOINT` empty, and always on localhost, the game sends nothing.

To deploy a change, run `npx wrangler deploy` from a copy of this folder named `midnight-cruise-1986` (wrangler can take the account's workers.dev subdomain from the folder name when it has to register one).

## Deploy from scratch (a new account)

1. Make a free account at <https://dash.cloudflare.com/sign-up>.
2. In this folder:

   ```sh
   npx wrangler login
   npx wrangler d1 create mc-stats            # prints a database_id: paste it into wrangler.toml
   npx wrangler d1 execute mc-stats --remote --file=schema.sql
   npx wrangler secret put EXPORT_TOKEN       # any long random string; needed to download the data
   npx wrangler deploy                        # prints the address, e.g. https://mc-stats.<you>.workers.dev
   ```

3. Put that address in `ENDPOINT` in `js/telemetry.js`, rebuild (`cd tools && node build.mjs`), publish.
   For itch.io, upload the new build there too.

## Get the data

```sh
curl -H "Authorization: Bearer $EXPORT_TOKEN" "https://mc-stats.<you>.workers.dev/v1/export?since=2027-01-01" > runs.ndjson
node tools/telemetry-report.mjs runs.ndjson
```

## Test

`node server/test.mjs` (the Worker against an in-memory SQLite), and the game side with `node tools/telemetry-test.mjs`.

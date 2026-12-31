# Cloudflare Workers hosting

The Worker shares link previews and crawler restrictions with the existing Pages function.
Static assets bypass the Worker; page requests run it before falling back to the Angular app.
The old Pages deployment remains independently deployable with `yarn deploy:pages`.

## Git-connected build in the new account

| Setting | Value |
| --- | --- |
| Repository | `nakamingos/mingo-mart` |
| Production branch | `development` |
| Project name | `mingo-mart` |
| Root directory | `marketplace` |
| Build command | `yarn build:workers` |
| Deploy command | `npx wrangler deploy` |
| Preview command | `npx wrangler preview` |
| Build environment variable | `NODE_VERSION=26` |

`wrangler.jsonc` targets the new account explicitly. The build script sets `BUILD_OUT_DIR`
itself, selects the mainnet configuration without rewriting the development file, and removes Pages-only routing files
from the Workers output. No new runtime secrets or storage bindings are needed.
`RELAY_URL` is an optional runtime override; previews and the mainnet app use
`https://relay.mingomart.net` by default. The server also accepts the previous
`https://relay.mingomart.nakamingos.io` hostname for existing clients.

## Verify before attaching the domain

Run `yarn test:worker`, `yarn build:workers`, and `yarn wrangler deploy --dry-run`.
Run `yarn dev:workers` to test the built site locally.

After Cloudflare deploys, test the provided `workers.dev` URL: home, collection and item deep
links, assets, `?og-preview`, and wallet connectivity. The production relay allows both this
Worker's address and `https://mingomart.net`, alongside the existing production origin.
Check the wallet provider's domain allowlist if wallet connections are rejected.

`mingomart.net` is the primary production custom domain; `mingomart.nakamingos.io` is an alias
on the same Worker in the new account. Both are managed by `routes` in `wrangler.jsonc`.
`www.mingomart.net` also connects to this Worker and redirects page requests to the primary
domain, preserving paths and query parameters. Static files remain available through assets.
The mainnet page's social tags and the relay's share-card/notification URLs
use this domain. Keep Porkbun's MX/TXT records and the old site until the cutover is verified.

## Indexer health monitor

`wrangler.monitor.jsonc` deploys a separate Worker with no public route. It runs once a minute
and compares Ethereum mainnet's head with the public Supabase checkpoint. It uses dRPC as a
backup if the primary RPC fails or reports a head older than the checkpoint. RPC failures log
the provider's role and a reason without exposing URLs or response bodies.

The monitor alerts after three consecutive checks report lag greater than ten blocks. It sends
a separate health check alert after ten minutes without a reliable comparison. The Durable
Object tracks the two incidents independently. It reports the health check restored when it
can compare heights again and reports the indexer caught up once an alerted lag falls within ten blocks.

Create a Discord webhook in the private alerts channel. Store its URL only in the Worker
secret `DISCORD_WEBHOOK_URL`. For a first deploy from `marketplace/`, put the URL in the
gitignored file `.env.indexer-monitor` as `DISCORD_WEBHOOK_URL=...`, restrict the file's
permissions, and run:

```bash
yarn wrangler deploy --config wrangler.monitor.jsonc --secrets-file .env.indexer-monitor
```

With a deployed Worker, use `yarn wrangler secret put DISCORD_WEBHOOK_URL --config wrangler.monitor.jsonc`
to rotate the secret through Wrangler's prompt. The optional `ETHEREUM_RPC_URL` secret overrides
the shared public Ethereum mainnet endpoint. The checkpoint uses the site's public Supabase key.
Use `yarn test:worker` to exercise alerts and recovery with mocked Discord delivery.

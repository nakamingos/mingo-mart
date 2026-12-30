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

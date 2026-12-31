# Running the relay on DigitalOcean

The relay is the indexer plus Redis, with Caddy in front of it for HTTPS. It serves
`https://relay.mingomart.net`, with `https://relay.mingomart.nakamingos.io` kept as a compatibility
alias. All three run with Docker Compose on one droplet,
which is DigitalOcean's name for a virtual server.

The mainnet Compose service takes a filesystem lock in the persistent `writer` volume and
claims network 1 in the database before starting its listeners. A second process sharing
that volume cannot take the filesystem lock. A replacement host with a different identity
cannot take the database claim. Keep the writer volume with the server across restarts.

For a host move, first stop and disable the old indexer. Move the writer volume with the
other server state, or have the database operator remove the old network 1 row from
`indexer_writer_claims` before starting the new host. Keep the old process stopped throughout
the handoff. If rolling back to a release that predates the guard, use the same host and
make sure no other indexer is running.

## 1. Create the droplet

In the DigitalOcean dashboard, go to **Create → Droplets** and choose:

- **Image:** Ubuntu 24.04 LTS.
- **Size:** Basic, Regular, 1 GB RAM ($6/mo) is enough. GitHub Actions builds the image, so the
  server only runs it. Step 3 still adds swap, for the rare build on the server itself.
- **Region:** anywhere near you. The relay talks mostly to Supabase and the RPC.
- **Authentication:** SSH key. Paste your public key (`cat ~/.ssh/id_ed25519.pub`). If you don't
  have one, create it with `ssh-keygen -t ed25519`.

Note the droplet's public IPv4 address.

## 2. Point the relay hostname at it

In Cloudflare, open **mingomart.net → DNS → Add record**:

- **Type:** A
- **Name:** `relay`
- **IPv4 address:** the droplet's IP
- **Proxy status:** DNS only (grey cloud)

Keep the existing `relay.mingomart` record in the `nakamingos.io` zone pointing to the same IP.
Both records use **DNS only** so Caddy serves HTTPS directly and manages its certificates.

## 3. Set up the server (once)

```bash
ssh root@<droplet-ip>

# Docker
curl -fsSL https://get.docker.com | sh

# Firewall: SSH and web only
ufw allow OpenSSH && ufw allow 80 && ufw allow 443 && ufw --force enable

# 2 GB swap (skip on a 2 GB droplet)
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile
echo '/swapfile none swap sw 0 0' >> /etc/fstab

# The code
git clone --branch development https://github.com/nakamingos/mingo-mart.git /opt/mingomart
```

## 4. Send the settings

On **your machine**, from the repo root:

```bash
python3 indexer/deploy/make-server-env.py
scp indexer/deploy/.env.server root@<droplet-ip>:/opt/mingomart/indexer/deploy/.env.server
```

`.env.server` holds the production database key, the RPC URLs and the bot tokens. It is
gitignored and stays only on your machine and the server. Rerun both commands whenever you change
your local `.env` or `.env.mainnet`.

## 5. Start it

This starts live indexing into the production database.

The image comes from GitHub Actions (see [Automatic deploys](#automatic-deploys)), so it must
have run at least once.

```bash
cd /opt/mingomart/indexer/deploy
./deploy.sh
docker compose logs -f indexer        # Ctrl-C stops following; the indexer keeps running
```

The indexer catches up from the last block in the
database at about a block a second. Live blocks come from the free public RPC. Older blocks,
which that RPC no longer keeps receipts for, come from `RPC_URL_BACKUP_L1`.

To check it from anywhere:

```bash
curl "https://relay.mingomart.net/socket.io/?EIO=4&transport=polling"
# → 0{"sid":...}
```

## Everyday commands

Run these from `/opt/mingomart/indexer/deploy`:

| What | Command |
| --- | --- |
| Deploy the current development release | `./deploy.sh` (requires a published image for the commit) |
| Restore a verified release | `./deploy.sh rollback` |
| Restart | `docker compose restart indexer` |
| Stop everything | `docker compose down` (keep the named volumes) |
| Logs | `docker compose logs -f --tail 200 indexer` |
| Status | `docker compose ps` |

Containers restart on their own after a crash or a reboot. Redis data and Caddy's certificates
are kept in Docker volumes when containers are recreated.

## Automatic deploys

Pushing to `development` deploys the relay when the push changes anything under `indexer/`. The
**Deploy indexer** workflow (`.github/workflows/deploy-indexer.yml`) does it in two steps:

1. It builds the image from `indexer/Dockerfile` and pushes it to
   `ghcr.io/nakamingos/mingomart-indexer`, tagged `latest` and with the commit hash.
2. It sends the commit and image digest to the server over SSH. Under a host lock, `deploy.sh`
   checks the image revision and stages the matching Compose and Caddy files. It checks required
   database endpoints and validates the Caddyfile before restarting the indexer.
3. The deploy succeeds when Caddy reloads, the mainnet checkpoint advances after the restart, and
   the public Socket.IO handshake succeeds. The host records the current and previous verified
   releases in `/var/lib/mingomart-deploy`.

Progress shows in the repo's **Actions** tab, which also has **Run workflow** for running it by
hand. Sales that happen during the restart aren't lost, because the indexer resumes from the last
block in the database.

### Failed deploy and rollback

Apply required database migrations before deploying code that uses them. The deploy checks the
API schema with the indexer's role. Migrations and historical replays run separately from the
deployment.

If the deploy fails after starting the replacement, inspect the Compose logs before choosing to
roll forward or run `./deploy.sh rollback` on the host. A rollback restores the last verified
release after a failed replacement, or the previous verified release after a successful deploy.
It runs the same release checks and keeps the shared Compose volumes and production database.
Check that the chosen image is compatible with the deployed schema before rolling back, then
reconcile any blocks processed during the rollback window if the older image wrote them differently.

### Mainnet reorg response

The L1 indexer checks the hashes of the last completed block and any pending block, including at
startup. For a one-block fork with a verified common parent, it can rewind a completed block
whose checkpoint proves it attempted no application database writes. It records which height
must be replayed before processing the child, so a temporary failure can be retried in order.
It can also discard a pending block that the running process can prove has attempted no writes.
Successful automatic recovery logs the affected height and continues indexing.

If the fork reaches further back, a write was attempted, or the proof is missing, the indexer
logs `L1 indexing halted` with the height and both hashes. Manual replays and vault syncs also
prevent automatic recovery at heights they could have affected. Existing checkpoints gain a
proof only as the updated indexer completes new blocks. A legacy checkpoint without a block hash
still starts with the ten-block overlap. Administrative replays are blocked during a mismatch.

1. Stop the indexer and save the checkpoint, logs, and affected database state. Compare the
   reported hashes and parent links against another RPC before deciding where the branches diverged.
2. Find the last common block and rehearse repair on an isolated database copy. Restore the
   affected indexed state to that block or reconcile the orphaned writes there. Include owner
   state, history, and any listing, auction, vault, or payment state touched by the orphaned
   blocks. Updating the checkpoint by itself leaves those effects behind.
3. After verifying the repair, set the checkpoint to the repaired height and its canonical hash,
   clear both pending fields, and restart the only live writer. Verify that the replacement
   blocks' events and derived state match the canonical branch. Keep unrelated marketplace
   changes intact when applying a scoped repair.

For paid blocks, identify the orphaned events by block hash. Reconcile their
`indexed_payment_fills` claims by network, venue, transaction hash, and log index before
replaying. A transaction can appear again on the replacement branch with the same transaction
hash. If its orphaned claim survives, the replay can leave out the payment. Restore the affected
listing rows, auction bids and settlement fields, and vault ownership from the last common block.
Compare both the replayed events and collection sales totals with a clean canonical replay.

A rollback to an image that predates checkpoint hashes can move the height without updating the
hash. Before restoring a guarded release, reconcile the interval and record a verified checkpoint.

Run the read-only fork report from the `indexer/` directory while L1 indexing is halted or stopped:

```bash
node --env-file=deploy/.env.server -r ts-node/register scripts/reorg-report.ts > reorg-report.json
```

Use an environment file for the database and Ethereum mainnet RPC you intend to inspect.
The report reads `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE`, and `RPC_URL_L1`. By default it scans
from up to 31 blocks before the saved hashes to up to 12 after them, bounded by the RPC head.
Use `--from-block` and `--to-block` to widen the scan up to 128 blocks. The range must contain
every saved checkpoint height that has a hash.

The JSON identifies orphaned events by their block hash and flags transactions found again on the
replacement chain within the scanned range. It includes the current ownership, listing, auction,
bid, vault, and payment-claim rows to review. A missing orphan block or unverifiable event hash is
reported as a coverage gap. Keep the indexer stopped while comparing the report against a clean
canonical replay.

Use `affectedItemHashes` when comparing a listing that the orphaned branch removed. There will be no
current listing row for a deleted listing. A clean replay is also needed to identify effects of
transactions that only appear on the replacement branch.

### Setup (once)

1. **Deploy key.** On your machine, create a key with no passphrase that is used only for this:

   ```bash
   ssh-keygen -t ed25519 -N '' -C mingomart-deploy -f /tmp/mingomart-deploy
   gh secret set DEPLOY_SSH_KEY --repo nakamingos/mingo-mart < /tmp/mingomart-deploy
   cat /tmp/mingomart-deploy.pub     # needed for the next step
   rm /tmp/mingomart-deploy
   ```

2. **Allow it on the server, for `deploy.sh` only.** On the server, add this line to
   `/root/.ssh/authorized_keys`, with the `.pub` contents at the end:

   ```
   command="/opt/mingomart/indexer/deploy/deploy.sh",restrict ssh-ed25519 AAAA... mingomart-deploy
   ```

   `restrict` blocks a terminal and port forwarding. `command=` runs `deploy.sh` whatever the
   connection asks for, so the key can't open a shell.

3. **Make the image public, after the first build.** GitHub creates the package as private, and
   the server pulls it without logging in. In the **nakamingos** organization, open
   **Packages → mingomart-indexer → Package settings → Change visibility → Public**. The image
   holds the same code as this public repo. `.env` files are never in it, because settings come
   from `.env.server` when it runs. Then use **Re-run failed jobs** on that first run.

If the server's host key ever changes (for example on a new droplet), update the `known_hosts`
line in the workflow. It must match `ssh-keyscan -t ed25519 relay.mingomart.nakamingos.io`.

If GitHub Actions is unavailable, an operator can restore a previously verified release with
`./deploy.sh rollback`.

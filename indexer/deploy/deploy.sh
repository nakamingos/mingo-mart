#!/usr/bin/env bash
set -euo pipefail

# The SSH key is restricted to this script. Treat SSH_ORIGINAL_COMMAND as data.
# Keep the script in functions so a pull can safely replace the file on disk.
main() {
  local repo state image revision digest release current previous first height socket
  repo="$(git -C "$(dirname "$(readlink -f "$0")")" rev-parse --show-toplevel)"
  state=/var/lib/mingomart-deploy
  image=ghcr.io/nakamingos/mingomart-indexer
  local rollback=false
  local -a compose

  install -d -m 700 "$state/releases"
  exec 9>"$state/lock"
  flock -w 300 9
  current=
  previous=
  if [[ -f "$state/releases.tsv" ]]; then
    { IFS= read -r current; IFS= read -r previous; } < "$state/releases.tsv"
  fi

  if [[ -v SSH_ORIGINAL_COMMAND ]]; then
    if [[ ! "$SSH_ORIGINAL_COMMAND" =~ ^deploy\ ([0-9a-f]{40})\ (sha256:[0-9a-f]{64})$ ]]; then
      echo 'Expected deploy followed by a commit and image digest.' >&2
      return 1
    fi
    revision="${BASH_REMATCH[1]}"
    digest="${BASH_REMATCH[2]}"
  elif [[ "${1:-}" == rollback && $# == 1 ]]; then
    rollback=true
    local target="$previous"
    if [[ -f "$state/attempt" ]]; then target="$current"; fi
    if [[ ! "$target" =~ ^([0-9a-f]{40})\ (sha256:[0-9a-f]{64})$ ]]; then
      echo 'There is no verified release to roll back to.' >&2
      return 1
    fi
    revision="${BASH_REMATCH[1]}"
    digest="${BASH_REMATCH[2]}"
  elif (( $# == 0 )); then
    git -C "$repo" pull --ff-only --quiet origin development
    revision="$(git -C "$repo" rev-parse HEAD)"
    docker pull "$image:$revision"
    digest="$(docker image inspect --format '{{index .RepoDigests 0}}' "$image:$revision")"
    digest="${digest##*@}"
  else
    echo 'Usage: deploy.sh [rollback]' >&2
    return 1
  fi

  if [[ ! "$digest" =~ ^sha256:[0-9a-f]{64}$ ]]; then
    echo 'Invalid image digest.' >&2
    return 1
  fi
  if ! $rollback; then
    git -C "$repo" pull --ff-only --quiet origin development
    git -C "$repo" merge-base --is-ancestor "$revision" HEAD
  fi

  export INDEXER_IMAGE="$image@$digest"
  docker pull "$INDEXER_IMAGE"
  if [[ "$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$INDEXER_IMAGE")" != "$revision" ]]; then
    echo 'Image revision does not match the requested configuration.' >&2
    return 1
  fi

  release="$state/releases/$revision/indexer/deploy"
  mkdir -p "$state/releases/$revision"
  git -C "$repo" archive "$revision" indexer/deploy/docker-compose.yml indexer/deploy/Caddyfile indexer/deploy/check-release.mjs |
    tar -xf - -C "$state/releases/$revision"
  ln -sfn "$repo/indexer/deploy/.env.server" "$release/.env.server"
  # Preserve the existing Compose project and its Redis, failure log and certificate volumes.
  compose=(docker compose --project-name deploy --file "$release/docker-compose.yml")
  "${compose[@]}" config --quiet
  "${compose[@]}" run --rm -T --no-deps indexer node --input-type=module - schema < "$release/check-release.mjs"
  first="$("${compose[@]}" run --rm -T --no-deps indexer node --input-type=module - checkpoint < "$release/check-release.mjs")"
  [[ "$first" =~ ^[0-9]+$ ]]
  "${compose[@]}" run --rm -T --no-deps caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile

  printf '%s %s\n' "$revision" "$digest" > "$state/attempt"
  "${compose[@]}" up -d
  "${compose[@]}" exec -T caddy caddy reload --config - --adapter caddyfile < "$release/Caddyfile"

  # Sample again inside the new container. Progress must occur after it has started.
  local deadline=$((SECONDS + 180))
  local baseline=
  while (( SECONDS < deadline )); do
    if height="$("${compose[@]}" exec -T indexer node --input-type=module - checkpoint < "$release/check-release.mjs")" &&
      [[ "$height" =~ ^[0-9]+$ ]]; then
      if [[ -z "$baseline" ]]; then
        baseline=$(( height > first ? height : first ))
      elif (( height > baseline )) &&
        socket="$(curl -fsS --max-time 5 'https://relay.mingomart.net/socket.io/?EIO=4&transport=polling')" &&
        [[ "$socket" == '0{"sid":'* ]]; then
        local verified="$revision $digest"
        if [[ "$verified" != "$current" ]]; then previous="$current"; fi
        printf '%s\n%s\n' "$verified" "$previous" > "$state/releases.tsv.tmp"
        mv "$state/releases.tsv.tmp" "$state/releases.tsv"
        rm -f "$state/attempt"
        echo "Mainnet checkpoint advanced from $baseline to $height; relay handshake passed."
        echo "Verified indexer release $verified"
        return
      fi
    fi
    sleep 5
  done

  echo 'Deployment did not verify indexer progress and the public relay handshake.' >&2
  echo 'Inspect the indexer logs. To restore the last verified release, run deploy.sh rollback on the host.' >&2
  return 1
}

main "$@"
exit

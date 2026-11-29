#!/bin/sh
# The block-owner lane for deploy/nf-deploy.sh (compose/nf-live-blockowner.yml: the neoforge export, its shard and the responder).
# The script sources this file after it sets ROOT, PROJECT and PORT, and calls its die, say and dc. Sourcing runs nothing: it
# defines the lane's paths, its flag and its functions. NF_BLOCKOWNER (default off): on adds the overlay; unset or off adds
# nothing; any other value refuses (plan and up run the check; status and logs read only the switch). The overlay turns on the
# WHOLE export (owner-approved 2026-11-28), not only the block-owner responder.
BLOCKOWNER_FILE=$ROOT/compose/nf-live-blockowner.yml
BLOCKOWNER=0

check_blockowner_switch() {
  case ${NF_BLOCKOWNER-off} in
    off) BLOCKOWNER=0 ;;
    on) BLOCKOWNER=1 ;;
    *) die "NF_BLOCKOWNER must be on or off (default off); refusing" ;;
  esac
}

# On: the overlay exists. Runs before any docker call (from gates). Off returns at once.
check_blockowner_inputs() {
  check_blockowner_switch
  [ "$BLOCKOWNER" = 1 ] || return 0
  [ -f "$BLOCKOWNER_FILE" ] || die "overlay $BLOCKOWNER_FILE is missing; refusing"
  say "block-owner lane on: the neoforge export is turned on (the whole export: server_tps, damage, death and sleep events to the nf shard's NATS) and the block-owner responder runs"
}

# Off (unset or off): refuses when a neoforge container of this project already has GELDAR_NEOFORGE_BLOCKOWNER=true in its
# environment, because a neoforge recreate without the overlay would turn the export off. Rows come from the project and
# service labels (as check_human_orphan does); the environment is read with docker inspect. A docker failure refuses.
check_blockowner_orphan() {
  if [ "$BLOCKOWNER" = 1 ]; then return 0; fi
  ids=$(docker ps -a --filter "label=com.docker.compose.project=$PROJECT" \
    --filter "label=com.docker.compose.service=neoforge" --format '{{.ID}}') ||
    die "cannot list the $PROJECT containers (block-owner check); refusing"
  for id in $ids; do
    env=$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$id") ||
      die "cannot inspect the neoforge container $id (block-owner check); refusing"
    if printf '%s\n' "$env" | grep -qx 'GELDAR_NEOFORGE_BLOCKOWNER=true'; then
      die "the neoforge container in $PROJECT runs with the block-owner overlay (GELDAR_NEOFORGE_BLOCKOWNER=true) but NF_BLOCKOWNER is off or unset; a neoforge recreate would turn the export off; refusing. Set NF_BLOCKOWNER=on (keeps it), with the same NF_MOD_JAR_HOST and NF_MOD_SHA256"
    fi
  done
}

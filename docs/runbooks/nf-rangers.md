---
title: The Turbo rangers lane on geldar-nf
type: how-to
audience: operators
status: draft
last_verified: 2026-11-28 against the phase1/nf-rangers branch (before merge)
companions: [README.md, nf-live-project.md, nats-auth-inplace.md, skins.md, retire-an-agent.md]
sources: [compose/nf-live.yml, compose/nf-live-rangers.yml, deploy/nf-deploy.sh, deploy/nf-rangers-lib.sh, deploy/nats-auth-nf.ps1, shards/nf-mind.yaml, docs/analysis/neoforge/turbo-rangers-packets.md, docs/runbooks/nats-auth-inplace.md, docs/runbooks/skins.md, tools/players-cli/src/cli.ts]
---

# The Turbo rangers lane on geldar-nf

This runbook brings the five Turbo rangers (ranger-yellow, ranger-green, ranger-blue, ranger-red, ranger-pink) and their door,
geldar-mcp, onto the NeoForge shard project geldar-nf on the node. It is the node half of packets P2 to P5 in
`docs/analysis/neoforge/turbo-rangers-packets.md`. Read [nf-live-project.md](nf-live-project.md) first for the project itself.

**Run one step at a time, through the coordinator geldar-69.** Each step below needs an owner "go" recorded by geldar-69
before you start it. Stop at the first step that does not produce its expected output, do its rollback if it says one, and tell
geldar-69. Never run two steps at once, and never skip ahead.

## Order of the whole lane

Run the steps in this order, each one only after its owner "go" and the previous step's expected output:

1. N0, N1, N1b, N1a, N3a (seven-file copy and images), N2, N3b, N3c (node environment values), N4, N5, N6, N7
2. The Caddy runbook [nf-mcp-caddy.md](nf-mcp-caddy.md): one board-proxy restart, with DNS in place and the owner's approval
3. Held packet 4: hand the ids and tokens to scriptorium, once kit 0.3.0 and the Mind-host CPU measurement are in. The MCP URL
   form is `https://mcp.neoforge.<domain>/p/<life-dash-id>`

## Rules for every step

- The ops account is uid 1001. Export `NF_SERVICE_UID=1001` and `NF_SECRETS_DIR=<node secrets-nf directory>` in the shell first.
  Run commands from the node tree (`<node tree>`), the directory that holds `compose/`.
- Use `DEPLOY_DRY_RUN=1` first wherever the script supports it.
- Run the deploy script as `bash deploy/nf-deploy.sh ...`, never `sh deploy/nf-deploy.sh`: on the node `sh` is dash, and dash
  fails on the script's `pipefail`. Every command below uses `bash`.
- Never print the contents of a secret file. Use `test -s`, `stat -c '%a %U'`, or `sha256sum` to check a file.
- Never run `docker compose down`, anything with `--volumes`, or any recreate that names `neoforge`, `postgres` or `nats`.
  Never use a pattern kill (`pkill`, `killall`).
- A repo change does not reach the node by itself. The node tree is updated file by file: the seven files of N3a are copied by hand
  over the approved channel, and the Colo CD refreshes only the non-compose, non-caddy files (N3b checks P1 in `golem/`).
- Every `plan`, `up`, `rangers-admin` and `probe` command carries the same `NF_HUMAN`, `NF_TELEMETRY` and `NF_EXTRA_MODS` as the
  live run. Take the values from the live run (`NF_TELEMETRY` and `NF_EXTRA_MODS` from the ops env file, `NF_HUMAN` from the shell;
  never print the file). The `<same as the live run>` placeholders are not shell syntax: replace each with the live value. Omitting
  one changes the render: compose recreates `neoforge`, and `check_human_orphan` refuses while a human container exists.
- Use `<nf nats container>`, `<nf velocity container>`, `<nf postgres container>` and `<ranger container>` for the container
  names; read the real names with `docker ps` in N0.

## N0. Preflight (read only)

```sh
docker ps --filter label=com.docker.compose.project=geldar-nf --format '{{.Names}} {{.Status}}'
free -m
ss -ltn | grep 46788
```

Expected: the six base services (nats, postgres, eventsink, neoforge, velocity, velocity-human) show `Up ... (healthy)`.
`free -m` shows `available` above 30000 MiB. `ss` prints nothing.

Rollback: none (read only). If a base service is not healthy, stop and tell geldar-69.

### N0 (continued). Where the shell values come from (read only)

`NF_HUMAN`, `NF_HUMAN_BIND`, `NF_HUMAN_PORT`, `NF_TELEMETRY` and `NF_EXTRA_MODS` are shell exports at bring-up. They are not
committed ([nf-live-project.md](nf-live-project.md) section 10.2). The source of truth for the running project is the containers.
The two commands below print only whether the human binding is loopback, its port, and overlay file names. No address goes into
the repo or the step log.

```sh
docker inspect -f '{{range $p, $b := .NetworkSettings.Ports}}{{range $b}}{{.HostIp}} {{.HostPort}}{{"\n"}}{{end}}{{end}}' <nf velocity-human container> | awk 'NF==2 { print (($1=="127.0.0.1") ? "loopback" : "NOT loopback"), "port", $2 }'
docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' <nf neoforge container> | tr ',' '\n' | xargs -n1 basename
```

Expected: one `loopback` or `NOT loopback` line with a port, and the overlay names the live project was brought up with (for
example `nf-live.yml`, `nf-live-rangers.yml`). Map them to the shell values:

- `nf-live-human.yml` listed: `NF_HUMAN=on`. Set `NF_HUMAN_BIND` and `NF_HUMAN_PORT` from the first command (the address stays in
  the shell). No such line: `NF_HUMAN` is unset or `off`.
- `nf-live-telemetry.yml` listed: `NF_TELEMETRY=on`.
- `nf-live-mod-<name>.yml` listed: `NF_EXTRA_MODS` names that mod overlay. The exact value form is UNVERIFIED: read how
  `deploy/nf-deploy.sh` parses `NF_EXTRA_MODS` before you set it.

If a listed overlay and the shell value disagree, stop and tell geldar-69. `<nf neoforge container>` and `<nf velocity-human container>`
are the names from `docker ps` in N0.

## N1. NATS users, in place (no restart)

N1 adds two users, `ranger` and `mcp`, to the live `nats-auth.conf` and sends it a SIGHUP. It does not regenerate anything. The
new conf is the node's live file plus only those two user lines and their permission lines. Every existing user line and every
existing password stays byte-identical. The reload is the in-place path the Colo NATS conf uses ([nats-auth-inplace.md](nats-auth-inplace.md),
the in-place section). It is **not** `refresh-secrets`: that verb recreates neoforge too, which restarts the world, and it needs
geldar-69's say first. Do not use it for N1.

The two user lines are the generator's output for `ranger` and `mcp` in `deploy/nats-auth-nf.ps1` on main (`Get-NfNatsUsers`,
the `$broadDeny` list, and the `mcp` and `ranger` entries, with `$s` = `nf`). They are copied from it, not retyped. If the
generator changes, re-copy them. The password field is the placeholder `@PASSWORD@`, filled from the password file at write
time; no password is printed.

**Re-measure the node right before N1.** The numbers are from this moment, not from the plan.

```sh
docker stats --no-stream
free -m
```

Expected: `free -m` `available` above 30000 MiB, with the project's six services at their normal CPU. Record both outputs in the
step log. If available memory is below 30000 MiB, stop and tell geldar-69: the rangers add five Bodies and one door on this node.
The CPU floor is owner-set and not in this runbook; geldar-69 gives it with the go.

**Variables and the secrets directory (read only).** The ops account is uid 1001 (see "Rules for every step"), and the compose
services run as `NF_SERVICE_UID` (`compose/nf-live-rangers.yml`), so the secret files must be owned by that uid.

```sh
export NF_SECRETS_DIR=<node secrets-nf directory>
export NF_SERVICE_UID=1001
export STAGE="$HOME/nats-stage-rangers"
umask 077
mkdir -p "$STAGE"
stat -c '%a %u:%g %U %n' "$NF_SECRETS_DIR" "$NF_SECRETS_DIR/nats-auth.conf" "$NF_SECRETS_DIR/nats-neoforge.txt"
```

Expected: the directory is `700` and the live conf `600`, both owned by the ops account. The sibling `nats-neoforge.txt` is
`600 1001:1001` (UNVERIFIED on the node: this is the check). The new password files must match the sibling's owner and mode. If the
sibling is owned by another uid, stop and tell geldar-69 before you create anything.

1. Create the four new password files on the node, only if missing. The value is never printed. The ops account is uid 1001, so
   the files are created with the service owner; the `stat` in step 2 is the check.
   ```sh
   umask 077
   for f in nats-ranger.txt nats-mcp.txt postgres-mcp.txt mcp-token-pepper.txt; do
     if test -s "$NF_SECRETS_DIR/$f"; then echo "kept $f"; else
       printf '%s' "$(openssl rand -hex 32)" > "$NF_SECRETS_DIR/$f" && echo "created $f"
     fi
   done
   stat -c '%a %u:%g %n' "$NF_SECRETS_DIR"/nats-ranger.txt "$NF_SECRETS_DIR"/nats-mcp.txt "$NF_SECRETS_DIR"/postgres-mcp.txt "$NF_SECRETS_DIR"/mcp-token-pepper.txt
   ```
   Expected: one `created <name>` or `kept <name>` per file, and `600 1001:1001` for each `stat` line (a `test -s` failure on an
   empty file recreates it, as the generator does). If a `stat` line shows another owner, stop; the owner is fixed by the account
   that owns the directory, not in this runbook.

   Rollback: `rm` only the files this step printed as `created`. Do it before N2 starts.

2. Stage a copy of the live conf outside the live path (the live file is not touched):
   ```sh
   cp -p "$NF_SECRETS_DIR/nats-auth.conf" "$STAGE/nats-auth.live.conf"
   sha256sum "$NF_SECRETS_DIR/nats-auth.conf" "$STAGE/nats-auth.live.conf"
   ```
   Expected: the two hashes are equal.

3. Write the two user-line templates. The heredocs are quoted, so `$` is not expanded:
   ```sh
   cat > "$STAGE/ranger.tpl" <<'EOF'
         { user: "ranger", password: "@PASSWORD@", permissions: { publish: { allow: ["geldar.nf.>", "$JS.API.>", "$JS.ACK.>", "_INBOX.>", "$KV.geldar-life-registry.>", "$KV.geldar-checkpoints.>", "$KV.geldar-body-generation.>", "$KV.geldar-skins.>", "$KV.geldar-plans.>", "$KV.geldar-seen.>"], deny: ["geldar.nf.kino.>", "geldar.nf.blockowner.changed", "geldar.nf.ctl.body.>", "geldar.nf.helper.body.>", "geldar.nf.state.*.level", "geldar.nf.body.*.hearing", "geldar.nf.provenance.>", "geldar.nf.life.>", "geldar.nf.maintenance", "geldar.nf.dlq", "$JS.API.STREAM.DELETE.>", "$JS.API.STREAM.PURGE.>", "$JS.API.CONSUMER.DELETE.>"] }, subscribe: { allow: ["geldar.nf.body.>", "geldar.nf.blockowner.changed", "geldar.nf.state.*.level", "geldar.nf.provenance.>", "_INBOX.>"], deny: ["_INBOX.human.>"] }, allow_responses: true } }
   EOF
   cat > "$STAGE/mcp.tpl" <<'EOF'
         { user: "mcp", password: "@PASSWORD@", permissions: { publish: { allow: ["geldar.nf.sovereign_call", "geldar.nf.body.>", "$KV.geldar-presence.>", "$JS.API.>", "$JS.ACK.>", "_INBOX.>"], deny: ["geldar.nf.body.*.hearing", "geldar.nf.maintenance", "geldar.nf.dlq", "$JS.API.STREAM.DELETE.>", "$JS.API.STREAM.PURGE.>", "$JS.API.CONSUMER.DELETE.>"] }, subscribe: { allow: ["_INBOX.>"], deny: ["_INBOX.human.>"] }, allow_responses: true } }
   EOF
   ```
   Expected: no output. The deny lists are the `$broadDeny` list (generator line 44) plus the mcp and ranger PubDeny and SubDeny
   entries (lines 75 and 79-80). The indent is six spaces, as in the live file.

4. Fill each password from its file. `awk` reads the file, so the value never reaches a command line or the terminal:
   ```sh
   awk -v pf="$NF_SECRETS_DIR/nats-ranger.txt" 'BEGIN { if ((getline p < pf) <= 0 || p == "") exit 1; close(pf) } { gsub(/@PASSWORD@/, p); print }' "$STAGE/ranger.tpl" > "$STAGE/ranger.line"
   awk -v pf="$NF_SECRETS_DIR/nats-mcp.txt" 'BEGIN { if ((getline p < pf) <= 0 || p == "") exit 1; close(pf) } { gsub(/@PASSWORD@/, p); print }' "$STAGE/mcp.tpl" > "$STAGE/mcp.line"
   grep -c '@PASSWORD@' "$STAGE/ranger.line" "$STAGE/mcp.line"
   ```
   Expected: `0` for each file. A non-zero exit from either awk, or a placeholder left behind, means STOP: the password file is
   empty or unreadable.

5. Build the new conf. The anchor is the users list: the one line `    ]` that closes it, and the user line directly above it
   (the last user). `awk` counts the anchor, so a missing or doubled anchor stops the step. The last user line gains a comma, which
   the array needs, and the two new lines follow it; nothing else changes:
   ```sh
   grep -c -E '\{ user: "(ranger|mcp)"' "$STAGE/nats-auth.live.conf"
   awk -v R="$STAGE/ranger.line" -v M="$STAGE/mcp.line" '
   { l[NR] = $0 }
   END {
     c = 0; n = 0
     for (i = 1; i <= NR; i++) if (l[i] == "    ]") { n++; c = i }
     if (n != 1 || c < 2) { print "STOP: users close line missing or ambiguous" > "/dev/stderr"; exit 1 }
     if (l[c-1] !~ /allow_responses: true } }$/) { print "STOP: the line above ] is not a user line" > "/dev/stderr"; exit 1 }
     for (i = 1; i < c - 1; i++) print l[i]
     print l[c-1] ","
     while ((getline x < R) > 0) print x ","
     close(R)
     while ((getline x < M) > 0) print x
     close(M)
     for (i = c; i <= NR; i++) print l[i]
   }' "$STAGE/nats-auth.live.conf" > "$STAGE/nats-auth.new.conf" || { echo "STOP: anchor check failed"; false; }
   ```
   Expected: the first `grep -c` prints `0` (neither user exists yet; a non-zero count means STOP, the users are already in the
   conf). The awk prints nothing and writes `nats-auth.new.conf`.

6. Validate the new conf with the project's pinned NATS image, read only, no network, the conf mounted read only. The live
   container is not used:
   ```sh
   docker run --rm --pull never --network none --read-only --entrypoint nats-server -v "$STAGE/nats-auth.new.conf:/etc/nats/nats-auth.conf:ro" nats:2.15.1-alpine@sha256:7ae34c25dfd6fe2e01c6483eabef20d796690fdcac6c4d94ca780a6cf9877fde -t -c /etc/nats/nats-auth.conf
   ```
   Expected: exit 0 and a line saying the configuration is valid (the wording is UNVERIFIED). Any error: STOP.
   **This validation is the gate.** Steps 7 to 9 do not run unless this step exits 0, and the comma in step 5 is accepted or
   rejected here, not by the diff.

7. Redacted diff. Passwords are masked, and the diff must show only the expected change, or STOP:
   ```sh
   diff <(sed -E 's/password: "[^"]*"/password: "<redacted>"/' "$STAGE/nats-auth.live.conf") <(sed -E 's/password: "[^"]*"/password: "<redacted>"/' "$STAGE/nats-auth.new.conf")
   grep '^ *http:' "$NF_SECRETS_DIR/nats-auth.conf" "$STAGE/nats-auth.new.conf"
   ```
   Expected: the diff has one `<` line (the old last user line) and three `>` lines: that same line with a trailing comma, then the
   `ranger` line, then the `mcp` line. Nothing else, no other hunk. The two `http:` lines are equal. Any other difference: STOP.
   (The comma on the old last line is the one change to an existing line. The generator `deploy/nats-auth-nf.ps1` joins the user
   entries with `,` and no trailing comma, so its users array has a comma between entries; the appended entry needs the same.
   Whether NATS accepts that comma is UNVERIFIED until step 6 passes.)

8. Backup the live conf with a timestamp (the rollback uses it). Record its inode before the write in step 9:
   ```sh
   BAK="$NF_SECRETS_DIR/nats-auth.conf.bak-$(date -u +%Y%m%dT%H%M%SZ)"
   cp -p "$NF_SECRETS_DIR/nats-auth.conf" "$BAK" && cmp "$NF_SECRETS_DIR/nats-auth.conf" "$BAK" && stat -c '%a %i %n' "$BAK" "$NF_SECRETS_DIR/nats-auth.conf"
   ```
   Expected: `cmp` is silent; the backup is `600`; the live conf's inode number is the one you record.

9. Write the new conf in place. The container bind-mounts this one file, so the write must keep its inode:
   ```sh
   cat "$STAGE/nats-auth.new.conf" > "$NF_SECRETS_DIR/nats-auth.conf"
   sha256sum "$NF_SECRETS_DIR/nats-auth.conf" "$STAGE/nats-auth.new.conf"
   stat -c '%a %u %i %n' "$NF_SECRETS_DIR/nats-auth.conf"
   ```
   Expected: the two hashes are equal, mode `600`, and the inode is the one recorded in step 8. `mv` would put a new inode on the
   path, and the container would keep reading the old file. `cp` only keeps the inode while the destination exists and is not
   replaced; `cat >` is the form that writes the same inode and leaves mode and owner alone.

10. Reload with SIGHUP (not a restart). Read the NATS and service state before and after (step 11).
   ```sh
   docker kill --signal=HUP <nf nats container>
   docker logs --since 2m <nf nats container> 2>&1 | tail -n 20
   ```
   Expected (the log wording is UNVERIFIED on nf): a line with `Reloaded server configuration` and a line with
   `Reloaded: authorization users`, and no `[ERR]` line.

11. Connection counts and uptime, before step 9 and after step 10. The count must be unchanged; a service restart is a STOP.
   ```sh
   docker exec <nf nats container> wget -qO- http://127.0.0.1:8222/connz | grep -o '"num_connections": *[0-9]*'
   docker ps --filter label=com.docker.compose.project=geldar-nf --format '{{.Names}} {{.Status}}'
   ```
   Expected: the same `num_connections` before and after (UNVERIFIED: the image has `wget`; the repo has no other read-only
   `/connz` check). `velocity`, `neoforge` and `eventsink` keep their uptime. A count that moves by one or two as clients
   reconnect is not a STOP on its own; say so in the log.

12. Per-role allow and deny checks. The repo has no verified check command for these, so this step is UNVERIFIED on the node. Use
   the nats CLI or the node's admin helper from a one-shot client on the nf network with the password file mounted read only.
   Never put a password on a command line. If neither tool can read a password file, STOP and report.
   - `ranger` connects, publishes `geldar.nf.body.ag_turboyelo_01.snapshot` (allowed), and is refused `geldar.nf.maintenance` (denied).
   - `mcp` connects, publishes `geldar.nf.sovereign_call` (allowed), and is refused `geldar.nf.body.ag_turboyelo_01.hearing` and
     `geldar.nf.maintenance` (denied), and is refused a subscribe to `_INBOX.human.x`.
   - Expected for a refusal: a permissions violation reported by the client (the wording is UNVERIFIED). The denied subject must
     not be delivered to any other client.

**Rollback.** Put the backup back in place, the same way, and reload. Then run the step 11 and step 12 checks again; the `ranger` and
`mcp` users are then expected to be refused, and the existing users must still connect:
```sh
cat "$BAK" > "$NF_SECRETS_DIR/nats-auth.conf"
sha256sum "$NF_SECRETS_DIR/nats-auth.conf" "$BAK"
docker kill --signal=HUP <nf nats container>
```
The four new password files may stay; the extra users are harmless unused. If the reload fails and the conf will not load,
roll back and tell geldar-69; the fallback is a restart path that recreates neoforge and needs a notice and an owner go.

## N1b. KV buckets `geldar-presence` and `geldar-skins` (read only first)

The Bodies watch `geldar-presence`, and the skins step writes `geldar-skins`. `geldar-presence` is created by geldar-mcp itself at its start (`threshold/mcp/src/presence.ts` ~59-63, called from `main.ts` ~376), with default options. The mcp NATS user holds `$JS.API.>` and `$KV.geldar-presence.>`; the ranger user may read and watch the bucket but cannot write it. No admin verb creates it. The only admin bucket verb is `ensure-skins-bucket` (`tools/admin/admin.sh`, which runs
`golem/src/ensure-skins-bucket.ts`). Read first, and create nothing until the read shows a gap:

```sh
docker exec <nf nats container> wget -qO- 'http://127.0.0.1:8222/jsz?streams=1' | grep -o 'KV_geldar-[a-z-]*'
```

Expected: the names of the existing KV streams. `KV_geldar-life-registry` and `KV_geldar-skins` must both be listed (they are on nf). If `KV_geldar-skins` is missing, and only then, run the admin verb one-shot (the
`rangers-admin` entrypoint accepting `ensure-skins-bucket` is UNVERIFIED; if it does not, STOP and tell geldar-69). `KV_geldar-presence` may be absent here: that is EXPECTED before N4 and is not a stop condition. It must be listed after the MCP is healthy (checked in N4):

```sh
NF_TOKENS_DIR=/etc/geldar/tokens-nf NF_HUMAN=<same as the live run> NF_TELEMETRY=<same as the live run> NF_EXTRA_MODS=<same as the live run> docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-rangers.yml --profile admin run --rm --no-deps rangers-admin ensure-skins-bucket
```

Expected: a one-line OK, then the same read again showing the bucket. **Rollback.** None needed: an empty bucket holds no world data.
Deleting a bucket is a stream delete, which the `mcp` user is denied.

## N1a. Tokens directory (before N2)

The `rangers-admin` one-shot mounts a host directory for token files (`compose/nf-live-rangers.yml`, `create_host_path: false`).
Compose never creates it, so the run fails until it exists. Create it outside the checkout, mode 0700, owned by the service uid,
the same way as the skins directory in [skins.md](skins.md) (`sudo` is needed because `/etc/geldar` is root-owned):

```sh
sudo install -d -m 0700 -o "$NF_SERVICE_UID" -g "$NF_SERVICE_UID" /etc/geldar/tokens-nf
export NF_TOKENS_DIR=/etc/geldar/tokens-nf
stat -c '%a %u %n' "$NF_TOKENS_DIR"
```

Expected: `700 1001 /etc/geldar/tokens-nf` (the uid is `NF_SERVICE_UID`). `N2` to `N5` pass `NF_TOKENS_DIR` to each `rangers-admin` run.

**Rollback.** `sudo rmdir /etc/geldar/tokens-nf` (it refuses while the directory holds files, which is correct), then `unset NF_TOKENS_DIR`.

## N2. Database (additive)

Needs the admin image `geldar-admin:nf-live` from N3a, which runs before N2 in the order above. If the image is not built, stop and run N3a first. Take a `pg_dump` of `geldar_nf` through an owner-approved path first:
that dump is the real rollback.

```sh
NF_TOKENS_DIR=/etc/geldar/tokens-nf NF_HUMAN=<same as the live run> NF_TELEMETRY=<same as the live run> NF_EXTRA_MODS=<same as the live run> docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-rangers.yml --profile admin run --rm --no-deps rangers-admin migrate --dry-run
```

Expected: the dry run lists five pending files, `0031`, `0053`, `0057`, `0067` and `0068`, all additive. Stop if it lists any other
file. Read only, before the apply: the database already holds the `mcp_*` tables (empty), and the roles exist. Only `geldar` can log in;
`geldar_mcp` is NOLOGIN until the second command below sets its password:

```sh
docker exec <nf postgres container> psql -U geldar -d geldar_nf -Atc "select tablename from pg_tables where tablename like 'mcp_%' order by 1; select rolname, rolcanlogin from pg_roles where rolname in ('geldar','geldar_mcp') order by 1"
```

Expected: the `mcp_*` names (no rows, or empty tables), then `geldar|t` and `geldar_mcp|f`. Then apply without `--dry-run`:

```sh
NF_TOKENS_DIR=/etc/geldar/tokens-nf NF_HUMAN=<same as the live run> NF_TELEMETRY=<same as the live run> NF_EXTRA_MODS=<same as the live run> docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-rangers.yml --profile admin run --rm --no-deps rangers-admin migrate
NF_TOKENS_DIR=/etc/geldar/tokens-nf NF_HUMAN=<same as the live run> NF_TELEMETRY=<same as the live run> NF_EXTRA_MODS=<same as the live run> docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-rangers.yml --profile admin run --rm --no-deps rangers-admin migrate --set-role-password geldar_mcp --password-file /run/secrets/postgres-mcp.txt
```

Expected: a one-line OK for the second command, and no password printed. Verify read only:

```sh
docker exec <nf postgres container> psql -U geldar -d geldar_nf -Atc "select max(version) from schema_migrations; select rolcanlogin from pg_roles where rolname='geldar_mcp'"
```

Expected: `0068` and `t`.

**Rollback.** Migrations are forward only. `ALTER ROLE geldar_mcp NOLOGIN` restores the role state. The real rollback is the
`pg_dump` taken first, restored by the owner.

## N3a. Copy seven files and build the images (allowed before P1)

N3a does not replace the node tree. It copies exactly seven files from the main commit into it, one file at a time, and builds the three nf-live images. It starts and recreates no container.

**Facts (read only, verified on the node).**

- `<node tree>` is the node's source tree, the parent of its compose directory `<node tree>/compose`. The live `geldar-nf` project was brought up from that compose directory: the compose labels name it.
- The tree is shared with the geldar-colo project. It has no `.git`, and it holds hand-patched files, each with a `.bak-<UTC>` copy beside it.
- A separate tree is not used. Compose bind-mount sources are relative to the compose directory, so `up` from another path would change the live containers' config hash and recreate neoforge, nats, velocity and the rest.
- The Colo CD run at `437a432c` already refreshed the non-compose, non-caddy files: `deploy/nf-deploy.sh`, `deploy/nats-auth-nf.ps1`, `shards/nf-mind.yaml` and `golem/src/config.ts` (P1) are at `437a432c` on the node tree. The CD never copies `compose/**` or `deploy/caddy/**`. `deploy/colo-public.sh` and `deploy/nf-rangers-lib.sh` changed after `437a432c` (#991, #992). This PR changes `shards/nf-mind.yaml` again (it enables the `copilot` harness): the node needs the new file before N4 (geldar-mcp and the Bodies read it at start) and before N5 (rangers-admin reads it).

So N3a is a file-by-file additive copy of exactly these seven files, all from `<main sha>` (known value for the six older files: `db7b6c3386f580fa479d9390f0c43833e97254fa`, the #992 merge). For `shards/nf-mind.yaml` the `<main sha>` is the merge commit of this PR, because the copilot line is not in the #992 blob. origin/main has the same seven blobs once this PR is merged:

| File | On the node before N3a | Note |
|---|---|---|
| `compose/nf-live-rangers.yml` | absent (new) | the rangers overlay |
| `deploy/caddy/nf-mcp.caddy` | absent (new) | the nf MCP Caddy site, installed by `colo-public.sh` ([nf-mcp-caddy.md](nf-mcp-caddy.md)) |
| `deploy/caddy/nf-mcp-off.caddy` | absent (new) | its kill switch |
| `deploy/caddy/validate.sh` | present, changed by #991 | |
| `deploy/colo-public.sh` | present, changed by #991 | |
| `deploy/nf-rangers-lib.sh` | changed by #992; absent or present | |
| `shards/nf-mind.yaml` | present, at the `437a432c` blob (the CD copy) | changed by this PR (copilot); on the node before N4 and N5 |

Never a tree overwrite, never `rsync --delete`, never delete. A file being replaced is moved to a `.bak-<UTC>` name; a new file that must come out is moved aside to a `.removed-<UTC>` name. Not touched: `compose/colo.yml`, `plugin/`, `state/`, and every other file in the tree. Never overwrite these either:

- `compose/neoforge/neoforge-entrypoint.sh` and `compose/paper/otel-agent.properties`: bind-mounted into live containers, so a change reaches them at once.
- `compose/nf-live.yml` and `compose/nf-live-human.yml` on the node: they differ from main on purpose, and they are the live render source.
- The secrets inside the tree (`compose/secrets-nf`, `compose/secrets`): no step copies, moves or deletes a secrets directory. `cp -p` and `mv` name only the seven files.

Shell values, set on the node and on the trusted machine:

```sh
NT=<node tree>
FILES="compose/nf-live-rangers.yml deploy/caddy/nf-mcp.caddy deploy/caddy/nf-mcp-off.caddy deploy/caddy/validate.sh deploy/colo-public.sh deploy/nf-rangers-lib.sh shards/nf-mind.yaml"
```

**(a) Read only, before (on the node).** Record each file's state:

```sh
cd "$NT"
for p in $FILES; do if test -e "$p"; then sha256sum "$p"; stat -c '%a %U:%G %y %n' "$p"; else echo "absent $p"; fi; done
ls -l compose deploy/caddy
```

Record the live config hash before the copy (read only; the three LIVE overlays, as in the compose labels; print 8 characters only):

```sh
cd "$NT"
docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-telemetry.yml -f compose/nf-live-human.yml config --hash neoforge | awk '{print substr($2,1,8)}'
docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' <nf neoforge container> | cut -c1-8
```

Expected: both lines print the same value, `e75fa1f0` (the live prefix). If they differ, STOP and tell geldar-69 before any copy.

Expected: `absent` for the three new files. For each file that is present, its sha256 must equal the `437a432c` value from (b). A present file whose sha256 matches neither the `437a432c` blob nor the main blob has a hand patch: STOP and tell geldar-69 before anything is overwritten.

**(b) On the trusted machine.** Hash the main commit's blobs, read from the commit object (`git show`), never from a working checkout:

```sh
for p in $FILES; do echo "$(git show "<main sha>:$p" | sha256sum) $p"; done
for p in deploy/caddy/validate.sh deploy/colo-public.sh deploy/nf-rangers-lib.sh shards/nf-mind.yaml; do echo "437a432c $(git show "437a432c:$p" 2>/dev/null | sha256sum) $p"; done
```

Expected: seven `<main sha>` lines. The `437a432c` lines are what (a) must have found on the node; `d41d8cd9...` means the path did not exist at `437a432c`.

**(c) Copy each file to a `.new` name, check it, then install.** The transfer runs over the approved channel (the route the owner approved for this node); the shape for each of the seven files is:

```sh
git show "<main sha>:<path>" | ssh <node> 'cat > <node tree>/<path>.new'
ssh <node> 'sha256sum <node tree>/<path>.new'
```

Expected: the `.new` sha256 equals the (b) hash for that path. If it does not, STOP, do not move anything, and leave the `.new` file in place (removing it needs geldar-69's go).

Install on the node. For a target that exists, back it up and rename the copy over it (`cp -p` keeps the mode and owner of the original):

```sh
cd <node tree>
cp -p deploy/colo-public.sh deploy/colo-public.sh.bak-$(date -u +%Y%m%dT%H%M%SZ)
mv deploy/colo-public.sh.new deploy/colo-public.sh
```

For a new file (absent target), only `mv <path>.new <path>`. A `mv` inside one directory is an atomic rename. The Caddy site files reach Caddy by copy (`colo-public.sh` installs them), so the rename changes no mounted inode. `compose/nf-live-rangers.yml` and `deploy/nf-rangers-lib.sh` are read at run time, so the new content takes effect at the next run, not before.

Mode and owner: the `.new` file is created by the ops account (uid 1001) with the default mode. Before each `mv`, run `ls -l` on the `.new` file and on a sibling in the same directory. The mode and owner must match the sibling; `chmod --reference=<sibling> <path>.new` only if the mode differs. If the owner differs, STOP (no `chown` without geldar-69's go). After the installs, `ls -l` of the same directories must show the (a) modes and owners.

**(d) Read only, verification.**

```sh
cd <node tree>
for p in $FILES; do sha256sum "$p"; done
docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-telemetry.yml -f compose/nf-live-human.yml config --quiet
docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-telemetry.yml -f compose/nf-live-human.yml config --hash neoforge | awk '{print substr($2,1,8)}'
docker inspect -f '{{index .Config.Labels "com.docker.compose.config-hash"}}' <nf neoforge container> | cut -c1-8
```

Expected: the seven sha256 values equal the (b) `<main sha>` hashes. `config --quiet` prints nothing and exits 0. Both hash lines print `e75fa1f0`, the same as the (a) pair. Equal hashes mean nothing would recreate `neoforge`. These are the live overlays that the compose labels name; `nf-live-rangers.yml` is not in this check (it comes in N3b).

**Stop rule.** If the hash before the copy (a) and after it (d) differ, restore the `.bak-<UTC>` files (rollback below) and stop; tell geldar-69.

**(e0) Image check (read only, before the build).** Check that no Colo image resolves to an nf-live tag, because the build retags those tags. First list which image variables the node's env files set, names only (`<node env files>` are the Colo and ops env files; never print a value):

```sh
grep -h -E '^(export )?(GELDAR|NF)_[A-Z_]*IMAGE=' <node env files> | sed -E 's/=.*/=<set>/'
```

Then the image of each running Colo container, repository and tag only (the digest is cut):

```sh
docker ps -q --filter label=com.docker.compose.project=geldar-colo | xargs -r docker inspect -f '{{.Name}} {{.Config.Image}}' | sed -E 's/@sha256:[0-9a-f]+//'
docker ps -q --filter label=com.docker.compose.project=geldar-colo | xargs -r docker inspect -f '{{.Config.Image}}' | grep -c 'nf-live'
```

Expected: the Colo images (`geldar-body`, `geldar-mcp`, `geldar-admin`, `eventsink`, `glass`, `register`, `supervisor`) are tags such as `:c1` or digest-pinned release refs (the Colo uses `geldar-body:c1`, `geldar-mcp:c1` and `geldar-admin:c1`), and the count is `0`. Any Colo image or variable that names an `:nf-live` tag: STOP, do not build.

**(e) Build the three images.** The build context is `<node tree>` (`context: ..` from the compose directory). `golem/` at `437a432c` already holds the P1 change, so the Body image is built with P1. The image names come from the overlay: `NF_BODY_IMAGE` (default `geldar-body:nf-live`, used by `ranger-yellow`; the other four rangers share it), `NF_MCP_IMAGE` (`geldar-mcp:nf-live`) and `NF_ADMIN_IMAGE` (`geldar-admin:nf-live`). Record the nf-live and Colo lines before the build, and the containers, outside the tree:

```sh
docker images --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.CreatedAt}}' | grep -E 'geldar-(mcp|body|admin)'
docker ps --format '{{.Names}} {{.ID}} {{.Status}}'
```

Build. The three image variables are set explicitly, so no inherited value can retag a Colo image:

```sh
cd <node tree>
NF_SERVICE_UID=1001 NF_SECRETS_DIR=<node secrets-nf directory> NF_HUMAN=<same as the live run> NF_TELEMETRY=<same as the live run> NF_EXTRA_MODS=<same as the live run> NF_BODY_IMAGE=geldar-body:nf-live NF_MCP_IMAGE=geldar-mcp:nf-live NF_ADMIN_IMAGE=geldar-admin:nf-live docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-rangers.yml build geldar-mcp ranger-yellow rangers-admin
```

The overlay header says it renders together with `compose/nf-live.yml`, so the build uses those two files. If compose reports a variable that only the live overlays set, add `-f compose/nf-live-human.yml -f compose/nf-live-telemetry.yml` as in (d) and run it again. `build` starts no container.

Expected: `build` finishes for the three images (`geldar-mcp:nf-live`, `geldar-body:nf-live`, `geldar-admin:nf-live`). The `docker ps` output is identical before and after. The grep after the build shows the three `:nf-live` tags with new IDs and new creation times, and every other line (the Colo's `geldar-body:c1`, `geldar-mcp:c1` or the digest-pinned release refs) has the same ID as before.

**Rollback (all of N3a).** Restore each replaced file from its `.bak-<UTC>` name (the names are printed by (c)): `mv deploy/colo-public.sh.bak-<UTC> deploy/colo-public.sh`. Move each new file aside: `mv <path> <path>.removed-<UTC>`. For the images: if a `:nf-live` tag was absent before, `docker rmi geldar-mcp:nf-live geldar-body:nf-live geldar-admin:nf-live` (naming only these tags); if it was present, `docker tag <recorded ID> <tag>` for that tag. Do not remove any other image.

## N3b. P1 gate and config (before N4)

**Prerequisite P1 (hard gate).** Golem must accept `neoforge` as an RCON host. P1 is PR #988, MERGED as `437a432c6f6554f60589065c09f26c1758a83a79` and deployed to the golem image. `check_rangers_inputs` refuses `plan` and `up` without it, so the deploy still refuses without it. Do not start N4 before P1 is in the tree and the five ranger Bodies are recreated from it. Without P1 the Bodies crash-loop under `restart: unless-stopped`, because they cannot reach RCON on `neoforge`.

Confirm P1 on the node tree (read only; the CD refreshed `golem/` at `437a432c`):

```sh
grep -n 'neoforge' <node tree>/golem/src/config.ts
```

Expected: the `IN_NETWORK_HOSTS` set includes `'neoforge'` (the line is `const IN_NETWORK_HOSTS = new Set([... 'neoforge'])`). No match means the tree predates P1: STOP.

N3a copied the seven files at `<main sha>`, which includes #991, #992 and the copilot change to `shards/nf-mind.yaml`. N4 needs #992 (it adds `NF_MCP_TRUSTED_PROXIES`). Check the overlay config, read only, from `<node tree>`:

```sh
docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-rangers.yml config --quiet
```

Expected: nothing printed. Rollback: the N3a rollback, for the seven files.

## N3c. Node environment values (read first, then set)

Set these before N4. Each value is read first, and no value is written into the repo or this runbook.

| Variable | Value | Where it is set | Check |
|---|---|---|---|
| `GELDAR_NF_MCP_UPSTREAM` | `127.0.0.1:46788` | the root-only `GELDAR_PUBLIC_ENV` file that `deploy/colo-public.sh` reads. The operator edits it; it has no default. Same form as `GELDAR_MCP_UPSTREAM`: `127.0.0.1:<port>` | `46788` is `RANGERS_PORT` in `deploy/nf-rangers-lib.sh` and the loopback publish in `compose/nf-live-rangers.yml` |
| `NF_MCP_TRUSTED_PROXIES` | `<geldar-nf gateway>` | exported in the shell that runs `bash deploy/nf-deploy.sh` for N4 (PR #992 adds this variable; the tree needs #992, see N3b) | read the gateway, read only: `docker network inspect geldar-nf_nf --format '{{range .IPAM.Config}}{{.Gateway}}{{end}}'` |

The `<geldar-nf gateway>` is the gateway address of the `geldar-nf` bridge network. Its subnet is auto-assigned, not pinned; it
changes only if the network is recreated. Read it, do not type it from memory, and never write the address into the repo, this
runbook or the step log: use the placeholder.

```sh
docker network inspect geldar-nf_nf --format '{{range .IPAM.Config}}{{.Gateway}}{{end}}'
```

Expected: one address (the gateway). Empty output means the network name differs: STOP and read `docker network ls`.

**UNVERIFIED:** that Docker's userland proxy presents this bridge gateway as the caller address on this node. The check is the
first request (see N4): the address the MCP logs for the caller must equal `NF_MCP_TRUSTED_PROXIES` (the same check as
`deploy/README.md`, "Live check for the trusted proxies"). If it differs, set `NF_MCP_TRUSTED_PROXIES` to the logged address and
recreate `geldar-mcp` through `bash deploy/nf-deploy.sh` (the only verb that names it is `up`, which runs `rangers_up`:
`up -d --wait --no-deps geldar-mcp` and the five Bodies; Compose recreates a container only if its config changed). Run it with the
same `NF_RANGERS=on`, `NF_HUMAN`, `NF_TELEMETRY` and `NF_EXTRA_MODS` as N4, and check `plan` first with `DEPLOY_DRY_RUN=1`.
Rollback: set the variable back and repeat `up`.

## N4. Bring the rangers up

Needs the N3c values in this shell first. The tree must be at or after the #991 and #992 merge (N3b).

```sh
export NF_MCP_TRUSTED_PROXIES=<geldar-nf gateway>
NF_RANGERS=on NF_HUMAN=<same as the live run> NF_TELEMETRY=<same as the live run> NF_EXTRA_MODS=<same as the live run> DEPLOY_DRY_RUN=1 bash deploy/nf-deploy.sh plan
```

Expected for the export: no output. `NF_MCP_TRUSTED_PROXIES` is the N3c value, read from the `geldar-nf_nf` gateway, never typed in.

Expected: the plan lists the rangers step, which reads exactly:

```text
rangers (NF_RANGERS=on, after the steps above): up -d --wait --no-deps geldar-mcp and the five ranger Bodies (ranger-yellow ranger-green ranger-blue ranger-red ranger-pink); geldar-mcp publishes 127.0.0.1:46788, the Bodies publish nothing
```

and no recreate of nats, neoforge, velocity, eventsink or postgres. The `46788` is `RANGERS_PORT` in `deploy/nf-rangers-lib.sh`.

```sh
NF_RANGERS=on NF_HUMAN=<same as the live run> NF_TELEMETRY=<same as the live run> NF_EXTRA_MODS=<same as the live run> bash deploy/nf-deploy.sh up
```

Order, from `deploy/nf-rangers-lib.sh` (`rangers_up`): this one `up` command runs two stages, each `--no-deps`, so the deploy starts
nothing else. Stage 1 is `docker compose ... up -d --wait --no-deps geldar-mcp` alone; it returns when geldar-mcp is healthy. Stage 2
is `up -d --wait --no-deps` with the five Bodies (ranger-yellow ranger-green ranger-blue ranger-red ranger-pink), and runs only when
stage 1 succeeded. If stage 1 fails, the Bodies are not started; run `up` again. Both stages run inside one command, so no presence
check can sit between them: the presence check is the one after N4 (below). geldar-mcp creates the NATS KV bucket `geldar-presence`,
and the Bodies open and watch it with no retry. There is no `depends_on` in the overlay, and the deploy does not query NATS: the
healthy MCP is the signal. In the real N2/N4 run the bucket existed as soon as the MCP was healthy. Fallback: if a Body logs a
presence watch error, wait until the bucket is listed (the N4 check below), then restart only that Body with
`docker restart <ranger container>`. Never restart a base service and never run `down`.

Expected: `geldar-mcp` healthy, `127.0.0.1:46788` listening (`ss -ltn | grep 46788`), and the five ranger containers `Up`. Then, after the whole `up` has returned, the presence check: `KV_geldar-presence` is listed by the N1b read (`docker exec <nf nats container> wget -qO- 'http://127.0.0.1:8222/jsz?streams=1' | grep -o 'KV_geldar-[a-z-]*'`). If it is not listed, STOP and tell geldar-69.
`docker logs <ranger container>` shows one JSON line per event with a `life_id`. The six base services keep their original uptime.

Expected after the first MCP request: `docker logs --tail 20 <geldar-mcp container> 2>&1` shows the first logged caller address,
and it equals `NF_MCP_TRUSTED_PROXIES` (the `geldar-nf` gateway exported above). If it differs, follow the N3c recheck; do not
change the variable without reading the log line.

**Join check on NeoForge 26.1.2 (sovereign Body).** Run it before any Mind starts. It is the check that a sovereign Body joins the
NeoForge 26.1.2 shard; the P0 probe is the evidence for it (`docs/analysis/neoforge/p0-findings.md`).

1. With `presence.start: always` each Body joins through velocity at start. Run:
   ```sh
   docker logs <nf velocity container> 2>&1 | grep 'Admitted'
   ```
   Expected: five agent names listed, one per ranger.
2. Check each ranger's own log for a join error:
   ```sh
   docker logs <ranger container> 2>&1 | grep -i -E 'error|exception|join' | tail -n 20
   ```
   Expected: no error lines. Repeat for the five rangers, one command each.
3. Check the door and the Bodies are connected (read only). `sovereign_call` is not a Body call. geldar-mcp publishes it as an
   audit event on `geldar.<shard>.sovereign_call`, one per MCP tool call (`threshold/mcp/src/record/sovereign-call.ts`). Nothing
   publishes one before a Mind calls a tool, so do not wait for one:
   ```sh
   docker logs --tail 20 geldar-nf-geldar-mcp-1 2>&1
   docker logs --tail 20 <ranger container> 2>&1
   ```
   Expected: the geldar-mcp tail shows no NATS or Postgres error (the container name `geldar-nf-geldar-mcp-1` is UNVERIFIED until it
   runs; use the name from `docker ps`). The ranger tail shows JSON lines with a `life_id`.

   The MCP-to-Body path is NATS request/reply on `geldar.nf.body.<life>.{snapshot,plan,book,image,view,plan_check,survey}`, served
   by `golem/src/mind-link/server.ts` in players-host. UNVERIFIED that players-host wires it in. Confirm it by a Body answer: a
   read-only `snapshot` request for one life, from the `mcp` user (the client check in N1 step 12), must get a reply. No reply
   within the timeout means STOP and tell geldar-69.

   **Ordering.** geldar-mcp creates `geldar-presence` in stage 1 of N4, and the five Bodies start in stage 2 of the same command. The
presence check is the one after N4, and the fallback in N4 applies if a Body logs a presence watch error. Check the ranger log and the bucket (N1b) before you call the join check failed.

**If any join check fails, tell geldar-69 before anything else, and do not start a Mind.**

**Rollback.** `NF_RANGERS=on bash deploy/nf-deploy.sh rangers-down` stops and removes the six rangers-lane containers only. The base
services are not touched.

**Observed 2026-11-28 (the N2/N4 run).** The `up` above showed the expected outcome: `geldar-mcp` healthy first, then the five
Bodies; velocity admitted all five (`Admitted` lines, one per ranger); no container restarted; the six base services unchanged, with
the neoforge config hash prefix `e75fa1f0` the same as before. The identity-seed one-shot was recreated, which is expected.

## Known gap: block-owner lookups

The Bodies log `block owner query for world X,Z failed: RequestError: no responders: 'geldar.nf.blockowner.query'` about every
5 seconds. The only responder for that subject is Geldar-Core on Paper (CoreProtect). Nothing answers it on NeoForge.

This is not only log noise. Golem treats an unanswered lookup as unknown, and unknown as protected
(`golem/src/actions/protected-blocks.ts`). On this shard the Bodies therefore refuse to dig or place on blocks the lookup cannot
place, natural terrain included. That refusal is the known effect of this gap.

- Until a NeoForge responder exists, treat the log lines as expected and the refusals as the known effect. Do not treat them as a
  bring-up failure.
- The owner decided to build a NeoForge responder. Its plan is `docs/analysis/neoforge/p4-block-owner-responder.md`, which is being
  written and is not on main yet; the name is given in plain text, not as a link.
- No golem switch is planned. A switch would be a change to `golem/**`, and that recreates the Colo Bodies.

## N5. Registration (through rangers-admin)

The shard file is read from the node tree. `compose/nf-live-rangers.yml` mounts `../shards/nf-mind.yaml` (relative to the compose directory, so the node tree copy) read-only at `/opt/geldar/shards/nf.yaml` in the `rangers-admin` service (mount line 174, `GELDAR_SHARD_FILE` line 164). `player-add` therefore reads the copy made in N3a, so N3a (seven files, with `shards/nf-mind.yaml`) must be done before N5.

Run each command as a one-shot:

```sh
NF_TOKENS_DIR=/etc/geldar/tokens-nf NF_HUMAN=<same as the live run> NF_TELEMETRY=<same as the live run> NF_EXTRA_MODS=<same as the live run> docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-rangers.yml --profile admin run --rm --no-deps rangers-admin owner-add <owner id> --cap 5
NF_TOKENS_DIR=/etc/geldar/tokens-nf NF_HUMAN=<same as the live run> NF_TELEMETRY=<same as the live run> NF_EXTRA_MODS=<same as the live run> docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-rangers.yml --profile admin run --rm --no-deps rangers-admin roster add <life id> --owner <owner id>
NF_TOKENS_DIR=/etc/geldar/tokens-nf NF_HUMAN=<same as the live run> NF_TELEMETRY=<same as the live run> NF_EXTRA_MODS=<same as the live run> docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-rangers.yml --profile admin run --rm --no-deps rangers-admin player-add <player-id> --owner <owner id> --life <life id> --name <Name> --harness <harness>
NF_TOKENS_DIR=/etc/geldar/tokens-nf NF_HUMAN=<same as the live run> NF_TELEMETRY=<same as the live run> NF_EXTRA_MODS=<same as the live run> docker compose -p geldar-nf -f compose/nf-live.yml -f compose/nf-live-rangers.yml --profile admin run --rm --no-deps rangers-admin players-status
```

Repeat `roster add` and `player-add` for each of the five rangers. `<owner id>` and `<harness>` are owner inputs; the harness
value is `copilot`, accepted as the table below states. Expected: `players-status` lists five players and prints no token value.

### What each N5 input needs (the coordinator asks the owner)

| Input | Value | Source | Read-only check |
|---|---|---|---|
| owner cap | `owner-add <owner id> --cap N`: N is 0 to 50 and is the owner's max sovereign players on this shard. The default is 3 per owner per shard (spec 5.15.6). The shard's `owner_cap_owner` 20 (decision 0052) is NOT applied by `admin.sh`. Use `--cap 5` or more | the spec and the decision; the command above |
| owner id | the owner's id; `owner-add <owner id> --cap 5` creates it | the owner | an existing id, if the owner already has one: `docker exec <nf postgres container> psql -U geldar -d geldar_nf -Atc "select tablename from pg_tables where tablename like 'owner%'"`, then select from that table (its name is UNVERIFIED) |
| harness | `copilot` (`--harness`) | the owner's brief | accepted once `shards/nf-mind.yaml` enables it (this PR) and the file is on the node tree (`grep -n copilot <node tree>/shards/nf-mind.yaml` shows `copilot: { enabled: true }`). The code: `tools/mcp-tokens/src/players.ts` (~lines 231-235) requires `shard.harnesses[<name>].enabled === true`, and the MCP reads the same map at start (`threshold/mcp/src/config.ts` ~243-259, `main.ts` ~357), so geldar-mcp must start after the file is on the node (N4) |
| life ids | `ag_turboyelo_01`, `ag_turbogreen_01`, `ag_turboblue_01`, `ag_turbored_01`, `ag_turbopink_01` | `shards/nf-mind.yaml` | `grep -n 'ag_turbo' shards/nf-mind.yaml` |
| kit player ids | `ag-turboyelo-01`, `ag-turbogreen-01`, `ag-turboblue-01`, `ag-turbored-01`, `ag-turbopink-01` | `sovereign.players` in `shards/nf-mind.yaml` | `grep -n 'ag-turbo' shards/nf-mind.yaml` |
| skin model per ranger | `classic` or `slim` (`skin set --model`) | the owner (gate G3) | see below |

**Skin model.** The five PNGs were checked: each is 64x64 RGBA, and the arm pixels at x 54 to 55, y 20 to 31 are opaque on all five.
A slim skin leaves those two columns transparent, so all five are classic. The owner still confirms each skin's model before the
upload; do not guess it from the file name.

**Roster name.** The roster name is the life id (decision 0108).

**Rollback.** `token-revoke` for each player, then retire per [retire-an-agent.md](retire-an-agent.md). No world effect.

## N6. Skins

Run the "Skins step" below. N6 needs the owner's go recorded for the five MineSkin uploads (gate G1, met by the owner on 2026-11-28),
and gate G3 (classic or slim for each skin). The five PNGs are checked as classic (see N5); the owner still confirms each model before the upload.

## N7. Show them

Reconnect each Body, one at a time, so the checkpoint is kept (main handles SIGTERM):

```sh
docker restart <ranger container>
docker logs <nf velocity container> 2>&1 | grep 'skin:'
```

Expected from the grep, after all five restarts: `skin: applied for <life id> (variant classic|slim)` five times and
`skin: bucket geldar-skins synced, 5 keys cached, 0 rejected`. A `skin: lookup skipped` line means the name is not in the registry;
report it. Then the owner joins with the human client and looks.

**Rollback.** A restart reverts to the default look. Skin records can be removed by the same NATS user (`nats kv del`).

## N8. Whole-lane rollback

```sh
NF_RANGERS=on bash deploy/nf-deploy.sh rangers-down
```

Then remove `NF_RANGERS` from the environment. The four new secret files and the two conf users may stay. What stays behind:
Postgres rows (owners, players, roster), the skins bucket keys, the registry keys (they expire by TTL), and the images.

## Skins step (desktop, with a tunnel)

Rules from the code: `skin set <player id> <png>` takes the **player id** (for example `ag-turbogreen-01`), looks it up in the shard file
`sovereign.players` (`tools/players-cli/src/cli.ts`), and writes the key `life_id` into `geldar-skins`. The PNG must be 8-bit RGB or
RGBA, 64x64 or 64x32, with only IHDR, IDAT and IEND chunks, at most 24 KiB ([skins.md](skins.md)). A PNG with extra chunks is refused,
so run `--check-only` first. Visibility stays `unlisted` (decision 0250): do not pass `--visibility`.

1. Approval. The owner approved the five MineSkin uploads on 2026-11-28 (unlisted, vault key). Decision 0140 covered six only.
   Gate G3 (classic or slim per skin) is the owner's; default classic.
2. The key, straight from the vault into the git-ignored file, with no echo and no variable:
   ```powershell
   az keyvault secret show --vault-name <key vault> --name <mineskin secret name> --query value -o tsv > compose/secrets/mineskin.txt
   ```
   Restrict the file to your own user. Check it is non-empty with `(Get-Item compose/secrets/mineskin.txt).Length -gt 0`.
3. Point the CLI at the shard file: `$env:GELDAR_SHARD_FILE = '<checkout>/shards/nf-mind.yaml'` (needs P3 merged).
4. Check only, one per life. Expected: `ok: 64x64 skin for <player id> (life <life id>); not uploaded`.
   ```powershell
   ./geldar.ps1 pnpm --filter @geldar/players-cli exec node src/cli.ts skin set ag-turbogreen-01 <Downloads>/<png file> --check-only
   ```
   The five files are `2013_11_21_skin_<id>.png` in the Downloads folder: green `ag-turbogreen-01`, yellow `ag-turboyelo-01`
   (life `ag_turboyelo_01`, 15 characters), blue, red and pink. Use the player id listed in the shard file for each.
5. Tunnel. Read the NATS container's bridge address (read only, on the node):
   ```sh
   docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' <nf nats container>
   ```
   Then, in a second terminal, `ssh -N -L 14222:<nats container address>:4222 <node user>@<node host>`. The port 46222 is not
   published, so the tunnel goes to the container address. In the first terminal set `GELDAR_NATS_URL=nats://127.0.0.1:14222`,
   `GELDAR_NATS_USER=ranger` and the password-file variable the CLI reads (its name is UNVERIFIED here: read `connectNats` in
   `contract/` before this step). The file holds the `ranger` password with `$KV.geldar-skins.>` publish (N1). Never put the password on
   a command line.
6. Upload, one at a time, classic unless G3 says slim:
   ```powershell
   ./geldar.ps1 pnpm --filter @geldar/players-cli exec node src/cli.ts skin set ag-turbogreen-01 <Downloads>/<png file> --model classic
   ```
   Expected: `stored the classic skin for ag-turbogreen-01 (life ag_turbogreen_01) in geldar-skins`. MineSkin rate limits apply
   ([skins.md](skins.md)): wait between uploads if refused. All five are 64x64.
7. Verify: `skin show <player id>` prints the variant, the texture host `textures.minecraft.net` and a signature length. Close the
   tunnel. Delete `compose/secrets/mineskin.txt` with `Remove-Item`, clear the `GELDAR_*` variables, and check `git status` is clean.
8. Reconnect and look: N7.

**Fallback without a tunnel** ([skins.md](skins.md), "Sign a skin"): `skin set ... --no-store --export-json <path outside the repo>`,
copy the JSON to the node, and import it in the node's admin container with `skin-import`. That needs the overlay's admin service to
mount a 0700 directory read-only at `/run/skins`.

## Held: packet 4 (hand ids and tokens to scriptorium)

**HELD. Do not run.** Packet 4 gives the five life ids and player ids, the MCP URL, and five bearer tokens to scriptorium. It waits on
two things: kit 0.3.0, and the Mind-host CPU measurement. The MCP URL is loopback (`127.0.0.1:46788`, path `/p/<player id>`); the
public route and the Host allow-list for nf are not set up. Tokens are minted by `token-mint` into a 0700 directory and delivered
through the owner's channel only, never into the repo or a log. Before that hand-off, geldar-69 flips `presence.start` to `on_demand`
if the owner chose `always`.

**Registration status (through N5, 2026-11-28).** Done by geldar-69's ops with the owner (the owner's id is `<owner id>` here and is
not written into the repo). Cap 5. Harness `copilot`. Model `mai-code-2-flash`, a Copilot model id; the player launcher needs a model
per player. Skins `classic`.

**Hand-off to scriptorium stays HELD** until kit 0.3.0 and the second MCP base exist (see [nf-mcp-caddy.md](nf-mcp-caddy.md)).

Nothing in this runbook starts a Mind. Stop before packet 4 and tell geldar-69.

# 0481. The NeoForge shard answers the block-owner query itself, from its own record

- Status: Proposed. The owner accepts or edits it; nothing is merged or live until then.
- Date: 2026-11-28
- Spec: none. `docs/spec.md` is not touched.
- Source: `docs/analysis/neoforge/p4-block-owner-responder.md` (plan and code facts, section 9).
- Related: 0164, 0165 (block-owner subjects and the protected-cell rule), 0480 (the Turbo rangers).

## Decision

1. **A NeoForge responder.** The owner chose a NeoForge responder over a golem switch on 2026-11-28. The five Turbo
   Bodies on geldar-nf ask `geldar.nf.blockowner.query` and get "no responders" today, so they read every cell as
   protected and cannot dig. The mod now answers that subject from its own record, with the contract shapes of 0165.
2. **The mod keeps its own record.** It does not use the Ledger (`neoforge-ledger/`, a telemetry exporter that can be
   switched off) and does not use CoreProtect (there is none on NeoForge). The record is an in-memory store with an
   append-only JSON-lines file at `geldar/blockowner.log` under the server directory.
3. **Only agent names are stored.** For a placement by a player whose name is an agent life id, the owner is that
   name. For every other player the owner is the constant `human`. No human name, UUID or IP is written to the file,
   sent on NATS or logged. This differs from Paper, which stores the CoreProtect name. It is safe for the Body: golem
   protects a cell when `owner !== bot.username`, so a constant `human` is never the Body's own name and is always
   protected.
4. **Off by default.** The feature runs only when `export.enabled` AND `blockowner.enabled` are both on (env
   `GELDAR_NEOFORGE_BLOCKOWNER` or the properties key). A jar update alone changes nothing.
5. **Failure answers are conservative.** A malformed request gets no reply, as on Paper. An unknown world, an evicted
   chunk or a lookup that fails or times out answers `blocks: []` with `truncated: true`, so every cell of that chunk
   reads unknown.
6. **Telemetry never reaches an agent.** The feature adds no chat line, no system line and no new event. The Bodies
   read only the two contract subjects.

## Consequences

- **The export goes on with the responder.** The overlay `compose/nf-live-blockowner.yml`, added by the shell value
  `NF_BLOCKOWNER=on` (`deploy/nf-blockowner-lib.sh`), sets `GELDAR_NEOFORGE_EXPORT=true`, `GELDAR_SHARD=nf` and
  `GELDAR_NEOFORGE_BLOCKOWNER=true` on the neoforge service. The owner approved the whole export, not only the responder,
  with block-owner on, on 2026-11-28. Runbook: [nf-block-owner.md](../runbooks/nf-block-owner.md), "What turning the export on does".
- **What is published.** `damage`, `death` and `sleep` as they happen, and `server_tps` every 400 ticks, on `geldar.nf.<type>`.
  The stream is `GELDAR_EVENTS` (30 days); the nf eventsink writes every event to the nf Postgres `events` table, which
  nothing prunes yet. A human's event is written with no `player` field: agent life ids are the only names.
- **Nothing reaches an agent.** No chat, no system line and no MCP tool reads the events table (a grep of `threshold/`
  found no SQL read of it; UNVERIFIED beyond that).
- **Off again.** `NF_BLOCKOWNER` off or unset, then recreate neoforge with the three live overlay files
  (`nf-live.yml`, `nf-live-telemetry.yml`, `nf-live-human.yml`). The export and the responder stop and the Bodies go back to
  `unknown`. Stored events stay; how to purge them is not covered here.

## Known gaps (accepted for the first version)

- **Event coverage.** The listeners cover two NeoForge events: `BlockEvent.EntityPlaceEvent` and `BreakBlockEvent`.
  Pistons, fire, TNT and explosions, fluids and buckets, falling blocks, bone meal and Endermen are not covered. A block
  removed by one of them keeps a stale owner (the safe side). A block placed by one of them has no owner and reads as
  world-generated (the unsafe side). Whether some of these also fire `EntityPlaceEvent` is UNVERIFIED.
- **Blocks placed before the feature runs** have no record, the same gap 0165 accepts for CoreProtect.
- **The listener handler outlives `stop()`.** The stop path closes the link and flushes, but the registered listeners
  keep their handler, so a late placement or break may write to the file after stop. The effect on the last flush is
  UNVERIFIED.
- **Owner identity.** The Body's own-placement test may expect an agent name or a life id rather than `human`. This
  does not change protection (see 3), but it is not checked end to end.
- **Size.** A full 4096-block reply is about 240 KB; the nf NATS `max_payload` is UNVERIFIED.

## Open

- **Node steps need the owner's approval for the window.** The grants on the nf NATS conf (an in-place add), the jar
  placement, `blockowner.enabled=true` and a restart of the neoforge service only. The steps are in
  `docs/runbooks/nf-block-owner.md`, run by geldar-69's ops. Nothing here is run by the PR.
- **Shutdown write** (the known gap above) is to be read on a live stop before the feature is called closed.

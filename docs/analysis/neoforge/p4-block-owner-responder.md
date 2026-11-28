# P4: a NeoForge answer to `geldar.nf.blockowner.query`

Status: implemented in P4-1 to P4-5; node steps pending. Written 2026-11-28 from the tree of `origin/main`; section 9 records what the code on `phase1/nf-p4-6-docs` shows where it differs. VERIFIED means read in the file cited; UNVERIFIED means not read or not run.

## 1. Why, and what the Body does today

- The five Turbo Bodies on the nf shard ask for a chunk's owners and get "no responders" every 5 s: `OWNER_RETRY_MS = 5_000`, `OWNER_REQUEST_TIMEOUT_MS = 300` (golem/src/body/block-owners.ts:14-21). A failed query stores an incomplete entry (:225-232) and `ownerAt` then returns `{ known: false }` (:322-325). goto reads unknown as protected (decisions 0164, 0165; golem/src/actions/protected-blocks.ts:23-31). So the Bodies cannot dig.
- No Java answers this subject on NeoForge. The only responder is Paper's.

## 2. The contract (VERIFIED unless marked)

- Decision docs/decisions/0165-block-owner-subjects.md. Schema contract/schemas/block-owner.schema.json. Subject builders contract/src/subjects.ts:119-131. Tests contract/test/block-owner.test.ts, contract/test/blockowner-subject.test.ts.
- Request (NATS request/reply): `{"world": string 1..64, "chunk_x": int, "chunk_z": int}`, exactly these keys; chunk coordinates within 1875000.
- Reply (BlockOwnerReply): `{"world","chunk_x","chunk_z","blocks":[{"x","y","z","owner","block"?}],"truncated":bool}`, `additionalProperties:false`, at most 4096 blocks, `owner` 1..64 chars, `block` optional, no namespace, `^[a-z0-9_]{1,64}$`. The Body drops a malformed `block` and keeps the owner (block-owners.ts:93-107).
- One reply message per chunk; there is no multi-part reply. A block absent from the list means "no owner" (world-generated) ONLY when `truncated` is false.
- Changed (BlockOwnerChanged): `{"world","x","y","z","owner": string|null}`, null = cleared (break, or replaced). Subject `geldar.<shard>.blockowner.changed`; four tokens, so outside the sink's `geldar.*.*` filter.
- Body behaviour (golem/src/body/block-owners.ts):
  - The reply must pass `validateBlockOwner` and echo world and chunk (:243-250), else the chunk is failed = unknown.
  - `truncated: true` stores `complete: false`: EVERY cell of the chunk reads unknown (:263-270, :322). So the responder's failure answer is `blocks: [], truncated: true`.
  - A complete chunk is trusted 10 min (`OWNER_TTL_MS`), LRU of 256 chunks, 4 queries in flight per Body (five Bodies: at most 20 at once).
  - A `changed` event is applied to the cached chunk and to a query in flight (`racing`, :333-343); it carries no block name, so the cell's name is dropped; an event for a chunk the Body does not hold is ignored.
  - World names asked are the Bukkit ones: `world`, `world_nether`, `world_the_end` (`BUKKIT_WORLDS`, from dimension `overworld`, `the_nether`, `the_end`). The mod must map `minecraft:overworld` and siblings to these. NeoForgeFacts.java:35-37 gives the `minecraft:...` ids; reuse the mapping in EventMapping.java (UNVERIFIED which names it emits: read it, do not guess).
- Paper limits (plugin/core-common/.../blockowner/): `MAX_BLOCKS` 4096 (FirstRowResolver.java:19); cache 128 chunks, base TTL 30 s, change TTL 60 s (OwnerCache.java:21-25); lookups run off the server thread, and a failed, refused or late lookup answers `[]` with `truncated: true` (OwnerQueryService.java); `BlockOwnerPublisher` sends at most 256 changes per tick, cap 16384 (:16-17). Paper's lookup timeout default: UNVERIFIED.

## 3. What "owner" means on Paper (the meaning to copy)

- The owner of a block is the user of the NEWEST CoreProtect row at that position, if that row is a PLACE by a player (FirstRowResolver.java:11-47). Any player counts, agent or human, by CoreProtect's user name. A row by a non-player (user starting `#`, such as `#tnt`) gives no owner (:49-51). Rolled-back rows are skipped (:31).
- Natural terrain: no row, not in the reply (world-generated). Broken block: the newest row is a break, so no owner, not listed; `changed` publishes null.
- Placed by a human: listed with that name. Placed by an agent: listed with the agent's name. (Paper has no online humans, only ghost spectators, so the human case is rare there; UNVERIFIED that nothing filters them.)
- It is LAST placer, not first: place, break, place by another gives the second player. OwnerCache overlays changes CoreProtect has not written yet.
- Plugin-placed blocks are owner `geldar-system` (PlacementRecorder.java:15); not needed in P4.

## 4. The NeoForge side

### 4.1 The mod today (VERIFIED)

- Module `neoforge/`, package `dev.geldar.neoforge`, NeoForge 26.1.2, Java 25 toolchain, ModDevGradle 2.0.148 (build.gradle.kts:4-15). 13 main classes, none over 139 lines; 8 test classes, JUnit 6.1.3 with fakes and no server. Build `cd neoforge; ./gradlew build`; CI job `neoforge` (.github/workflows/ci.yml:124).
- Lifecycle: GeldarNeoForge.java:36-52 loads `ExportConfig` (config/geldar_neoforge.properties, env wins), starts `ExportLifecycle` (core-common `NatsEventPublisher`), installs listeners, starts maintenance notices. Each part is try/caught and never stops the server; stop closes both (:67-82). All OFF unless `export.enabled=true`.
- Credentials: `ExportLifecycle.exposeCredentials` sets system properties `GELDAR_NATS_USER` and `GELDAR_NATS_PASSWORD_FILE` (ExportLifecycle.java:44-52); core-common connectors read them. Reuse it; the mod never reads the password.
- Listeners go through `ExportListeners.Bus` and `guarded(...)` (ExportListeners.java:23-87), so tests count registrations without a server. NoRegistryScanTest guards that the mod registers nothing.
- core-common reaches the mod through the composite build and jar-in-jar; jnats 2.26.4 is nested (build.gradle.kts:56-70).
- core-common already has the NATS half: public `NatsBlockOwnerLink(url, shard, setting, log)` subscribes `geldar.<shard>.blockowner.query` on a daemon thread, replies on the inbox, has `changed(json)` (NatsBlockOwnerLink.java:107-185). But `BlockOwnerQueries` (parse, `replyJson`, `changedJson`) and `BlockOwnerResponder` are package-private; `OwnerSource`, `OwnerQueryService`, `OwnerCache`, `BlockOwnerPublisher` are public. Plan: make `BlockOwnerQueries` and `BlockOwnerResponder` public (visibility only, Paper unchanged) instead of copying the JSON code. UNVERIFIED: whether a public-surface check in plugin/ forbids it.
- `ServerStartingEvent#getServer` is UNVERIFIED on 26.1 (GeldarNeoForge.java:57); new code must not depend on it.

### 4.2 The Ledger mod on NeoForge

- `neoforge-ledger/` is a separate jar (copied by compose/neoforge/neoforge-entrypoint.sh, built by deploy/build-neoforge-ledger.sh, configured by compose/neoforge/ledger.properties, `collector.curated.enabled=true` covers block break and place, :20-21). It is a telemetry exporter. I found no database, query API or per-position log (UNVERIFIED: I did not read all of neoforge-ledger/src; check its README and curated/BlocksItemsFamily.java before packet 3).
- Conclusion: our mod keeps its OWN record. The ledger must not be a dependency: it can be switched off (`GELDAR_NF_TELEMETRY=off`, docs/analysis/neoforge/ledger-extras-entrypoint.md) and telemetry must never reach an agent.

### 4.3 Events (docs/analysis/neoforge/neoforge-api-notes.md:68-83; read from the 26.1 source there, not run by me)

- Place: `net.neoforged.neoforge.event.level.BlockEvent.EntityPlaceEvent` (`EntityMultiPlaceEvent` extends it): `getEntity()`, `getBlockSnapshot()`, `getPlacedBlock()`, `getPlacedAgainst()`; position and level from `BlockEvent`. Cancellable: skip if cancelled.
- Break: `net.neoforged.neoforge.event.level.block.BreakBlockEvent`: `getPlayer()`, `getLevel()`, `getPos()`, `getState()`. There is NO `BlockEvent.BreakEvent` in 26.1 (notes :83). It fires on client and server: require `!getLevel().isClientSide()`. It can arrive already cancelled.
- Not covered by these two: pistons, fire, TNT, fluids, falling blocks, buckets, bone meal, explosions, Endermen. A block removed that way keeps a stale owner (safe side, protected); a block placed that way has none (unsafe side). UNVERIFIED which of them also fire `EntityPlaceEvent`.
- Names to copy: `NeoForgeFacts.playerName`, `dimensionId`, `blockPos`.

### 4.4 The record (minimal design)

- In memory: `ConcurrentHashMap<ChunkKey, chunk>` with packed positions to `(owner, block)`. Written on the server thread, read by the NATS dispatcher; use copy-on-write per chunk or a lock per chunk so a reply is a consistent snapshot.
- Bounds: answer at most 4096 entries per chunk (`truncated` beyond); cap resident chunks and total entries (constants chosen in the packet, tested), evicting oldest first. An evicted chunk is marked incomplete and answers `blocks: [], truncated: true`, never a silent empty list.
- Persistence: an append-only JSON-lines file under the server's data directory (for example `geldar/blockowner.log`), flushed by a background thread every few seconds and on `ServerStoppingEvent`; replayed at start (later lines win); compacted by atomic `.part` rename when it is over twice the live size. No SQLite: I found none in the pins of plugin/, neoforge/ or neoforge-ledger/, and a new dependency needs an exact pin at least two weeks old plus gradle.lockfile and verification-metadata.xml entries. NeoForge `SavedData` (api-notes section 3) is rejected for P4: it saves on the server thread with the world (UNVERIFIED either way).
- Owner value: for an agent, its player name (the existing test is `EventEnvelope.isLifeId`, see neoforge/README.md "Privacy"). For any other player store the constant `human`: the rule only needs "someone else's block", and a human name must not be kept, sent or scored. This differs from Paper (which keeps the CoreProtect name); the owner must confirm. UNVERIFIED how the Body compares an owner to itself: read golem/src/actions/protected-blocks.ts from line 90 and golem/src/actions/own-placements.ts before packet 3.
- `block`: registry path of `getPlacedBlock()` without namespace; omit when it does not match the pattern.
- Break, or a place by a non-player: remove the entry and publish `changed` with null.
- Responder: `BlockOwnerQueries.parse`, a map read, `replyJson`, sent from the dispatcher thread, never the server thread. An unknown world replies `blocks: [], truncated: true`. A malformed request gets no reply, as on Paper.
- `changed`: enqueue into core-common's `BlockOwnerPublisher` (bounded, 256 per tick, `flush()` from `ServerTickEvent.Post`) so a burst cannot stall a tick.

### 4.5 NATS auth on the nf shard (deploy/nats-auth-nf.ps1)

- The mod connects as user `neoforge` (line 53): `Pub = geldar.nf.*` (one token) plus the stream API and `_INBOX.>`, `PubDeny` maintenance and dlq; `Sub = geldar.nf.maintenance` and `_INBOX.>`. By reading (not run): it has NO subscribe grant for `geldar.nf.blockowner.query` and no publish grant for `geldar.nf.blockowner.changed` (four tokens, not covered by `geldar.nf.*`). Replies to a Body inbox are covered by the `_INBOX.>` publish grant.
- Generator change (packet P4-4): add the query to the neoforge user's `Sub` and the changed subject to its `Pub`, in the style of deploy/nats-auth-users.ps1:62-66 (paper). The `ranger` user (the Bodies) already publishes the query inside `geldar.$s.>`, subscribes `changed` and is denied publishing it (nats-auth-nf.ps1:77-80): nothing to change.
- Live: regenerate on the trusted machine, then an in-place ADD of the two grants through geldar-69's ops (no recreate). Needs the owner's approval. Not part of any code packet.

## 5. Privacy and rules

- Only agent names are stored. No human name, UUID or IP goes to the file, NATS or the log; humans are never a score. Replies are facts about placement; no agent-facing text (decision 0165 last line).
- The operator log names counts and the shard only: no player name, position or password path.
- Telemetry never reaches an agent: P4 adds no chat, no system line, no new event; the Body reads only the contract's two subjects.
- Principle 1: the mod reads placements and lets no human act in the world.
- Paper is untouched: the only plugin-tree edit is the core-common visibility change (P4-1), with Paper behaviour and tests unchanged. Golem and the Bodies are untouched.
- Off by default: needs `export.enabled=true` AND a new `blockowner.enabled=true` (env `GELDAR_NEOFORGE_BLOCKOWNER`), so a jar update alone changes nothing.

## 6. Packets (dependency order)

colo-images filter (.github/workflows/colo-images.yml:21-44, VERIFIED): `golem/**`, `contract/**`, `eventsink/**`, `sql/**`, `supervisor/**` and others. `neoforge/**`, `plugin/**`, `deploy/**`, `docs/**`, `tools/repo-checks/**` are NOT in it; no packet touches `contract/**`. Checks: CI runs the full check (CLAUDE.md: no local full runs); locally `cd neoforge; ./gradlew build` (plus `cd plugin; ./gradlew build` for P4-1). Revert check for each: revert the main file, rerun the named test, see it fail, restore, say so.

1. P4-1 `phase1/nf-p4-1-core-common-visibility`. Files: plugin/core-common/src/main/java/dev/geldar/core/blockowner/BlockOwnerQueries.java and BlockOwnerResponder.java (make the types and the members the mod needs public: `Query`, `parse`, `replyJson`, `changedJson`, `Reply`, the constructor, `receive`); a new test in another package under plugin/core-common/src/test/ that calls them. Fails when reverted: it does not compile. colo-images: no. Node step: none.
2. P4-2 `phase1/nf-p4-2-owner-store`. Files: neoforge/src/main/java/dev/geldar/neoforge/BlockOwnerStore.java (map, bounds, `place`, `clear`, `snapshot(world, cx, cz)`, incomplete flag), BlockOwnerFile.java (JSON lines, replay, compaction, `.part` rename); tests BlockOwnerStoreTest.java and BlockOwnerFileTest.java (last writer wins, break clears, over 4096 truncates, eviction flags truncated, torn last line skipped, corrupt file starts empty with one warning, restart replays, a concurrent reader sees a consistent chunk). Pure Java, no NeoForge import. colo-images: no. Node step: none.
3. P4-3 `phase1/nf-p4-3-listeners`. Depends on 2. Files: BlockOwnerListeners.java (EntityPlaceEvent and BreakBlockEvent through the `ExportListeners.Bus` seam, `guarded`), BlockOwnerHandlers.java (agent name or `human`, world-name mapping, client side skipped), BlockOwnerConfig.java (`blockowner.enabled`, caps); tests BlockOwnerHandlersTest (a human name never reaches the store; an agent does; a non-player place clears; client side ignored), BlockOwnerListenersTest (off registers nothing; on registers exactly two), BlockOwnerConfigTest. First `javap` the two event classes against the 26.1.2 jars, as P3-3 did. colo-images: no. Node step: none.
4. P4-4 `phase1/nf-p4-4-nats-grants`. Independent of 1-3. Files: deploy/nats-auth-nf.ps1 (the `neoforge` user), tools/repo-checks/src/nats-auth-nf.test.ts (and nats-auth-nf-upgrade.test.ts if its expected set changes): assert both grants, and that `body`, `human`, `mcp`, `sink`, `deploy` still have none. Fails when reverted: the grant assertions. colo-images: no. Node step: YES, regenerate the conf and add in place through geldar-69; owner approval first; the PR does not do it.
5. P4-5 `phase1/nf-p4-5-responder`. Depends on 1, 2, 3. Files: BlockOwnerLifecycle.java (starts `NatsBlockOwnerLink` with `ExportLifecycle.exposeCredentials` and `MaintenanceLifecycle::setting`; responder reads the store; `changed` through `BlockOwnerPublisher`; `stop()` closes), edits to GeldarNeoForge.java (start after the export, stop in `onServerStopping`, try/catch like `startMaintenance`) and the `ServerTickEvent.Post` flush; test BlockOwnerLifecycleTest with fakes (a query gets the contract-shaped reply; a malformed request gets none; an unknown world gets `truncated: true`; a place then a break publishes the owner then null; close is clean; a start failure leaves the server running; the reply and changed JSON pass a structural check against block-owner.schema.json, with no new validator dependency). colo-images: no. Node step: none yet.
6. P4-6 `phase1/nf-p4-6-docs-and-proof`. Depends on 4 and 5. Files: neoforge/README.md (a "Block ownership (P4)" section), docs/runbooks/block-owner.md (a NeoForge subsection), a new decision in docs/decisions/ (next free number: UNVERIFIED; owner choices: `human` constant, own file not CoreProtect, event gaps), docs/analysis/neoforge/RESUME.md. colo-images: no. Node step: YES for the live proof, owner approval through geldar-69: the "plugin jar + server restart" step (jar from `NF_MOD_JAR_HOST`, compose/nf-live.yml:302) and `blockowner.enabled=true` in the mod config. Ops then checks the Bodies' `ownership_lookups` line goes from unknown to answered and a world-generated block gets dug. Never run `adam up`.

## 7. Risks

1. Event coverage (4.3): a block placed by a bucket, piston or similar may have no owner and read as world-generated, so a Body could dig a human's block. Largest rule risk; decide whether to add `FluidPlaceBlockEvent` and others later.
2. Blocks placed before P4 is live have no record (same gap as decision 0165 accepts for CoreProtect). Owner decision: accept or seed.
3. Owner identity: `human` for non-agents, and the Body's own-placement test may expect an agent name or life id (UNVERIFIED).
4. World-name mapping: a wrong map makes every query truncated, which looks like "nothing changed". Test it.
5. Until the grants are added, the mod's subscribe is refused by NATS (logged, server runs). Order: grants first, then the jar.
6. Threads: server-thread writes against dispatcher reads; a torn snapshot gives a wrong owner.
7. A jar update restarts the nf server: a window with the five Bodies offline.
8. Size: 4096 blocks at about 60 bytes is about 240 KB per reply; NATS `max_payload` on the nf server is UNVERIFIED.
9. The core-common visibility change might trip a public-surface check.

## 8. Not verified

- Nothing was built or run. No NATS, node, container, world or ssh call was made.
- Event class names come from the notes file, not from the 26.1.2 jars. Not read: neoforge-ledger internals, EventMapping's world names, the Body's own-owner comparison, Paper's lookup timeout, the nf `max_payload`, public-surface checks, the next decision number.

## 9. Code facts after P4-1 to P4-5 (read on phase1/nf-p4-6-docs)

- Classes, all in `neoforge/src/main/java/dev/geldar/neoforge/`: `BlockOwnerStore`, `BlockOwnerFile`, `BlockOwnerLine` (JSON-lines encoding), `BlockOwnerHandlers`, `BlockOwnerListeners`, `BlockOwnerConfig`, `BlockOwnerLifecycle`. Tests: the six `BlockOwner*Test` classes in `neoforge/src/test/`.
- Events (VERIFIED in the source): `BlockEvent.EntityPlaceEvent` and `BreakBlockEvent` (`BlockOwnerListeners.java:12`, `:30`, `:36`). The place event reads the placer as `getEntity()`. Client-side skipping is in `BlockOwnerListeners.java:60` only; for place events it is UNVERIFIED.
- Dimension to world name (VERIFIED, `BlockOwnerHandlers.java:55-57`): `minecraft:overworld` to `world`, `minecraft:the_nether` to `world_nether`, `minecraft:the_end` to `world_the_end`. The earlier "UNVERIFIED which names it emits" is settled for the mod: it uses these three.
- Owner (VERIFIED, `BlockOwnerHandlers.java:67`): `EventEnvelope.isLifeId(playerName) ? playerName : "human"`. A non-player place returns no owner and clears the cell.
- Store bounds (VERIFIED, `BlockOwnerStore.java:31-37`): `MAX_CHUNKS` 4096 resident chunks, `MAX_ENTRIES` 1,000,000 entries in total, `SNAPSHOT_LIMIT` 4096 per reply, `MAX_REMEMBERED_EVICTIONS` 65,536. Evicted chunks answer `blocks: []`, `truncated: true`. The config keys `blockowner.max.chunks` and `blockowner.max.entries` may lower them.
- File (VERIFIED, `BlockOwnerLifecycle.java:47`): `DEFAULT_FILE = geldar/blockowner.log`, relative to the server directory. Flush every 3 s (`BlockOwnerFile.java:25`) and on close. Compaction is skipped after an eviction (`BlockOwnerFile.java:187`).
- Lookups (VERIFIED, `BlockOwnerLifecycle.java:50-52`): mod-side lookup timeout 2 s, 2 threads, queue of 64. This is the mod's own limit; it is not Paper's default, which stays UNVERIFIED.
- Enable (VERIFIED, `BlockOwnerConfig.java:19-20`, `GeldarNeoForge.java:58-71`): `blockowner.enabled` or env `GELDAR_NEOFORGE_BLOCKOWNER`, honoured only with the export on. Listeners are installed after `lifecycle.handlers()`, and the tick flush runs from `ServerTickEvent.Post`.
- Known gap (VERIFIED from the code shape, not run): the listeners are registered on the NeoForge bus with the handler captured; `onServerStopping` calls `owner.stop()` and nulls only the lifecycle reference, so a late place or break after stop may still write to the file. Its effect on the last flush is UNVERIFIED.
- Packet 6 is named `phase1/nf-p4-6-docs` on the branch (the plan named it `docs-and-proof`); the live proof is the runbook in `docs/runbooks/nf-block-owner.md`, not part of this packet.
- Decision: `docs/decisions/0481-nf-block-owner-responder.md` (number 0481, confirmed free on origin/main and open PRs).

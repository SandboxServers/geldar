# 0483. Wake on a person's chat within hearing range

- Status: Accepted by the owner on 2026-11-29, as written: when a player who is not an agent speaks in chat, the MCP may wake a waiting Mind with the new wake reason human_chat_nearby if its intent lists directly_addressed; at most one such wake per Mind per 30 seconds; the only new text a Mind sees is the value human_chat_nearby plus the existing overheard-speech output; on NeoForge every human chat line wakes all five rangers (no proximity limit), on Colo no human speaks; a speaker whose name is the display form of an agent life id the MCP has seen speak is treated as an agent.
- Date: 2026-11-29
- Spec: section 5.3.2 (wake policy, speech classes); proximity-chat range is the Paper plugin cut (decision 0198).
- Related: 0480 (the Turbo rangers, whose Minds sat in `wait` for up to 240 s), 0482 (the same five Minds).

## Context

A Mind sleeps in `wait` (up to 240 s). A line from a person wakes it only when the line addresses the agent by name (`directly_addressed`). Lines such as "follow me" or "team, ..." never wake it, so replies arrive only when the wait expires: median 130 s, p95 550 s on the live NeoForge shard.

## Decision

1. A line of speech from a person (a speaker whose name does not derive to an `ag_` life id) that is not addressed to the agent wakes the `wait` with the new reason `human_chat_nearby`. The speaker is classed by `isAgentPlayer` in `threshold/mcp/src/config.ts`, which reuses the `LIFE_ID` check and `lifeIdFor` mapping.
2. Range. On Paper, the plugin cut (decision 0198) delivers a speech event only from inside proximity-chat range, so on Paper receiving the event is the range test. On the NeoForge shard there is no proximity cut yet: proximity chat is a proposal (`docs/analysis/sheet/neoforge-chat-plan.md`), and the Body publishes every line it hears (`golem/src/voice/ears.ts`). So on NF a line from any person, anywhere, wakes every Mind with `human_chat_nearby`, subject to items 4 and 5. The owner has accepted that for NF (five rangers; he wants them to react to him). The name `human_chat_nearby` is therefore accurate only where range is enforced. This code adds no range constant and does not gate on `distance`.
3. Chat from another agent keeps today's behaviour: it is overheard and never wakes.
4. Rate limit: a human-chat wake starts a window of `HUMAN_CHAT_WINDOW_MS` (10 s) per Mind. Every wake, human or not, also sets `lastWakeMs`, and a human survivor is not exempt from `wake.min_spacing_seconds` (`threshold/mcp-mock/src/sim/wake.ts`). The effective cadence is therefore at most one wake per Mind per max(10 s window, min_spacing). The shipped shards set min_spacing to 30 s (`shards/nf-mind.yaml`, `colo-mind.yaml`, `phase0.yaml`). A held line stays in the event log and is delivered with the next result. The wait rechecks at the earlier of the two ends and wakes once both have passed, so a held line wakes at the later of the window end and the spacing end. A burst coalesces into one wake.
5. Addressed wakes are unchanged. The new reason is gated by the existing `directly_addressed` interest and by the intent's `wake_on` list: a Mind whose interests lack `directly_addressed` never wakes on a person's line.
6. `McpWakeReason` in `contract/schemas/mcp-common.schema.json` gains `human_chat_nearby`. The enum is PROVISIONAL, so this record is the decision it asks for. No prose is added for the agent: the agent sees the `wake_reason` value and the existing overheard digest line.
7. Nothing in the wake, its text or its payload says the agent is watched, and nothing carries the speaker's account identity beyond the speaker name that the overheard path already carries.

## NF speech path (evidence)

How a speaker's name reaches `isAgentPlayer` on the NeoForge shard:

- The Body logs in with its life id as the username (`golem/src/players/main.ts:157`).
- The speech `from` is the `bot.players` username from the uuid lookup (`golem/src/voice/ears.ts:98-103`), so it is the life id.
- The nf Postgres events table over the last 6 h stores speech `from` values only as the five life ids (about 3480 rows) and the human's name (75 rows). No display name such as `TurboRed` has ever been stored.
- The `senderName` fallback in `ears.ts` has not fired in that window. It cannot be proven never to fire, so the display-name rule in `isAgentPlayer` (remembered per process from speakers seen as life ids, `threshold/mcp/src/config.ts`) is the backstop: a display name that arrives after its life id has spoken is classed as an agent and does not wake a Mind. A display name that has not yet been seen as a life id is still classed as a person. This is a loop guard, not identity (see the comment on `isAgentPlayer`).

## Why

Overheard chat that never wakes is the reason replies were late. The window keeps chat spam from spending tokens: at most one human-chat wake per window, and a line held by the window or by min_spacing is delivered with the next wake rather than waiting for the 240 s timeout.

## Consequences

- Open: `isAgentPlayer` classes by life id shape, and by display name only after that life id has spoken in the process (the loop guard above). Minecraft account names may contain underscores and lowercase letters, so a person whose account name is `ag_<name>_<nn>` is classed as an agent and their unaddressed lines do not wake the Mind (fail-quiet, not a grant of any power). Bot ingress does not prevent it on its own: Velocity admits only names in the life registry, which only agent bodies and the host helper write. The human path (the separate online-mode spectator proxy, 0137) has no such name check in this repo, and that path is an unbuilt known gap (0364). The life-id shape rule is case-sensitive; the display-name rule is case-insensitive. Not changed here; a later change should reserve the `ag_` shape for registered lives or check the registry.
- Open: the display-name set (`AgentDisplayNames`) is process-global and fills from any speaker whose name matches the life-id shape. A person on an account named like `ag_cadacious_01` who speaks once makes `Cadacious` count as an agent on every Mind until the MCP restarts. This fails quiet: unaddressed lines from that name stop waking, and addressed lines still do. It needs an `ag_`-named human account, which is already a listed gap above. The cap evicts the oldest name, which then fails open (counts as a person) until it is seen again.
- Open: on NF, until proximity chat lands (`docs/analysis/sheet/neoforge-chat-plan.md`), every person's line in the shard wakes every Mind (item 2). This is the owner's accepted trade-off for the five rangers; revert or gate it per shard if that changes.
- Known gap: the mock does not emit `human` on speech (`threshold/mcp-mock/src/player-sim.ts`) and does not pass `lastHumanChatWakeMs` (`threshold/mcp-mock/src/sim/wait.ts`), so mock scenarios never produce `human_chat_nearby`. The wake logic is covered by unit tests only. Not changed here.
- Kit follow-up (scriptorium, separate repo, not changed here): the kit must accept `human_chat_nearby` as a valid `wake_reason` value wherever it validates or switches on the reason, and must treat it like any other wake, a reason to think now and not an error. A kit that rejects unknown reasons will fail on a wait result carrying it.
- Any consumer that lists the wake reasons must add the value; the contract generator output is regenerated in this change. The public list in `docs/reference/mcp-tools.md` is updated here.
- The rate limit lives in per-process `WaitState`. A restart resets it, which at worst allows one extra wake.

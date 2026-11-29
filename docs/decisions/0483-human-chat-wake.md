# 0483. Wake on a person's chat within hearing range

- Status: Proposed (for owner review)
- Date: 2026-11-29
- Spec: section 5.3.2 (wake policy, speech classes), 1835 (proximity chat: a speech event reaches the Body only within `chat.radius`).
- Related: 0480 (the Turbo rangers, whose Minds sat in `wait` for up to 240 s), 0482 (the same five Minds).

## Context

A Mind sleeps in `wait` (up to 240 s). A line from a person wakes it only when the line addresses the agent by name (`directly_addressed`). Lines such as "follow me" or "team, ..." never wake it, so replies arrive only when the wait expires: median 130 s, p95 550 s on the live NeoForge shard.

## Decision

1. A line of speech from a person (a speaker whose name does not derive to an `ag_` life id) that is not addressed to the agent wakes the `wait` with the new reason `human_chat_nearby`. The speaker is classed by `isAgentPlayer` in `threshold/mcp/src/config.ts`, which reuses the `LIFE_ID` check and `lifeIdFor` mapping.
2. The range test is the Body's delivery. The Body delivers a speech event only from inside proximity-chat range (spec 1835, `chat.radius`), so receiving the event IS the in-range test. This code adds no range constant and does not gate on `distance`.
3. Chat from another agent keeps today's behaviour: it is overheard and never wakes.
4. Rate limit: at most one `human_chat_nearby` wake per Mind per 10 s (`HUMAN_CHAT_WINDOW_MS`). Lines held by the limit stay in the event log, and the wait rechecks at the window's end, so they wake then rather than at the 240 s timeout. A burst coalesces into one wake.
5. Addressed wakes are unchanged. The new reason is gated by the existing `directly_addressed` interest and by the intent's `wake_on` list.
6. `McpWakeReason` in `contract/schemas/mcp-common.schema.json` gains `human_chat_nearby`. The enum is PROVISIONAL, so this record is the decision it asks for. No prose is added for the agent: the agent sees the `wake_reason` value and the existing overheard digest line.
7. Nothing in the wake, its text or its payload says the agent is watched, and nothing carries the speaker's account identity beyond the speaker name that the overheard path already carries.

## Why

Overheard chat that never wakes is the reason replies were late. A 10 s limit keeps chat spam from spending tokens: one wake per window, and held lines are delivered at its end.

## Consequences

- Kit follow-up (scriptorium, separate repo, not changed here): the kit must accept `human_chat_nearby` as a valid `wake_reason` value wherever it validates or switches on the reason, and must treat it like any other wake, a reason to think now and not an error. A kit that rejects unknown reasons will fail on a wait result carrying it.
- Any consumer that lists the wake reasons must add the value; the contract generator output is regenerated in this change.
- Open: `isAgentPlayer` classes by name shape alone. Minecraft account names may contain underscores and lowercase letters, so a person whose account name is `ag_<name>_<nn>` is classed as an agent and their unaddressed lines do not wake the Mind (fail-quiet, not a grant of any power). Bot ingress does not prevent it on its own: Velocity admits only names in the life registry, which only agent bodies and the host helper write. The human path (the separate online-mode spectator proxy, 0137) has no such name check in this repo, and that path is an unbuilt known gap (0364). Not changed here; a later change should reserve the `ag_` shape for registered lives or check the registry.
- The rate limit lives in per-process `WaitState`. A restart resets it, which at worst allows one extra wake.

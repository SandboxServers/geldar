import type { McpInterest, McpPlayerEvent, Snapshot, WaitResult } from '@geldar/contract';
import {
  decodeCursor,
  encodeCursor,
  evaluateWake,
  type WakeConfig,
  type WakeReason,
} from '@geldar/mcp-mock';
import type { RunState } from '../events/mapper.ts';
import { fitResult, toPlayerEvents, WORLD_TEXT_NOTE, worldText } from '../events/present.ts';
import { type FailureTracker, factEvents, placeOf } from '../failures/tracker.ts';
import { situationLine } from '../play-view/situation.ts';
import { toPlayView } from '../play-view.ts';
import type {
  BodyGateway,
  BudgetLedger,
  Clock,
  KeepAlive,
  PlayerEventLog,
  SleepMarks,
} from '../ports.ts';
import { BodyUnavailable } from '../ports.ts';
import { causeOf } from '../presence-write.ts';
import { applyWaitDelta, type SentMark, type WaitDeltaLives, waitDeltaOn } from './wait-delta.ts';

/** The longest `wait` the Scriptorium constraint allows, in seconds (spec 5.15.3). */
export const MAX_WAIT_SECONDS = 240;
/** The largest `wait` result after trimming, in bytes (`sovereign.mcp.max_result_bytes`). */
export const MAX_RESULT_BYTES = 16_384;
/** How often an open `wait` writes a keepalive so its stream does not idle past a proxy. */
export const KEEPALIVE_MS = 20_000;
/** The shortest wait the contract allows, in seconds (mcp-play.schema.json, max_seconds minimum). */
export const MIN_WAIT_SECONDS = 5;
/** How often an open `wait` rechecks the policy while nothing else wakes it. */
export const POLL_MS = 1_000;

const ALL_INTERESTS: readonly McpInterest[] = [
  'directly_addressed',
  'intent_finished',
  'damage',
  'agent_approached',
  'proposal',
  'day_night',
];

/** The event log a `wait` reads: the port plus the newest sequence a life holds. */
export interface WaitLog extends PlayerEventLog {
  head(lifeId: string): number;
}

/** Marks the life's presence as touched; the server wires it to PresenceStore.touch. */
export type TouchPresence = (lifeId: string) => Promise<void>;

/** What `wait` needs from the rest of the server. */
export interface WaitDeps {
  /** The largest result after trimming (`sovereign.mcp.max_result_bytes`). Default 16384. */
  maxResultBytes?: number | undefined;
  /** The longest wait in seconds (`sovereign.mcp.wait_cap_seconds`). Default 240. */
  waitCapSeconds?: number | undefined;
  clock: Clock;
  keepAlive: KeepAlive;
  log: WaitLog;
  body: Pick<BodyGateway, 'snapshot'>;
  /** The balance and the sleep mark that the play view of the snapshot reports, as `look` does. */
  budget: Pick<BudgetLedger, 'balance'>;
  sleeps: Pick<SleepMarks, 'read'>;
  /** The running intent per life, as the event mapper keeps it. */
  runs: Map<string, RunState>;
  config: WakeConfig;
  state: WaitState;
  /** The lives the unchanged-section feature is on for (GELDAR_WAIT_DELTA_LIVES, read at startup). */
  waitDelta?: WaitDeltaLives | undefined;
  /** Repeated-failure memory: when set, a goal that failed three times in a row is stated as an event. */
  failures?: FailureTracker | undefined;
  touchPresence?: TouchPresence;
  /** Asks for the life's Body to be up; called once when a `wait` meets a Body that does not answer. */
  wantBody?: (lifeId: string) => Promise<void>;
  /** Receives a failed touch as `presence_error`; the wait goes on without it. */
  presenceLog?: (line: Record<string, unknown>) => void;
  keepAliveMs?: number;
  pollMs?: number;
}

/** One `wait` call. The cursor is the client's acknowledgement: the events after it are returned. */
export interface WaitRequest {
  lifeId: string;
  cursor?: string;
  /** The MCP session that asked (world-session.ts). Unset means no session: nothing is deduplicated. */
  session?: string | undefined;
  interests?: readonly McpInterest[];
  maxSeconds: number;
  /** Aborted when the session ends (a revoke, say): the wait ends with `session_superseded`. */
  signal?: AbortSignal;
  /** Called on each keepalive tick, so the transport can write a progress line. */
  onKeepAlive?: () => void;
  /**
   * A non-advancing wait (GX-08). Set only through `peekHonoured`: when true, the wait changes no
   * delivered mark, wake time, failure memory or open wait. It returns the events after the cursor.
   */
  peek?: boolean | undefined;
}

/**
 * The GX-08 gate: `peek` is honoured only for the instinct class, whose class the server reads from
 * the keyed header (GX-06). Any other class, or no class, gets an ordinary wait with the same fields.
 */
export function peekHonoured(
  source: 'model' | 'instinct' | undefined,
  peek: boolean | undefined,
): boolean {
  return source === 'instinct' && peek === true;
}

export type WaitError =
  | 'bad_cursor'
  | 'bad_max_seconds'
  | 'body_unavailable'
  | 'session_superseded'
  | 'wait_replaced';

export type WaitOutcome = { ok: true; result: WaitResult } | { ok: false; error: WaitError };

/** The plain line a `wait` ends with when it held through a waking Body. Fixed wording, no harness meta. */
export const BODY_AWAKE_TEXT = 'Your body is awake.' as const;

function awakeEvent(seq: number): McpPlayerEvent {
  return { seq: Math.max(1, seq), type: 'wake', tick: 0, text: BODY_AWAKE_TEXT };
}

/** True when the Body answers a snapshot now; any other fault passes on. */
async function bodyAnswers(deps: WaitDeps, lifeId: string): Promise<boolean> {
  try {
    await deps.body.snapshot(lifeId);
    return true;
  } catch (err) {
    if (err instanceof BodyUnavailable) return false;
    throw err;
  }
}

/** How many lives keep a delivered mark; the oldest mark is forgotten past this. */
export const MAX_DELIVERED_LIVES = 1_024;

/**
 * Per-process wait state: the open wait per life, the last wake per life (the spacing window), and
 * the newest sequence each life was last given in a wait result (`delivered`).
 */
export interface WaitState {
  open: Map<string, (why: WaitError) => void>;
  lastWakeMs: Map<string, number>;
  delivered: Map<string, number>;
  /** Per life, what the last `wait` of its session carried (decision 0221). */
  sent: Map<string, SentMark>;
  /** Per life, when the last human-chat wake fired: the one-per-window limit (HUMAN_CHAT_WINDOW_MS). */
  lastHumanChatWakeMs: Map<string, number>;
}

export function createWaitState(): WaitState {
  return {
    open: new Map(),
    lastWakeMs: new Map(),
    delivered: new Map(),
    sent: new Map(),
    lastHumanChatWakeMs: new Map(),
  };
}

/** Records the newest sequence a life was given; the map keeps at most MAX_DELIVERED_LIVES lives. */
export function rememberDelivered(state: WaitState, lifeId: string, seq: number): void {
  state.delivered.delete(lifeId);
  state.delivered.set(lifeId, seq);
  while (state.delivered.size > MAX_DELIVERED_LIVES) {
    const oldest = state.delivered.keys().next().value;
    if (oldest === undefined) break;
    state.delivered.delete(oldest);
  }
}

/**
 * The long poll (spec 5.3.2, 5.15.3). Holds the call until the wake policy fires or the deadline
 * passes. An event is never consumed: the same cursor returns the same events, so a waking event in
 * a lost response wakes again on the old cursor. A missing Body ends the call with
 * `body_unavailable` and advances nothing.
 */
export async function wait(deps: WaitDeps, req: WaitRequest): Promise<WaitOutcome> {
  const { clock, log, state } = deps;
  const { lifeId } = req;
  const peek = req.peek === true;
  // max_seconds: an integer from MIN_WAIT_SECONDS up; NaN, a missing value and a fraction are refused
  if (!Number.isInteger(req.maxSeconds) || req.maxSeconds < MIN_WAIT_SECONDS) {
    return { ok: false, error: 'bad_max_seconds' };
  }
  const head = log.head(lifeId);
  let from = head;
  if (req.cursor !== undefined) {
    const decoded = decodeCursor(req.cursor);
    if (decoded === null || decoded > head) return { ok: false, error: 'bad_cursor' };
    from = decoded;
  } else {
    // No cursor means since the last result this life was given; a life not waited on starts at head.
    const delivered = state.delivered.get(lifeId);
    if (delivered !== undefined && delivered <= head) from = delivered;
  }

  const seconds = Math.min(deps.waitCapSeconds ?? MAX_WAIT_SECONDS, req.maxSeconds);
  const deadline = clock.nowMs() + seconds * 1000;
  const interests: readonly string[] = req.interests ?? ALL_INTERESTS;
  const control = new AbortController();
  const end: { error: WaitError | null } = { error: null };
  const stop = (why: WaitError): void => {
    end.error ??= why;
    control.abort();
  };
  // A peek neither replaces an open wait nor is one: it only reads the log.
  if (!peek) {
    state.open.get(lifeId)?.('wait_replaced');
    state.open.set(lifeId, stop);
  }
  const onSessionEnd = (): void => stop('session_superseded');
  if (req.signal?.aborted) onSessionEnd();
  req.signal?.addEventListener('abort', onSessionEnd, { once: true });
  const stopKeepAlive = deps.keepAlive.start(deps.keepAliveMs ?? KEEPALIVE_MS, () =>
    req.onKeepAlive?.(),
  );
  // GX-08: a peek is not Body liveness, so it never touches presence (and so never holds the Body).
  const touch = async (): Promise<void> => {
    if (peek) return;
    try {
      await deps.touchPresence?.(lifeId);
    } catch (err) {
      // presence is best effort; a failed touch never ends a wait
      deps.presenceLog?.({ event: 'presence_error', cause: causeOf(err) });
    }
  };
  await touch();

  let reason: WakeReason = 'timeout';
  let wakingSeqs: number[] = [];
  let now = clock.nowMs();
  let awoke = false;
  try {
    // A waking Body: ask for it, then hold until it answers or the deadline passes.
    if (!(await bodyAnswers(deps, lifeId))) {
      // GX-08: a peek does not ask for the Body; it still holds to the deadline and then reports
      // body_unavailable, as a plain wait does.
      if (!peek) {
        await deps.wantBody?.(lifeId).catch((err: unknown) => {
          deps.presenceLog?.({ event: 'presence_error', cause: causeOf(err) });
        });
      }
      for (;;) {
        if (end.error !== null) return { ok: false, error: end.error };
        now = clock.nowMs();
        if (await bodyAnswers(deps, lifeId)) {
          awoke = true;
          break;
        }
        if (now >= deadline) return { ok: false, error: 'body_unavailable' };
        try {
          await clock.sleep(
            Math.max(1, Math.min(deps.pollMs ?? POLL_MS, deadline - now)),
            control.signal,
          );
        } catch {
          // an abort ends the wait on the next check
        }
        await touch();
      }
    }
    while (!awoke) {
      if (end.error !== null) return { ok: false, error: end.error };
      now = clock.nowMs();
      const { events } = await log.since(lifeId, from);
      const decision = evaluateWake({
        events,
        intentStartedMs: deps.runs.get(lifeId)?.startedMs ?? null,
        interests,
        nowMs: now,
        lastWakeMs: state.lastWakeMs.get(lifeId) ?? null,
        config: deps.config,
        alreadySuppressed: new Set(),
        lastHumanChatWakeMs: state.lastHumanChatWakeMs.get(lifeId) ?? null,
      });
      if (decision.wake) {
        reason = decision.wake.reason;
        wakingSeqs = decision.wake.seqs;
        // A peek changes no wake time (GX-08); only a real human-chat wake starts the window.
        if (!peek && reason === 'human_chat_nearby') state.lastHumanChatWakeMs.set(lifeId, now);
        break;
      }
      if (now >= deadline) {
        reason = 'timeout';
        break;
      }
      const waits = [deps.pollMs ?? POLL_MS, deadline - now];
      if (decision.recheckAtMs !== null) waits.push(decision.recheckAtMs - now);
      try {
        await clock.sleep(Math.max(1, Math.min(...waits)), control.signal);
      } catch {
        // an abort ends the wait on the next check
      }
      await touch();
    }
  } finally {
    stopKeepAlive();
    req.signal?.removeEventListener('abort', onSessionEnd);
    if (state.open.get(lifeId) === stop) state.open.delete(lifeId);
  }

  // The Body must answer for the snapshot; without it nothing is acknowledged.
  // The snapshot goes out as a play view, as `look` sends it: no heard lines, no sign text, and the
  // balance and days since sleep from the server. Speech comes from the event log only.
  let view: ReturnType<typeof toPlayView>;
  let bodySnapshot: Snapshot;
  try {
    const body = await deps.body.snapshot(lifeId);
    bodySnapshot = body;
    const budget = await deps.budget.balance(lifeId, clock.nowMs());
    const mark = await deps.sleeps.read(lifeId);
    view = toPlayView(body, {
      budget: Math.floor(budget),
      daysSinceSleep: body.world_time.day - mark.lastSleepDay,
    });
  } catch (err) {
    if (err instanceof BodyUnavailable) return { ok: false, error: 'body_unavailable' };
    throw err;
  }
  if (!peek) state.lastWakeMs.set(lifeId, now);
  await touch();

  const since = await log.since(lifeId, from);
  // The events this result carries are shown; the next cursor-less wait starts after the newest one.
  // A peek leaves the delivered mark where it was (GX-08).
  if (!peek) {
    rememberDelivered(
      state,
      lifeId,
      since.events.reduce((top, e) => Math.max(top, e.seq), from),
    );
  }
  const facts = peek
    ? []
    : (deps.failures?.observe(lifeId, since.events, placeOf(bodySnapshot), clock.nowMs()) ?? []);
  const situation = situationLine(bodySnapshot);
  const result: WaitResult = {
    ...(situation === undefined ? {} : { situation }),
    snapshot: view.snapshot as unknown as WaitResult['snapshot'],
    events: [
      ...toPlayerEvents(since.events),
      ...factEvents(facts, log.head(lifeId), 0),
      ...(awoke ? [awakeEvent(log.head(lifeId))] : []),
    ],
    cursor: encodeCursor(log.head(lifeId)),
    wake_reason: reason,
    dropped_events: since.dropped,
    untrusted_world_text: {
      ...worldText(since.events, { wakingSeqs }),
      ...(view.untrusted.signs?.length ? { signs: view.untrusted.signs } : {}),
    },
    note: WORLD_TEXT_NOTE,
  };
  const fitted = fitResult(result, deps.maxResultBytes ?? MAX_RESULT_BYTES, wakingSeqs);
  // fitResult cuts events only, so no snapshot section is cut here; a cut one would never be unchanged.
  if (!peek) {
    applyWaitDelta(
      state.sent,
      {
        lifeId,
        session: req.session,
        cursor: req.cursor,
        resultCursor: result.cursor,
        trimmed: { unlocked_recipes: false, notable_blocks: false },
      },
      fitted.snapshot,
      waitDeltaOn(deps.waitDelta, lifeId),
    );
  }
  return { ok: true, result: fitted };
}

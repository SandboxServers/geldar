import type { Snapshot } from '@geldar/contract';
import { FakeClock, type SimEvent } from '@geldar/mcp-mock';
import { describe, expect, it, vi } from 'vitest';
import { RingEventLog } from '../events/player-log.ts';
import type { FailureTracker } from '../failures/tracker.ts';
import { createWaitState, type WaitDeps, wait } from './wait.ts';

// 0483: a person's unaddressed line wakes a wait, at most once per 10 s window.
const LIFE = 'ag_jason_01';
const SESSION = 's1';

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

function setup(): { clock: FakeClock; log: RingEventLog; deps: WaitDeps } {
  const clock = new FakeClock(0);
  const log = new RingEventLog();
  const deps: WaitDeps = {
    clock,
    keepAlive: { start: vi.fn(() => () => undefined) },
    log,
    body: { snapshot: vi.fn(async () => snapshot()) },
    budget: { balance: vi.fn(async () => 5) },
    sleeps: { read: vi.fn(async () => ({ lastSleepDay: 1, cursor: 0 })) },
    runs: new Map(),
    config: { minSpacingMs: 0, intentRunTooLongMs: 600_000 },
    state: createWaitState(),
    waitDelta: { all: true, lives: new Set() },
    failures: { observe: vi.fn(() => []) } as unknown as FailureTracker,
    pollMs: 1000,
  };
  return { clock, log, deps };
}

function snapshot(): Snapshot {
  return {
    world_time: { day: 1 },
    self: {},
    heard: [],
    events_since_last_thought: [],
    surroundings: { notable_blocks: [] },
  } as unknown as Snapshot;
}

/** A line from a person (not an agent) that does not address the agent. */
function personLine(seq: number, atMs: number): SimEvent {
  const line = {
    seq,
    tick: seq,
    atMs,
    kind: 'speech',
    addressed: false,
    human: true,
    from: 'Eve',
    text: 'follow me',
    wakeOn: null,
  };
  return line as unknown as SimEvent;
}

async function advance(clock: FakeClock, seconds: number): Promise<void> {
  for (let i = 0; i < seconds; i++) {
    await flush();
    await clock.advance(1000);
  }
  await flush();
}

describe('a person line wakes a real wait (0483)', () => {
  it('wakes with human_chat_nearby and starts the 10 s window', async () => {
    const { deps, log, clock } = setup();
    await log.append(LIFE, personLine(1, 0));
    const out = await wait(deps, { lifeId: LIFE, cursor: 'c_0', maxSeconds: 5, session: SESSION });
    expect(out.ok && out.result.wake_reason).toBe('human_chat_nearby');
    expect(deps.state.lastHumanChatWakeMs.get(LIFE)).toBe(clock.nowMs());
  });

  it('a second person line inside the window waits for the window end, not the timeout', async () => {
    const { deps, log, clock } = setup();
    await log.append(LIFE, personLine(1, 0));
    const first = await wait(deps, {
      lifeId: LIFE,
      cursor: 'c_0',
      maxSeconds: 60,
      session: SESSION,
    });
    expect(first.ok && first.result.wake_reason).toBe('human_chat_nearby');
    const cursor = first.ok ? first.result.cursor : 'c_0';
    await log.append(LIFE, personLine(2, 2000));
    let done = false;
    const second = wait(deps, { lifeId: LIFE, cursor, maxSeconds: 60, session: SESSION });
    second.then(() => {
      done = true;
    });
    await advance(clock, 9);
    expect(done).toBe(false);
    await advance(clock, 2);
    const woke = await second;
    expect(woke.ok && woke.result.wake_reason).toBe('human_chat_nearby');
    expect(clock.nowMs()).toBeGreaterThanOrEqual(10_000);
    expect(clock.nowMs()).toBeLessThan(20_000);
  });

  it('a peek does not start the window', async () => {
    const { deps, log } = setup();
    await log.append(LIFE, personLine(1, 0));
    const peek = await wait(deps, { lifeId: LIFE, cursor: 'c_0', maxSeconds: 5, peek: true });
    expect(peek.ok && peek.result.wake_reason).toBe('human_chat_nearby');
    expect(deps.state.lastHumanChatWakeMs.get(LIFE)).toBeUndefined();
  });
});

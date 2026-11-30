import type { MindEvent } from '@geldar/player-core/src/ports/body.ts';
import { describe, expect, it } from 'vitest';
import { mapMindEvent } from '../mapper.ts';
import type { MapContext } from './types.ts';

const LIFE = 'ag_jason_01';

function ctx(): MapContext {
  return { identity: { name: 'Jason', username: LIFE }, runs: new Map() };
}

/** A speech Mind event from `from`; the cast is for the fixture only, as in handler-registry.test.ts. */
function speech(from: string, text = 'follow me'): MindEvent {
  const payload = { from, text, distance: 3, own: false };
  return {
    type: 'speech',
    payload,
    eventId: `evt-speech-${from}`,
    lifeId: LIFE,
    tick: 100,
    day: 1,
    at: '2026-11-09T10:00:00.000Z',
  } as unknown as MindEvent;
}

type MappedSpeech = { kind: string; human?: boolean; addressed?: boolean; from?: string };

describe('speech handler: human (0483)', () => {
  it('a person (a name that is not an agent) is a human line', () => {
    const [line] = mapMindEvent(speech('Eve'), 5, ctx()) as unknown as MappedSpeech[];
    expect(line?.kind).toBe('speech');
    expect(line?.human).toBe(true);
    expect(line?.from).toBe('Eve');
  });

  it('the display name of an agent that has spoken is not a human line (0483 wiring)', () => {
    mapMindEvent(speech('ag_turbored_01'), 5, ctx());
    const [line] = mapMindEvent(speech('TurboRed'), 5, ctx()) as unknown as MappedSpeech[];
    expect(line?.human).toBe(false);
  });

  it('an agent player name is not a human line', () => {
    const [line] = mapMindEvent(speech('ag-jason-01'), 5, ctx()) as unknown as MappedSpeech[];
    expect(line?.human).toBe(false);
  });
});

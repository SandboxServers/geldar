import { describe, expect, it } from 'vitest';
import { AgentDisplayNames, isAgentPlayer } from './config.ts';

describe('isAgentPlayer', () => {
  it('an agent player name derives to an ag_ life id', () => {
    expect(isAgentPlayer('ag-jason-01')).toBe(true);
    expect(isAgentPlayer('ag-turbored-01')).toBe(true);
  });

  it('a person name, or a name without the agent shape, is not an agent', () => {
    expect(isAgentPlayer('Eve')).toBe(false);
    expect(isAgentPlayer('ag-jason')).toBe(false);
    expect(isAgentPlayer('ag-jason-1')).toBe(false);
  });

  it('a display name of an ag_ life id that has spoken is an agent, in any case', () => {
    const names = new AgentDisplayNames();
    names.note('ag_turbored_01');
    names.note('ag_turboblue_01');
    expect(isAgentPlayer('TurboRed', names)).toBe(true);
    expect(isAgentPlayer('turbored', names)).toBe(true);
    expect(isAgentPlayer('TURBOBLUE', names)).toBe(true);
  });

  it('a display name never seen as a life id is a person, even when its shape matches', () => {
    const names = new AgentDisplayNames();
    names.note('ag_turbored_01');
    expect(isAgentPlayer('Cadacious', names)).toBe(false);
    expect(isAgentPlayer('TurboRed')).toBe(false);
    expect(isAgentPlayer('Bob', names)).toBe(false);
  });

  it('a name that is not an ag_ life id is not remembered', () => {
    const names = new AgentDisplayNames();
    names.note('Cadacious');
    names.note('ag-jason');
    expect(names.knows('Cadacious')).toBe(false);
    expect(names.knows('jason')).toBe(false);
  });

  it('a name noted again is refreshed, so the true oldest is evicted (0483)', () => {
    // 255 names, not 256: at the cap a re-note evicts and re-adds the same name, which hides a missing refresh.
    const names = new AgentDisplayNames();
    for (let i = 0; i < 255; i++) names.note(`ag_p${i}x_01`);
    names.note('ag_p0x_01');
    names.note('ag_p255x_01');
    names.note('ag_p256x_01');
    expect(names.knows('p0x')).toBe(true);
    expect(names.knows('p1x')).toBe(false);
    expect(names.knows('p255x')).toBe(true);
    expect(names.knows('p256x')).toBe(true);
  });

  it('remembers at most 256 display names and drops the oldest', () => {
    const names = new AgentDisplayNames();
    for (let i = 0; i < 257; i++) names.note(`ag_p${i}x_01`);
    expect(names.knows('p0x')).toBe(false);
    expect(names.knows('p1x')).toBe(true);
    expect(names.knows('p256x')).toBe(true);
  });
});

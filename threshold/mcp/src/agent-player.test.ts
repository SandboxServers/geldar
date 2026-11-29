import { describe, expect, it } from 'vitest';
import { isAgentPlayer } from './config.ts';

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
});

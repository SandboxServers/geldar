import { isAgentPlayer } from '../../config.ts';
import { isAddressedLine } from '../speech.ts';
import { defineMindHandler } from './types.ts';

/** A heard line, addressed to the agent or overheard. The agent's own lines are no news. */
export const speechHandler = defineMindHandler('speech', (event, base, ctx) => {
  const p = event.payload;
  if (p.own) return [];
  const addressed = isAddressedLine(p.from, p.text, ctx.identity);
  // The Body delivers a speech event only from inside proximity-chat range (spec 1835), so receiving it is the range test.
  const human = !isAgentPlayer(p.from);
  return [{ ...base, kind: 'speech', addressed, human, from: p.from, text: p.text }];
});

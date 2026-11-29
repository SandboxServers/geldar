import { isAgentPlayer } from '../../config.ts';
import { isAddressedLine } from '../speech.ts';
import { defineMindHandler } from './types.ts';

/** A heard line, addressed to the agent or overheard. The agent's own lines are no news. */
export const speechHandler = defineMindHandler('speech', (event, base, ctx) => {
  const p = event.payload;
  if (p.own) return [];
  const addressed = isAddressedLine(p.from, p.text, ctx.identity);
  // On Paper the plugin cut (0198) limits speech to proximity-chat range. On NeoForge the Body sends every
  // line it hears, so a person's line there is not range-tested (0483).
  const human = !isAgentPlayer(p.from);
  return [{ ...base, kind: 'speech', addressed, human, from: p.from, text: p.text }];
});

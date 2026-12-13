/** Made-up events and settings for notify's tests. No real names. */
import { parseSettings } from '../settings.ts';
import { ME, REPO } from '../poll/fixtures.ts';
import type { EventType, PollEvent } from '../poll/types.ts';

/** One event of a kind, on the fixture PR, at a given time. */
export function event(type: EventType, over: Partial<PollEvent> = {}): PollEvent {
  return {
    id: `PR_1:${type}:${over.at ?? 'k'}`,
    type,
    at: '2026-01-05T10:00:00Z',
    repo: REPO,
    number: 1,
    url: 'https://example.test/example-org/app/pull/1',
    title: 'Fix date picker overflow',
    role: 'mine',
    detail: type === 'could_not_run' ? { reason: 'network', message: 'induced' } : {},
    ...over,
  };
}

/** Settings watching the fixture repo, with the day from 08:00 to 19:00. */
export const settingsFor = (stateDir: string) => parseSettings({ who: ME, state: { dir: stateDir }, watch: { repos: [REPO] } });

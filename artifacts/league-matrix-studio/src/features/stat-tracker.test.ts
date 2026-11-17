import assert from 'node:assert/strict';
import test from 'node:test';
import { act, create, type ReactTestRendererNode } from 'react-test-renderer';
import { createElement } from 'react';
import { Router } from 'wouter';
import { GameOutcomePicker } from './tracker-completion-dialog';
import { TrackerEndGameChoices } from './tracker-end-game-choices';
import { TrackerHubNavigation } from './tracker-hub-navigation';
import { SoccerPeriodChoice } from './tracker-period-controls';

import {
  addFootballPassReception,
  addStatEvent,
  applyFinalGameCorrection,
  advanceGamePeriod,
  adjustYardValue,
  adjustScore,
  buildGameReport,
  clearStoredTrackerSyncFailure,
  clearStoredTrackerConflict,
  countStatEventsByAttribution,
  createAthleteResultGame,
  createGameSession,
  endGame,
  pauseGame,
  resumeGame,
  getGameOutcome,
  getGamePhaseLabel,
  getPreferredTrackerSport,
  getTrackerSportForProfile,
  getTrackerSportForSession,
  getTrackerConflict,
  hasDivergentCorrectedFinalHistory,
  getTrackerSyncRecovery,
  getTrackerStorageKeys,
  getTrackerFavoriteStorageKey,
  getFootballYardMetricId,
  getSportRule,
  isAthleteStatAssigned,
  isTrackerRevisionConflict,
  migrateLegacyTrackerStorage,
  mergeTrackerData,
  normalizeTrackerData,
  reconcileTrackerDataForSync,
  readStoredActiveGame,
  readStoredTrackerConflict,
  readStoredTrackerSyncFailure,
  readStoredTrackerFavorites,
  readStoredTrackerData,
  saveStoredActiveGame,
  saveStoredTrackerConflict,
  saveStoredTrackerSyncFailure,
  saveStoredTrackerFavorites,
  seasonTotals,
  seasonYardTotals,
  setFootballPossessionSide,
  syncTrackerDataToCloud,
  trackerPayload,
  trackerSaveStatusMessage,
  trackerSaveErrorMessage,
  updateStatEventAttribution,
  updateStatEventYards,
  undoStatEvent,
  undoLastStatEvent,
} from './stat-tracker';
import {
  getNextScheduledGame,
  AthleteResultPanel,
  LiveTrackerGame,
  persistScheduledGameStatus,
  readLocalTrackerSession,
  subscribeToTrackerOnlineRetry,
} from './stat-tracker-page';
import { GameReportView } from './stat-tracker-game-report';
import { copyStatTrackerShareUrl, toStatTrackerShareInput } from './stat-tracker-share';
import { readScheduleDraft, scheduleStorageKey, type ScheduleDraft } from './schedule-draft';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test('supporter link copy falls back when the browser clipboard rejects the write', async () => {
  let selected = 0;
  let focused = 0;
  let fallbackCalls = 0;
  const input = {
    focus: () => { focused++; },
    select: () => { selected++; },
  } as HTMLInputElement;
  const copied = await copyStatTrackerShareUrl(
    'https://pixlsports.com/live/example',
    input,
    { writeText: async () => { throw new Error('Clipboard permission denied'); } },
    () => { fallbackCalls++; return true; },
  );
  assert.equal(copied, true);
  assert.equal(focused, 2);
  assert.equal(selected, 2);
  assert.equal(fallbackCalls, 1);
});

test('supporter link copy reports failure when neither clipboard method works', async () => {
  const input = { focus: () => {}, select: () => {} } as HTMLInputElement;
  const copied = await copyStatTrackerShareUrl(
    'https://pixlsports.com/live/example',
    input,
    { writeText: async () => { throw new Error('Clipboard permission denied'); } },
    () => false,
  );
  assert.equal(copied, false);
});

function createMemoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
    has: (key: string) => values.has(key),
  };
}

test('tracker favorites persist separately for each account and sport', () => {
  const storage = createMemoryStorage();
  const accountId = 'favorite-account';
  const validBasketballIds = getSportRule('basketball').stats
    .filter((item) => !item.liveHidden)
    .map((item) => item.id);
  const game = endGame(addStatEvent(createGameSession('basketball', {}), 'rebound'));
  storage.setItem(getTrackerStorageKeys(accountId).history, JSON.stringify({ version: 1, games: [game] }));
  const historyBefore = readStoredTrackerData(storage, accountId);

  saveStoredTrackerFavorites(
    storage,
    accountId,
    'basketball',
    ['rebound', 'assist', 'rebound', 'unknown'],
    validBasketballIds,
  );

  assert.deepEqual(
    readStoredTrackerFavorites(storage, accountId, 'basketball', validBasketballIds),
    ['rebound', 'assist'],
  );
  assert.deepEqual(readStoredTrackerFavorites(storage, 'another-account', 'basketball', validBasketballIds), []);
  assert.deepEqual(readStoredTrackerFavorites(storage, accountId, 'soccer', ['goal', 'shot-on-target']), []);
  storage.setItem(getTrackerFavoriteStorageKey(accountId, 'football'), JSON.stringify(['pass-reception']));
  assert.deepEqual(
    readStoredTrackerFavorites(storage, accountId, 'football', ['pass-yard', 'reception', 'rush-yard']),
    ['pass-yard', 'reception'],
    'a saved combined favorite becomes separate Pass and Reception favorites',
  );
  assert.notEqual(
    getTrackerFavoriteStorageKey(accountId, 'basketball'),
    getTrackerFavoriteStorageKey(accountId, 'soccer'),
  );
  assert.deepEqual(readStoredTrackerData(storage, accountId), historyBefore);
});

function renderedText(renderer: { toJSON: () => ReactTestRendererNode | ReactTestRendererNode[] | null }): string {
  const visit = (node: ReactTestRendererNode | ReactTestRendererNode[] | null): string => {
    if (node === null) return '';
    if (typeof node === 'string') return node;
    if (Array.isArray(node)) return node.map(visit).join('');
    return (node.children ?? []).map(visit).join('');
  };
  return visit(renderer.toJSON());
}

test('athlete result capture preserves final score, notes, and athlete attribution without deriving score from stats', () => {
  const completed = createAthleteResultGame('basketball', {
    date: '2026-09-24',
    opponent: 'Northside',
    score: 52,
    opponentScore: 48,
    notes: 'Hit the go-ahead shot.',
    stats: { 'three-point': 3, rebound: 5 },
  }, new Date('2026-09-24T20:00:00.000Z'));

  assert.equal(completed.status, 'final');
  assert.equal(completed.score, 52);
  assert.equal(completed.opponentScore, 48);
  assert.equal(completed.notes, 'Hit the go-ahead shot.');
  assert.deepEqual(completed.stats, { 'three-point': 3, rebound: 5 });
  assert.equal(completed.events.length, 8);
  assert.ok(completed.events.every((event) => event.attribution === 'athlete'));
  assert.equal(completed.scoreRecorded, true);
  assert.equal(completed.startedAt, '2026-09-24T20:00:00.000Z');
  assert.equal(completed.endedAt, '2026-09-24T20:00:00.000Z');
});

test('explicit final-score choices preserve a real 0–0 tie through tracker normalization', () => {
  const now = new Date('2026-09-24T20:00:00.000Z');
  const unenteredScore = endGame(createGameSession('basketball', { opponent: 'Northside' }, now), now, false);
  const recordedTie = endGame(createGameSession('basketball', { opponent: 'Westview' }, now), now, true);
  const adjustedScore = adjustScore(createGameSession('basketball', {}, now), 'athlete', 1);

  assert.equal(unenteredScore.scoreRecorded, false);
  assert.equal(recordedTie.scoreRecorded, true);
  assert.deepEqual([recordedTie.score, recordedTie.opponentScore], [0, 0]);
  assert.equal(adjustedScore.scoreRecorded, true);

  const stored = normalizeTrackerData({ version: 1, games: [unenteredScore, recordedTie, adjustedScore] });
  assert.deepEqual(stored.games.map((game) => game.scoreRecorded), [false, true, true]);
  assert.equal(trackerPayload(stored).games[1].scoreRecorded, true);
});

test('a manually marked result survives saving even when no score was recorded', () => {
  const game = endGame({
    ...createGameSession('basketball', { opponent: 'Northside' }),
    outcome: 'win',
  });
  const stored = normalizeTrackerData({ version: 1, games: [game] });
  assert.equal(stored.games[0].scoreRecorded, false);
  assert.equal(stored.games[0].outcome, 'win');
  assert.equal(getGameOutcome(stored.games[0]), 'win');
  assert.equal(getGameOutcome(endGame(createGameSession('basketball', {}))), null);
  assert.equal(getGameOutcome(endGame(createGameSession('basketball', {}), new Date(), true)), 'tie');
  const markedLoss = endGame({
    ...createGameSession('basketball', {}),
    score: 10,
    opponentScore: 7,
    scoreRecorded: true,
    outcome: 'loss',
  });
  assert.equal(getGameOutcome(normalizeTrackerData({ version: 1, games: [markedLoss] }).games[0]), 'loss');
});

test('choosing no final score keeps recorded plays, stat totals, and attribution after local save and reload', () => {
  const now = new Date('2026-09-26T20:00:00.000Z');
  let live = createGameSession('basketball', { opponent: 'Northside' }, now);
  live = addStatEvent(live, 'rebound', now, 0, 'athlete');
  live = addStatEvent(live, 'assist', now, 0, 'team');
  live = adjustScore(live, 'athlete', 8);
  assert.equal(live.scoreRecorded, true);
  const beforeStats = structuredClone(live.stats);
  const beforeEvents = structuredClone(live.events);
  const completed = endGame({ ...live, outcome: 'win' }, now, false);
  assert.equal(completed.scoreRecorded, false);
  assert.equal(completed.score, 8);
  assert.deepEqual(completed.stats, beforeStats);
  assert.deepEqual(completed.events, beforeEvents);

  const storage = createMemoryStorage();
  storage.setItem(getTrackerStorageKeys('scoreless-account').history, JSON.stringify({ version: 1, games: [completed] }));
  const restored = readStoredTrackerData(storage, 'scoreless-account');
  assert.deepEqual(restored.games[0].stats, beforeStats);
  assert.deepEqual(restored.games[0].events, beforeEvents);
  assert.deepEqual(trackerPayload(restored).games[0].stats, beforeStats);
  assert.deepEqual(seasonTotals(restored.games, 'basketball').stats, beforeStats);
  assert.equal(restored.games[0].scoreRecorded, false);
});

test('a newer cloud correction cannot erase extra offline plays from a scoreless final on load or save', () => {
  const now = new Date('2026-09-26T20:00:00.000Z');
  const original = addStatEvent(createGameSession('basketball', {}, now), 'rebound', now, 0, 'athlete');
  const cloudFinal = applyFinalGameCorrection(endGame(original, now, false), {
    scoreRecorded: false,
    score: 0,
    opponentScore: 0,
    outcome: null,
    stats: { rebound: 2 },
    athleteStats: { rebound: 1 },
  }, new Date('2026-09-27T20:00:00.000Z'));
  const localFinal = endGame(addStatEvent(original, 'assist', now, 0, 'team'), now, false);
  const localData = { version: 1 as const, games: [localFinal] };
  const cloudData = { version: 1 as const, games: [cloudFinal] };
  const project = { id: 'project-1', revision: 2, project: trackerPayload(cloudData) };
  assert.equal(hasDivergentCorrectedFinalHistory(localData, cloudData), true);
  const loaded = mergeTrackerData(localData, cloudData);
  assert.deepEqual(loaded.games[0].events, localFinal.events);
  assert.deepEqual(loaded.games[0].stats, { rebound: 1, assist: 1 });
  let conflict: ReturnType<typeof getTrackerConflict> = null;
  assert.throws(() => reconcileTrackerDataForSync(loaded, project), (error) => {
    conflict = getTrackerConflict(error, loaded);
    return Boolean(conflict);
  });
  assert.deepEqual(conflict?.localData.games[0].events, localFinal.events);
  assert.deepEqual(conflict?.cloudData.games[0].finalCorrection, cloudFinal.finalCorrection);
  assert.deepEqual(reconcileTrackerDataForSync(loaded, project, 'local').games[0].events, localFinal.events);
  assert.deepEqual(reconcileTrackerDataForSync(cloudData, project, 'cloud').games[0].finalCorrection, cloudFinal.finalCorrection);
});

test('corrects an older final game without changing its event history and round trips normalized correction data', () => {
  const now = new Date('2026-09-25T20:00:00.000Z');
  const withPlay = addFootballPassReception(
    createGameSession('football', { opponent: 'Northside', trackYards: true }, now),
    now,
    18,
    'athlete',
  );
  const finished = endGame(withPlay, now, true);
  const originalEvents = structuredClone(finished.events);
  const corrected = applyFinalGameCorrection(finished, {
    score: 21,
    opponentScore: 14,
    scoreRecorded: true,
    outcome: 'win',
    stats: { 'pass-yard': 3, reception: 1, touchdown: 2 },
    athleteStats: { 'pass-yard': 2, reception: 1, touchdown: 1 },
  }, now);

  assert.deepEqual(corrected.events, originalEvents);
  assert.deepEqual(corrected.events.map(({ playId }) => playId), originalEvents.map(({ playId }) => playId));
  assert.deepEqual(corrected.stats, { 'pass-yard': 3, reception: 1, touchdown: 2 });
  assert.deepEqual(countStatEventsByAttribution(corrected, ['pass-yard', 'reception']), { team: 1, athlete: 3 });
  assert.equal(corrected.score, 21);
  assert.equal(corrected.outcome, 'win');
  assert.deepEqual(corrected.finalCorrection, {
    athleteStats: { 'pass-yard': 2, reception: 1, touchdown: 1 },
    correctedAt: now.toISOString(),
  });
  const restored = normalizeTrackerData({ version: 1, games: [corrected] }).games[0]!;
  assert.deepEqual(restored.finalCorrection, corrected.finalCorrection);
  assert.deepEqual(restored.events, originalEvents);
  assert.equal(seasonTotals([restored], 'football').score, 21);
});

test('athlete stat choices survive normalization across sports and enable only selected taps', () => {
  const configured = createGameSession('football', {
    opponent: 'Northside',
    athleteAssignedStatIds: ['touchdown', 'pass-reception', 'unknown-stat'],
  });
  const restored = normalizeTrackerData({
    version: 1,
    games: [configured],
  }).games[0]!;

  assert.deepEqual(restored.athleteAssignedStatIds, ['touchdown', 'pass-reception']);
  assert.equal(isAthleteStatAssigned(restored, 'touchdown'), true);
  assert.equal(isAthleteStatAssigned(restored, 'pass-yard'), true);
  assert.equal(isAthleteStatAssigned(restored, 'reception'), true);
  assert.equal(isAthleteStatAssigned(restored, 'tackle'), false);
  assert.equal(isAthleteStatAssigned(createGameSession('football', {}), 'tackle'), true, 'legacy games retain their existing athlete tap access');

  const basketball = createGameSession('basketball', {
    athleteAssignedStatIds: ['three-point', 'single', 'unknown-stat'],
  });
  const restoredBasketball = normalizeTrackerData({ version: 1, games: [basketball] }).games[0]!;
  assert.deepEqual(restoredBasketball.athleteAssignedStatIds, ['three-point']);
  assert.equal(isAthleteStatAssigned(restoredBasketball, 'three-point'), true);
  assert.equal(isAthleteStatAssigned(restoredBasketball, 'rebound'), false);
  assert.equal(isAthleteStatAssigned(createGameSession('basketball', {}), 'rebound'), true, 'legacy games in other sports retain existing controls');
});

test('football Incomplete is a zero-point team and athlete stat', () => {
  const incomplete = getSportRule('football').stats.find(({ id }) => id === 'incomplete');
  assert.deepEqual(incomplete, {
    id: 'incomplete',
    label: 'Incomplete',
    shortLabel: 'INCOMP',
    points: 0,
    featured: true,
    liveHidden: false,
  });

  let game = createGameSession('football', { athleteAssignedStatIds: ['incomplete'] });
  game = addStatEvent(game, 'incomplete', new Date('2026-09-17T12:01:00Z'), 0, 'team');
  game = addStatEvent(game, 'incomplete', new Date('2026-09-17T12:02:00Z'), 0, 'athlete');

  assert.equal(game.stats.incomplete, 2);
  assert.deepEqual(game.events.map(({ statId, attribution }) => ({ statId, attribution })), [
    { statId: 'incomplete', attribution: 'team' },
    { statId: 'incomplete', attribution: 'athlete' },
  ]);
  assert.equal(game.score, 0);
});

test('final correction rejects nonfinal games, invalid stats, athlete overages, and incoherent scores', () => {
  const now = new Date('2026-09-25T20:00:00.000Z');
  const live = createGameSession('basketball', {}, now);
  const final = endGame(live, now);
  const input = {
    score: 3,
    opponentScore: 2,
    scoreRecorded: true,
    outcome: 'win' as const,
    stats: { assist: 2 },
    athleteStats: { assist: 1 },
  };
  assert.throws(() => applyFinalGameCorrection(live, input, now), /Only final games/);
  assert.throws(() => applyFinalGameCorrection(final, { ...input, stats: { madeup: 2 } }, now), /not valid/);
  assert.throws(() => applyFinalGameCorrection(final, { ...input, stats: { assist: 1.5 } }, now), /integer/);
  assert.throws(() => applyFinalGameCorrection(final, { ...input, athleteStats: { assist: 3 } }, now), /cannot exceed/);
  assert.throws(() => applyFinalGameCorrection(final, { ...input, outcome: 'loss' }, now), /match the recorded score/);
});

test('an unrecorded corrected score can preserve a manual result without fabricating a score', () => {
  const now = new Date('2026-09-25T20:00:00.000Z');
  const final = endGame(createGameSession('basketball', {}, now), now, false);
  const corrected = applyFinalGameCorrection(final, {
    score: 0,
    opponentScore: 0,
    scoreRecorded: false,
    outcome: 'loss',
    stats: {},
    athleteStats: {},
  }, now);
  assert.equal(corrected.scoreRecorded, false);
  assert.equal(corrected.score, 0);
  assert.equal(corrected.opponentScore, 0);
  assert.equal(corrected.outcome, 'loss');
  assert.equal(getGameOutcome(corrected), 'loss');
});

test('supporters can explicitly choose any game result', () => {
  const selections: string[] = [];
  let renderer: ReturnType<typeof create>;
  act(() => { renderer = create(createElement(GameOutcomePicker, { value: null, onChange: (value) => { if (value) selections.push(value); } })); });
  for (const result of ['win', 'loss', 'tie']) {
    act(() => { renderer.root.findByProps({ 'data-testid': `button-game-outcome-${result}` }).props.onClick(); });
  }
  assert.deepEqual(selections, ['win', 'loss', 'tie']);
  act(() => renderer.unmount());
});

test('end-game choices distinguish an unentered score, a real 0–0, and a conflicting result', () => {
  let includeFinalScore = false;
  let manualOutcome: 'win' | 'loss' | 'tie' | null = null;
  const view = () => createElement(TrackerEndGameChoices, {
    score: 0,
    opponentScore: 0,
    includeFinalScore,
    onIncludeFinalScoreChange: (value: boolean) => { includeFinalScore = value; },
    manualOutcome,
    onManualOutcomeChange: (value: 'win' | 'loss' | 'tie' | null) => { manualOutcome = value; },
  });
  let renderer!: ReturnType<typeof create>;
  act(() => { renderer = create(view()); });

  const noScore = renderer.root.findByProps({ 'data-testid': 'radio-final-score-no' });
  const finalScore = renderer.root.findByProps({ 'data-testid': 'radio-final-score-yes' });
  assert.equal(noScore.props.checked, true);
  assert.equal(finalScore.props.checked, false);
  assert.equal(noScore.props.name, finalScore.props.name);
  assert.match(renderedText(renderer), /Is the scoreboard showing the final score\?/);
  assert.match(renderedText(renderer), /no result selected · no final score recorded/);

  act(() => {
    renderer.root.findByProps({ 'data-testid': 'button-game-outcome-win' }).props.onClick();
    renderer.update(view());
  });
  assert.match(renderedText(renderer), /Win result · no final score recorded/);
  const summary = renderer.root.findByProps({ 'data-testid': 'tracker-end-summary' });
  assert.equal(summary.props.role, 'status');
  assert.match(summary.props.className, /bg-\[#102B4D\].*text-white/);
  const outcomePicker = renderer.root.findByProps({ 'data-testid': 'game-outcome-picker' });
  assert.match(outcomePicker.props.className, /bg-\[#102B4D\]/);
  assert.match(outcomePicker.findByType('legend').props.className, /text-white/);
  const resultButton = renderer.root.findByProps({ 'data-testid': 'button-game-outcome-win' });
  assert.match(resultButton.props.className, /bg-\[#173A60\].*text-white/);
  assert.match(resultButton.props.className, /border-\[#9BB9D7\]/);
  assert.match(resultButton.props.className, /aria-pressed:bg-\[#1F70D8\].*aria-pressed:text-white/);
  assert.match(resultButton.props.className, /disabled:opacity-100.*disabled:\[-webkit-text-fill-color:#F8FAFC\]/);
  assert.match(outcomePicker.findAllByType('button').at(-1)!.props.className, /text-white/);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'tracker-score-result-warning' }).length, 0);

  act(() => {
    renderer.root.findByProps({ 'data-testid': 'radio-final-score-yes' }).props.onChange();
    renderer.update(view());
  });
  assert.match(renderedText(renderer), /Win result · final score 0–0/);
  assert.match(renderedText(renderer), /scoreboard says Tie, but you selected Win.*Both will be saved as shown/);
  const warning = renderer.root.findByProps({ 'data-testid': 'tracker-score-result-warning' });
  assert.equal(warning.props.role, 'alert');
  assert.match(warning.props.className, /bg-\[#55320E\].*text-white/);
  const saved = endGame({ ...createGameSession('basketball', {}), outcome: manualOutcome! }, new Date(), includeFinalScore);
  assert.equal(saved.scoreRecorded, true);
  assert.equal(getGameOutcome(saved), 'win');

  act(() => {
    renderer.root.findByProps({ 'data-testid': 'radio-final-score-no' }).props.onChange();
    renderer.update(view());
  });
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'tracker-score-result-warning' }).length, 0);
  assert.match(renderedText(renderer), /Win result · no final score recorded/);
  act(() => renderer.unmount());
});

test('advancing the period labels later plays correctly for each sport', () => {
  const soccer = createGameSession('soccer', { soccerPeriodFormat: 'quarters' });
  assert.equal(getGamePhaseLabel(soccer), 'Quarter');
  const second = advanceGamePeriod(soccer);
  assert.equal(soccer.period, 1);
  assert.equal(second.period, 2);
  assert.equal(addStatEvent(second, 'goal').events[0].period, 2);
  assert.equal(getGamePhaseLabel(createGameSession('soccer', { soccerPeriodFormat: 'halves' })), 'Half');
  assert.equal(getGamePhaseLabel(createGameSession('soccer', {})), 'Half');
  for (const [sport, label] of [
    ['basketball', 'Quarter'], ['football', 'Quarter'],
    ['baseball', 'Inning'], ['softball', 'Inning'], ['volleyball', 'Set'],
  ] as const) {
    const game = createGameSession(sport, {});
    assert.equal(getGamePhaseLabel(game), label);
    assert.equal(advanceGamePeriod(game).period, 2);
  }
  const pending = createGameSession('soccer', { soccerPeriodFormat: null });
  assert.equal(advanceGamePeriod(pending), pending);
  assert.equal(advanceGamePeriod(endGame(soccer)).period, 1);
  assert.equal(normalizeTrackerData({ version: 1, games: [endGame(second)] }).games[0].soccerPeriodFormat, 'quarters');
  const storage = createMemoryStorage();
  saveStoredActiveGame(storage, 'soccer-account', second);
  const restored = readStoredActiveGame(storage, 'soccer-account');
  assert.equal(restored?.period, 2);
  assert.equal(restored && getGamePhaseLabel(restored), 'Quarter');
});

test('soccer format choice asks for halves or quarters', () => {
  const choices: string[] = [];
  let renderer!: ReturnType<typeof create>;
  act(() => { renderer = create(createElement(SoccerPeriodChoice, { value: null, onChange: (value) => choices.push(value) })); });
  for (const format of ['halves', 'quarters']) {
    act(() => { renderer.root.findByProps({ 'data-testid': `button-soccer-period-${format}` }).props.onClick(); });
  }
  assert.deepEqual(choices, ['halves', 'quarters']);
  act(() => renderer.unmount());
});

test('athlete result panel defaults to result entry, supports skipping stats, and keeps advanced team stats separate', () => {
  let savedCapture: Parameters<React.ComponentProps<typeof AthleteResultPanel>['onSave']>[0] | null = null;
  let openedAdvanced = false;
  let renderer!: ReturnType<typeof create>;

  act(() => {
    renderer = create(createElement(AthleteResultPanel, {
      athleteName: 'Jordan Lee',
      teamName: 'Falcons',
      rule: getSportRule('basketball'),
      date: '2026-09-24',
      opponent: 'Northside',
      notes: 'Great finish.',
      saving: false,
      onDateChange: () => {},
      onOpponentChange: () => {},
      onNotesChange: () => {},
      onSave: (capture) => { savedCapture = capture; },
      onOpenAdvanced: () => { openedAdvanced = true; },
    }));
  });

  assert.ok(renderer.root.findByProps({ 'data-testid': 'athlete-result-panel' }));
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'athlete-result-stat-fields' }).length, 0);
  assert.match(renderedText(renderer), /Optional athlete stats/);

  act(() => renderer.root.findByProps({ 'data-testid': 'button-add-athlete-stats' }).props.onClick());
  assert.ok(renderer.root.findByProps({ 'data-testid': 'input-athlete-result-stat-three-point' }));
  act(() => renderer.root.findByProps({ 'data-testid': 'input-athlete-result-stat-three-point' }).props.onChange({ currentTarget: { value: '4' } }));
  act(() => renderer.root.findByProps({ 'data-testid': 'button-skip-athlete-stats' }).props.onClick());
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'athlete-result-stat-fields' }).length, 0);
  assert.match(renderedText(renderer), /Stats skipped/);

  act(() => renderer.root.findByProps({ 'data-testid': 'button-save-athlete-result' }).props.onClick());
  assert.deepEqual(savedCapture, {
    date: '2026-09-24',
    opponent: 'Northside',
    score: 0,
    opponentScore: 0,
    notes: 'Great finish.',
    stats: {},
  });

  act(() => renderer.root.findByProps({ 'data-testid': 'button-open-advanced-team-stats' }).props.onClick());
  assert.equal(openedAdvanced, true);
});

test('live stat favorites move above other stats without changing stat recording or expansion', () => {
  const rule = getSportRule('basketball');
  const nonFeatured = rule.stats.find((item) => !item.featured && !item.liveHidden)!;
  let game = createGameSession('basketball', { opponent: 'Northside' });
  let favoriteStatIds = ['rebound'];
  let showAllStats = false;
  let renderer!: ReturnType<typeof create>;
  const renderGame = () => createElement(LiveTrackerGame, {
    currentGame: game,
    rule,
    athleteName: 'Jordan',
    teamName: 'Falcons',
    displayStats: rule.stats.filter((item) => !item.liveHidden && (showAllStats || item.featured)),
    showAllStats,
    favoriteStatIds,
    onToggleFavorite: (statId) => {
      favoriteStatIds = favoriteStatIds.includes(statId)
        ? favoriteStatIds.filter((id) => id !== statId)
        : [...favoriteStatIds, statId];
    },
    saving: false,
    captureNotice: '',
    onCapture: () => {},
    onGameChange: (nextGame) => { game = nextGame; },
    onToggleShowAllStats: () => { showAllStats = !showAllStats; },
    onLeaveGame: () => {},
    onEndGame: () => {},
  });
  act(() => { renderer = create(renderGame()); });

  const cardIds = () => renderer.root
    .findAll((node) => String(node.props['data-testid'] ?? '').startsWith('live-stat-card-'))
    .map((node) => node.props['data-testid'] as string);
  const expectedInitialOrder = [
    'live-stat-card-rebound',
    ...rule.stats
      .filter((item) => item.featured && !item.liveHidden && item.id !== 'rebound')
      .map((item) => `live-stat-card-${item.id}`),
  ];
  assert.deepEqual(cardIds(), expectedInitialOrder);
  assert.equal(renderer.root.findByProps({ 'data-testid': 'live-stat-group-favorites' })
    .findAllByProps({ 'data-testid': 'live-stat-card-rebound' }).length, 1);
  assert.equal(renderer.root.findByProps({ 'data-testid': 'live-stat-group-other' })
    .findAllByProps({ 'data-testid': 'live-stat-card-rebound' }).length, 0);

  act(() => {
    renderer.root.findByProps({ 'data-testid': 'button-toggle-show-all-stats' }).props.onClick();
    renderer.update(renderGame());
  });
  assert.equal(showAllStats, true);
  assert.equal(renderer.root.findByProps({ 'data-testid': 'live-stat-group-other' })
    .findAllByProps({ 'data-testid': `live-stat-card-${nonFeatured.id}` }).length, 1);

  act(() => {
    renderer.root.findByProps({ 'data-testid': `toggle-stat-favorite-${nonFeatured.id}` }).props.onClick();
    renderer.update(renderGame());
  });
  assert.equal(renderer.root.findByProps({ 'data-testid': 'live-stat-group-favorites' })
    .findAllByProps({ 'data-testid': `live-stat-card-${nonFeatured.id}` }).length, 1);
  assert.equal(renderer.root.findByProps({ 'data-testid': 'live-stat-group-other' })
    .findAllByProps({ 'data-testid': `live-stat-card-${nonFeatured.id}` }).length, 0);

  act(() => {
    renderer.root.findByProps({ 'data-testid': 'button-toggle-show-all-stats' }).props.onClick();
    renderer.update(renderGame());
  });
  assert.equal(showAllStats, false);
  assert.equal(renderer.root.findByProps({ 'data-testid': 'live-stat-group-favorites' })
    .findAllByProps({ 'data-testid': `live-stat-card-${nonFeatured.id}` }).length, 1);
  assert.equal(renderer.root.findByProps({ 'data-testid': 'live-stat-group-other' })
    .findAllByProps({ 'data-testid': `live-stat-card-${nonFeatured.id}` }).length, 0);

  act(() => {
    renderer.root.findByProps({ 'data-testid': `toggle-stat-favorite-${nonFeatured.id}` }).props.onClick();
    renderer.update(renderGame());
  });
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'live-stat-favorites-empty' }).length, 0);
  assert.equal(cardIds().includes(`live-stat-card-${nonFeatured.id}`), false);
  act(() => {
    renderer.root.findByProps({ 'data-testid': 'toggle-stat-favorite-rebound' }).props.onClick();
    renderer.update(renderGame());
  });
  assert.ok(renderer.root.findByProps({ 'data-testid': 'live-stat-favorites-empty' }));
  assert.equal(renderer.root.findByProps({ 'data-testid': 'live-stat-group-other' })
    .findAllByProps({ 'data-testid': 'live-stat-card-rebound' }).length, 1);

  act(() => {
    renderer.root.findByProps({ 'data-testid': 'live-stat-rebound' }).props.onClick();
    renderer.root.findByProps({ 'data-testid': 'athlete-stat-target-assist' }).props.onClick();
  });
  assert.equal(game.stats.rebound, 1);
  assert.equal(game.stats.assist, 1);
  assert.deepEqual(countStatEventsByAttribution(game, ['rebound']), { team: 1, athlete: 0 });
  assert.deepEqual(countStatEventsByAttribution(game, ['assist']), { team: 0, athlete: 1 });

  act(() => {
    renderer.root.findByProps({ 'data-testid': 'button-toggle-show-all-stats' }).props.onClick();
    renderer.update(renderGame());
  });
  assert.equal(showAllStats, true);
  assert.equal(renderer.root.findByProps({ 'data-testid': 'live-stat-group-other' })
    .findAllByProps({ 'data-testid': `live-stat-card-${nonFeatured.id}` }).length, 1);
  act(() => renderer.unmount());
});

test('live games use their saved sport when profile controls belong to another sport', () => {
  for (const [gameSport, profileSport, statId] of [
    ['soccer', 'basketball', 'shot-on-target'],
    ['basketball', 'soccer', 'three-point'],
  ] as const) {
    let game = createGameSession(gameSport, { opponent: 'Northside' });
    const requestedRule = getSportRule(profileSport);
    let notifications = 0;
    let renderer!: ReturnType<typeof create>;
    const renderGame = () => createElement(LiveTrackerGame, {
      currentGame: game,
      rule: requestedRule,
      athleteName: 'Jordan',
      teamName: 'Falcons',
      displayStats: requestedRule.stats.filter((item) => item.featured),
      showAllStats: false,
      saving: false,
      captureNotice: '',
      onCapture: () => {},
      onGameChange: (next: typeof game) => { game = next; notifications++; },
      onToggleShowAllStats: () => {},
      onLeaveGame: () => {},
      onEndGame: () => {},
    });
    act(() => { renderer = create(renderGame()); });
    assert.deepEqual(renderer.root.findByProps({ 'data-testid': 'live-tracker-sport' }).children, [getSportRule(gameSport).label]);
    const statButton = renderer.root.findByProps({ 'data-testid': `live-stat-${statId}` });
    act(() => {
      statButton.props.onClick();
      statButton.props.onClick();
      renderer.update(renderGame());
    });
    assert.equal(game.stats[statId], 2);
    assert.equal(game.events.length, 2);
    assert.equal(game.sport, gameSport);
    assert.equal(notifications, 2);
    assert.equal(renderer.root.findByProps({ 'data-testid': `stat-count-${statId}` }).children[0], '2');

    game = { ...game, status: 'paused' };
    act(() => { renderer.update(renderGame()); });
    act(() => renderer.root.findByProps({ 'data-testid': `live-stat-${statId}` }).props.onClick());
    assert.equal(notifications, 2, 'a rejected tap must not notify the parent of a successful update');
    assert.equal(game.stats[statId], 2);
    act(() => renderer.unmount());
  }
});

test('mobile live game keeps scoreboard and stat controls ahead of recent activity', () => {
  const game = createGameSession('basketball', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  const rule = getSportRule('basketball');
  let changedGame = game;
  let renderer!: ReturnType<typeof create>;

  act(() => {
    renderer = create(createElement(LiveTrackerGame, {
      currentGame: game,
      rule,
      athleteName: 'Jordan',
      teamName: 'Northside',
      displayStats: rule.stats.filter((item) => item.featured),
      showAllStats: false,
      saving: false,
      captureNotice: '',
      onCapture: () => {},
      onGameChange: (nextGame: typeof game) => { changedGame = nextGame; },
      onToggleShowAllStats: () => {},
      onLeaveGame: () => {},
      onEndGame: () => {},
    }));
  });

  const layout = renderer.root.findByProps({ 'data-testid': 'live-tracker-layout' });
  const regionIds = new Set([
    'live-tracker-scoreboard',
    'live-tracker-stat-controls',
    'live-tracker-recent-activity',
  ]);
  const regions = layout
    .findAll((node) => regionIds.has(node.props['data-testid']))
    .map((node) => node.props['data-testid']);

  assert.deepEqual(regions, [
    'live-tracker-scoreboard',
    'live-tracker-stat-controls',
    'live-tracker-recent-activity',
  ]);
  assert.match(renderer.root.findByProps({ 'data-testid': 'live-tracker-scoreboard' }).parent.props.className, /order-1/);
  assert.match(renderer.root.findByProps({ 'data-testid': 'live-tracker-stat-controls' }).props.className, /order-2/);
  assert.match(renderer.root.findByProps({ 'data-testid': 'live-tracker-recent-activity' }).props.className, /order-3/);

  const addAthleteScore = renderer.root.findByProps({ 'data-testid': 'score-adjust-athlete-increase' });
  assert.match(addAthleteScore.props.className, /min-h-11/);
  assert.match(addAthleteScore.props.className, /min-w-11/);
  act(() => addAthleteScore.props.onClick());
  assert.equal(changedGame.score, 1);

  const threePointStat = renderer.root.findByProps({ 'data-testid': 'live-stat-three-point' });
  act(() => threePointStat.props.onClick());
  assert.equal(changedGame.stats['three-point'], 1);
});

test('back-to-back scoreboard taps preserve both team scores from one render', () => {
  const game = createGameSession('basketball', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  const rule = getSportRule('basketball');
  let changedGame = game;
  let renderer!: ReturnType<typeof create>;

  act(() => {
    renderer = create(createElement(LiveTrackerGame, {
      currentGame: game,
      rule,
      athleteName: 'Jordan',
      teamName: 'Falcons',
      displayStats: rule.stats.filter((item) => item.featured),
      showAllStats: false,
      saving: false,
      captureNotice: '',
      onCapture: () => {},
      onGameChange: (nextGame: typeof game) => { changedGame = nextGame; },
      onToggleShowAllStats: () => {},
      onLeaveGame: () => {},
      onEndGame: () => {},
    }));
  });

  const athleteIncrease = renderer.root.findByProps({ 'data-testid': 'score-adjust-athlete-increase' });
  const opponentIncrease = renderer.root.findByProps({ 'data-testid': 'score-adjust-opponent-increase' });
  act(() => {
    athleteIncrease.props.onClick();
    athleteIncrease.props.onClick();
    opponentIncrease.props.onClick();
    opponentIncrease.props.onClick();
  });

  assert.equal(changedGame.score, 2);
  assert.equal(changedGame.opponentScore, 2);
});

test('score taps preserve live totals across pause and resume while ignoring paused taps', () => {
  const rule = getSportRule('basketball');
  let changedGame = createGameSession('basketball', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  let renderer!: ReturnType<typeof create>;
  const renderGame = () => createElement(LiveTrackerGame, {
    currentGame: changedGame,
    rule,
    athleteName: 'Jordan',
    teamName: 'Falcons',
    displayStats: rule.stats.filter((item) => item.featured),
    showAllStats: false,
    saving: false,
    captureNotice: '',
    onCapture: () => {},
    onGameChange: (nextGame: typeof changedGame) => { changedGame = nextGame; },
    onToggleShowAllStats: () => {},
    onLeaveGame: () => {},
    onEndGame: () => {},
  });

  act(() => {
    renderer = create(renderGame());
  });

  act(() => {
    renderer.root.findByProps({ 'data-testid': 'score-adjust-athlete-increase' }).props.onClick();
    renderer.root.findByProps({ 'data-testid': 'score-adjust-athlete-increase' }).props.onClick();
    renderer.root.findByProps({ 'data-testid': 'score-adjust-opponent-increase' }).props.onClick();
  });
  assert.equal(changedGame.score, 2);
  assert.equal(changedGame.opponentScore, 1);

  act(() => {
    renderer.update(renderGame());
  });
  act(() => {
    renderer.root.findByProps({ 'data-testid': 'button-toggle-live-game-pause' }).props.onClick();
  });
  assert.equal(changedGame.status, 'paused');

  act(() => {
    renderer.update(renderGame());
  });
  act(() => {
    renderer.root.findByProps({ 'data-testid': 'score-adjust-athlete-increase' }).props.onClick();
    renderer.root.findByProps({ 'data-testid': 'score-adjust-opponent-increase' }).props.onClick();
  });
  assert.equal(changedGame.score, 2);
  assert.equal(changedGame.opponentScore, 1);

  act(() => {
    renderer.root.findByProps({ 'data-testid': 'button-toggle-live-game-pause' }).props.onClick();
  });
  assert.equal(changedGame.status, 'live');

  act(() => {
    renderer.update(renderGame());
  });
  act(() => {
    renderer.root.findByProps({ 'data-testid': 'score-adjust-athlete-increase' }).props.onClick();
    renderer.root.findByProps({ 'data-testid': 'score-adjust-athlete-increase' }).props.onClick();
    renderer.root.findByProps({ 'data-testid': 'score-adjust-opponent-increase' }).props.onClick();
  });
  assert.equal(changedGame.score, 4);
  assert.equal(changedGame.opponentScore, 2);
});

test('back-to-back live stat taps preserve both events from one render', () => {
  const game = createGameSession('football', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  const rule = getSportRule('football');
  let changedGame = game;
  let renderer!: ReturnType<typeof create>;

  act(() => {
    renderer = create(createElement(LiveTrackerGame, {
      currentGame: game,
      rule,
      athleteName: 'Jordan',
      teamName: 'Falcons',
      displayStats: rule.stats.filter((item) => !item.liveHidden && item.featured),
      showAllStats: false,
      saving: false,
      captureNotice: '',
      onCapture: () => {},
      onGameChange: (nextGame: typeof game) => { changedGame = nextGame; },
      onToggleShowAllStats: () => {},
      onLeaveGame: () => {},
      onEndGame: () => {},
    }));
  });

  act(() => {
    renderer.root.findByProps({ 'data-testid': 'live-stat-touchdown' }).props.onClick();
    renderer.root.findByProps({ 'data-testid': 'live-stat-tackle' }).props.onClick();
  });

  assert.deepEqual(changedGame.stats, { touchdown: 1, tackle: 1 });
  assert.deepEqual(changedGame.events.map((event) => event.statId), ['touchdown', 'tackle']);
  assert.equal(changedGame.score, 6);
});

test('football First Down and Sack are featured stats, and pausing preserves the unfinished game', () => {
  const game = createGameSession('football', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  const rule = getSportRule('football');
  let changedGame = game;
  let renderer!: ReturnType<typeof create>;
  const renderGame = () => createElement(LiveTrackerGame, {
    currentGame: changedGame,
    rule,
    athleteName: 'Jordan',
    teamName: 'Falcons',
    displayStats: rule.stats.filter((item) => !item.liveHidden && item.featured),
    showAllStats: false,
    saving: false,
    captureNotice: '',
    onCapture: () => {},
    onGameChange: (nextGame: typeof game) => { changedGame = nextGame; },
    onToggleShowAllStats: () => {},
    onLeaveGame: () => {},
    onEndGame: () => {},
  });

  act(() => {
    renderer = create(renderGame());
  });
  assert.equal(renderer.root.findByProps({ 'data-testid': 'live-stat-card-first-down' }).findByProps({ 'data-testid': 'stat-title-first-down' }).children.join(''), 'First Down');
  assert.equal(renderer.root.findByProps({ 'data-testid': 'live-stat-card-sack' }).findByProps({ 'data-testid': 'stat-title-sack' }).children.join(''), 'Sack');

  act(() => {
    renderer.root.findByProps({ 'data-testid': 'live-stat-first-down' }).props.onClick();
    renderer.root.findByProps({ 'data-testid': 'live-stat-sack' }).props.onClick();
  });
  assert.deepEqual(changedGame.events.map((event) => event.statId), ['first-down', 'sack']);
  assert.deepEqual(changedGame.stats, { 'first-down': 1, sack: 1 });
  assert.equal(changedGame.score, 0);

  act(() => {
    renderer.root.findByProps({ 'data-testid': 'button-toggle-live-game-pause' }).props.onClick();
    renderer.update(renderGame());
  });
  assert.equal(changedGame.status, 'paused');
  assert.equal(changedGame.status, 'paused');
  assert.equal(changedGame.endedAt, undefined);
});

test('halftime pause is labeled, survives active-game reload, and clears on resume or final save', () => {
  const game = createGameSession('soccer', {
    opponent: 'Northside',
    soccerPeriodFormat: 'halves',
  }, new Date('2026-09-17T12:00:00Z'));
  const halftimeGame = pauseGame(game, 'halftime');
  assert.equal(halftimeGame.status, 'paused');
  assert.equal(halftimeGame.pauseReason, 'halftime');
  assert.equal(halftimeGame.period, game.period);

  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
  saveStoredActiveGame(storage, 'halftime-test-account', halftimeGame);
  const restored = readStoredActiveGame(storage, 'halftime-test-account');
  assert.equal(restored?.status, 'paused');
  assert.equal(restored?.pauseReason, 'halftime');

  const resumed = resumeGame(restored!);
  assert.equal(resumed.status, 'live');
  assert.equal(resumed.pauseReason, undefined);
  assert.equal(endGame(halftimeGame, new Date('2026-09-17T13:00:00Z')).pauseReason, undefined);

  let changedGame = game;
  const rule = getSportRule('soccer');
  const renderGame = () => createElement(LiveTrackerGame, {
    currentGame: changedGame,
    rule,
    athleteName: 'Jordan',
    teamName: 'Falcons',
    displayStats: rule.stats.filter((item) => item.featured),
    showAllStats: false,
    saving: false,
    captureNotice: '',
    onCapture: () => {},
    onGameChange: (nextGame: typeof game) => { changedGame = nextGame; },
    onToggleShowAllStats: () => {},
    onLeaveGame: () => {},
    onEndGame: () => {},
  });
  let renderer!: ReturnType<typeof create>;
  act(() => {
    renderer = create(renderGame());
  });
  assert.equal(renderer.root.findByProps({ 'data-testid': 'button-pause-game-for-halftime' }).props['aria-label'], 'Pause game for halftime');
  act(() => {
    renderer.root.findByProps({ 'data-testid': 'button-pause-game-for-halftime' }).props.onClick();
    renderer.update(renderGame());
  });
  assert.equal(changedGame.pauseReason, 'halftime');
  assert.equal(
    renderer.root.findByProps({ 'data-testid': 'live-tracker-game-state' }).children
      .filter((child) => typeof child === 'string')
      .join(''),
    'halftime',
  );
  assert.match(
    renderer.root.findByProps({ 'data-testid': 'notice-live-tracker-paused' }).findAllByType('p')[0].children.join(''),
    /Halftime break/,
  );
  act(() => {
    renderer.root.findByProps({ 'data-testid': 'button-toggle-live-game-pause' }).props.onClick();
    renderer.update(renderGame());
  });
  assert.equal(changedGame.status, 'live');
  assert.equal(changedGame.pauseReason, undefined);
});

test('the tracker hub button sits at the top and routes through its shared back handler', () => {
  let backCount = 0;
  let renderer!: ReturnType<typeof create>;
  act(() => {
    renderer = create(createElement(TrackerHubNavigation, {
      gameStatus: 'live',
      onBack: () => { backCount++; },
    }));
  });
  const backButton = renderer.root.findByProps({ 'data-testid': 'button-back-to-game-day-hub' });

  assert.match(backButton.props.className, /w-full/);
  assert.match(backButton.props.className, /min-h-14/);
  assert.match(backButton.props['aria-label'], /Back to Game Day Hub/);
  act(() => backButton.props.onClick());
  assert.equal(backCount, 1);

  act(() => renderer.update(createElement(TrackerHubNavigation, {
    gameStatus: 'paused',
    onBack: () => { backCount++; },
  })));
  assert.match(
    renderer.root.findByProps({ 'data-testid': 'button-back-to-game-day-hub' }).props['aria-label'],
    /Leave game open/,
  );
});

test('team card and athlete avatar taps preserve separate attribution during rapid play', () => {
  const game = createGameSession('basketball', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  const rule = getSportRule('basketball');
  let changedGame = game;
  let renderer!: ReturnType<typeof create>;

  act(() => {
    renderer = create(createElement(LiveTrackerGame, {
      currentGame: game,
      rule,
      athleteName: 'Jordan Lee',
      teamName: 'Falcons',
      displayStats: rule.stats.filter((item) => item.featured),
      showAllStats: false,
      saving: false,
      captureNotice: '',
      onCapture: () => {},
      onGameChange: (nextGame: typeof game) => { changedGame = nextGame; },
      onToggleShowAllStats: () => {},
      onLeaveGame: () => {},
      onEndGame: () => {},
    }));
  });

  const teamTarget = renderer.root.findByProps({ 'data-testid': 'live-stat-three-point' });
  const athleteTarget = renderer.root.findByProps({ 'data-testid': 'athlete-stat-target-three-point' });
  assert.equal(teamTarget.props['aria-label'], 'Record Three-point field goal for Falcons');
  assert.equal(athleteTarget.props['aria-label'], 'Record Three-point field goal for Jordan Lee');
  assert.match(athleteTarget.props.className, /min-h-11/);
  assert.match(athleteTarget.props.className, /min-w-11/);
  assert.equal(athleteTarget.findAllByType('img').length, 0);
  assert.equal(athleteTarget.findByType('span').children.join(''), 'JL');

  act(() => {
    teamTarget.props.onClick();
    athleteTarget.props.onClick();
    teamTarget.props.onClick();
  });

  assert.deepEqual(changedGame.events.map((event) => event.attribution), ['team', 'athlete', 'team']);
  assert.deepEqual(countStatEventsByAttribution(changedGame, 'three-point'), { team: 2, athlete: 1 });
  assert.equal(changedGame.stats['three-point'], 3);

  act(() => {
    renderer.update(createElement(LiveTrackerGame, {
      currentGame: changedGame,
      rule,
      athleteName: 'Jordan Lee',
      teamName: 'Falcons',
      displayStats: rule.stats.filter((item) => item.featured),
      showAllStats: false,
      saving: false,
      captureNotice: '',
      onCapture: () => {},
      onGameChange: (nextGame: typeof game) => { changedGame = nextGame; },
      onToggleShowAllStats: () => {},
      onLeaveGame: () => {},
      onEndGame: () => {},
    }));
  });
  const highlightedCard = renderer.root.findByProps({ 'data-testid': 'live-stat-card-three-point' });
  assert.equal(highlightedCard.props['data-athlete-assigned'], 'true');
  assert.match(highlightedCard.props.className, /border-border/);
  assert.doesNotMatch(highlightedCard.props.className, /border-accent|bg-accent|shadow-\[/);
  assert.equal(
    renderer.root.findByProps({ 'data-testid': 'live-stat-three-point' }).props['aria-describedby'],
    'athlete-assignment-three-point',
  );
  assert.doesNotMatch(
    renderer.root.findByProps({ 'data-testid': 'athlete-stat-target-three-point' }).props.className,
    /ring-accent|ring-2/,
  );
});

test('an earlier play can move to the athlete without changing later plays or totals', () => {
  let game = createGameSession('basketball', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  game = addStatEvent(game, 'three-point', new Date('2026-09-17T12:01:00Z'), 0, 'team');
  game = addStatEvent(game, 'rebound', new Date('2026-09-17T12:02:00Z'), 0, 'athlete');
  const before = structuredClone(game);
  const firstEventId = game.events[0]?.id;
  assert.ok(firstEventId);

  game = updateStatEventAttribution(game, firstEventId, 'athlete');

  assert.equal(game.events[0]?.attribution, 'athlete');
  assert.deepEqual(
    game.events.map(({ attribution, ...event }) => event),
    before.events.map(({ attribution, ...event }) => event),
  );
  assert.deepEqual(game.events[1], before.events[1]);
  assert.deepEqual(game.stats, before.stats);
  assert.equal(game.score, before.score);
  assert.equal(game.opponentScore, before.opponentScore);
  assert.deepEqual(game.yardStats, before.yardStats);
});

test('recent activity exposes a mobile-sized attribution correction with its destination', () => {
  let game = createGameSession('basketball', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  game = addStatEvent(game, 'three-point', new Date('2026-09-17T12:01:00Z'), 0, 'team');
  game = addStatEvent(game, 'rebound', new Date('2026-09-17T12:02:00Z'), 0, 'team');
  const firstEventId = game.events[0]!.id;
  let changedGame = game;
  let renderer!: ReturnType<typeof create>;

  act(() => {
    renderer = create(createElement(LiveTrackerGame, {
      currentGame: game,
      rule: getSportRule('basketball'),
      athleteName: 'Jordan Lee',
      teamName: 'Falcons',
      displayStats: getSportRule('basketball').stats.filter((item) => item.featured),
      showAllStats: false,
      saving: false,
      captureNotice: '',
      onCapture: () => {},
      onGameChange: (nextGame: typeof game) => { changedGame = nextGame; },
      onToggleShowAllStats: () => {},
      onLeaveGame: () => {},
      onEndGame: () => {},
    }));
  });

  const correction = renderer.root.findByProps({ 'data-testid': `button-correct-attribution-${firstEventId}` });
  assert.equal(correction.props['aria-label'], 'Change Three-point field goal attribution to Jordan Lee');
  assert.match(correction.props.className, /min-h-11/);

  act(() => correction.props.onClick());

  assert.deepEqual(changedGame.events.map((event) => event.attribution), ['athlete', 'team']);
  assert.deepEqual(changedGame.events.map((event) => event.statId), ['three-point', 'rebound']);
  assert.equal(changedGame.score, game.score);
});

test('recent activity undo is per-entry, reversible until confirmed, and accessible by icon controls', () => {
  let game = createGameSession('soccer', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  game = addStatEvent(game, 'goal', new Date('2026-09-17T12:01:00Z'));
  game = addStatEvent(game, 'shot', new Date('2026-09-17T12:02:00Z'));
  const goalId = game.events[0]!.id;
  let changedGame = game;
  let renderer!: ReturnType<typeof create>;
  const renderGame = () => createElement(LiveTrackerGame, {
    currentGame: changedGame,
    rule: getSportRule('soccer'),
    athleteName: 'Jordan',
    teamName: 'Falcons',
    displayStats: getSportRule('soccer').stats.filter((item) => item.featured),
    showAllStats: false,
    saving: false,
    captureNotice: '',
    onCapture: () => {},
    onGameChange: (nextGame: typeof game) => { changedGame = nextGame; },
    onToggleShowAllStats: () => {},
    onLeaveGame: () => {},
    onEndGame: () => {},
  });

  act(() => {
    renderer = create(renderGame());
  });
  const undoButton = renderer.root.findByProps({ 'data-testid': `button-undo-event-${goalId}` });
  assert.equal(undoButton.props['aria-label'], 'Undo Goal from this game');
  assert.equal(undoButton.props['aria-expanded'], false);
  assert.match(undoButton.props.className, /min-h-11/);

  act(() => undoButton.props.onClick({ currentTarget: {} }));
  assert.equal(changedGame, game, 'the event remains until confirmation');
  const confirmButton = renderer.root.findByProps({ 'data-testid': `button-confirm-undo-event-${goalId}` });
  const cancelButton = renderer.root.findByProps({ 'data-testid': `button-cancel-undo-event-${goalId}` });
  assert.equal(renderer.root.findByProps({ 'data-testid': `button-undo-event-${goalId}` }).props['aria-expanded'], true);
  assert.equal(confirmButton.props['aria-label'], 'Confirm undo of Goal');
  assert.equal(cancelButton.props['aria-label'], 'Cancel undo of Goal');

  act(() => cancelButton.props.onClick());
  assert.equal(changedGame, game, 'cancel leaves the event untouched');

  act(() => renderer.update(renderGame()));
  act(() => renderer.root.findByProps({ 'data-testid': `button-undo-event-${goalId}` }).props.onClick({ currentTarget: {} }));
  act(() => renderer.root.findByProps({ 'data-testid': `button-confirm-undo-event-${goalId}` }).props.onClick());
  assert.deepEqual(changedGame.events.map((event) => event.statId), ['shot']);
  assert.deepEqual(changedGame.stats, { shot: 1 });
  assert.equal(changedGame.score, 0);
});

test('athlete stat target can use the HYPE Card photo crop and falls back to initials when it fails', () => {
  const game = createGameSession('basketball', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  const rule = getSportRule('basketball');
  let renderer!: ReturnType<typeof create>;

  act(() => {
    renderer = create(createElement(LiveTrackerGame, {
      currentGame: game,
      rule,
      athleteName: 'Jordan Lee',
      athleteImageUrl: '/api/athlete-invites/test-hype-card-photo.webp?v=1',
      athleteImageCrop: { x: 20, y: 70, zoom: 150 },
      teamName: 'Falcons',
      displayStats: rule.stats.filter((item) => item.featured),
      showAllStats: false,
      saving: false,
      captureNotice: '',
      onCapture: () => {},
      onGameChange: () => {},
      onToggleShowAllStats: () => {},
      onLeaveGame: () => {},
      onEndGame: () => {},
    }));
  });

  const athleteTarget = renderer.root.findByProps({ 'data-testid': 'athlete-stat-target-three-point' });
  const portrait = athleteTarget.findByType('img');
  assert.equal(portrait.props.src, '/api/athlete-invites/test-hype-card-photo.webp?v=1');
  assert.equal(portrait.props.alt, '');
  assert.equal(portrait.props.style.objectPosition, '20% 70%');
  assert.equal(portrait.props.style.transform, 'scale(1.5)');

  act(() => portrait.props.onError());

  assert.equal(athleteTarget.findAllByType('img').length, 0);
  assert.equal(athleteTarget.findByType('span').children.join(''), 'JL');
  assert.equal(athleteTarget.props['aria-label'], 'Record Three-point field goal for Jordan Lee');
  assert.match(athleteTarget.props.className, /min-h-11/);
  assert.match(athleteTarget.props.className, /min-w-11/);
});

test('legacy tracker events normalize to team attribution', () => {
  const legacy = createGameSession('soccer', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  const normalized = normalizeTrackerData({
    version: 1,
    games: [{
      ...endGame(legacy),
      stats: { goal: 1 },
      events: [{
        id: 'legacy-event',
        statId: 'goal',
        createdAt: '2026-09-17T12:01:00.000Z',
        period: 1,
      }],
    }],
  });

  assert.equal(normalized.games[0]?.events[0]?.attribution, 'team');
  assert.deepEqual(countStatEventsByAttribution(normalized.games[0]!, 'goal'), { team: 1, athlete: 0 });
});

test('football yard tracking keeps play counts while recording passing, rushing, and receiving yards', () => {
  const firstTime = new Date('2026-09-17T12:01:00Z');
  let game = createGameSession('football', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  game = addFootballPassReception(game, firstTime, 15);
  game = addStatEvent(game, 'rush-yard', new Date('2026-09-17T12:02:00Z'), 7);

  assert.equal(game.trackYards, true);
  assert.deepEqual(game.stats, { 'pass-yard': 1, 'rush-yard': 1, reception: 1 });
  assert.deepEqual(game.yardStats, {
    'pass-yard': 15,
    'rush-yard': 7,
    'receiving-yard': 15,
  });
  assert.equal(game.events[0]?.playId, game.events[1]?.playId);
  assert.equal(game.events[0]?.yards, 15);
  assert.equal(game.events[1]?.yards, 15);
  assert.equal(getFootballYardMetricId('reception'), 'receiving-yard');

  game = undoLastStatEvent(game);
  assert.equal(game.stats['pass-yard'], 1);
  assert.equal(game.stats.reception, 1);
  assert.equal(game.stats['rush-yard'], undefined);
  assert.equal(game.yardStats?.['pass-yard'], 15);
  assert.equal(game.yardStats?.['receiving-yard'], 15);

  game = undoLastStatEvent(game);
  assert.equal(game.stats['pass-yard'], undefined);
  assert.equal(game.stats.reception, undefined);
  assert.equal(game.yardStats?.['pass-yard'], undefined);
  assert.equal(game.yardStats?.['receiving-yard'], undefined);
});

test('combined football play keeps athlete attribution and synchronized yard corrections', () => {
  let game = createGameSession('football', {}, new Date('2026-09-17T12:00:00Z'));
  game = addFootballPassReception(game, new Date('2026-09-17T12:01:00Z'), 0, 'athlete');
  const passEventId = game.events.find((event) => event.statId === 'pass-yard')?.id;
  assert.ok(passEventId);

  game = updateStatEventYards(game, passEventId, 18);
  assert.deepEqual(game.events.map((event) => event.yards), [18, 18]);
  assert.deepEqual(game.events.map((event) => event.attribution), ['athlete', 'athlete']);
  assert.equal(game.yardStats?.['pass-yard'], 18);
  assert.equal(game.yardStats?.['receiving-yard'], 18);

  game = updateStatEventYards(game, passEventId, 7);
  assert.deepEqual(game.events.map((event) => event.yards), [7, 7]);
  assert.equal(game.yardStats?.['pass-yard'], 7);
  assert.equal(game.yardStats?.['receiving-yard'], 7);
});

test('football yard corrections preserve the recorded athlete attribution', () => {
  let game = createGameSession('football', {}, new Date('2026-09-17T12:00:00Z'));
  game = addStatEvent(game, 'reception', new Date('2026-09-17T12:01:00Z'), 0, 'athlete');
  const eventId = game.events[0]?.id;
  assert.ok(eventId);

  game = updateStatEventYards(game, eventId, 18);
  assert.equal(game.events[0]?.yards, 18);
  assert.equal(game.events[0]?.attribution, 'athlete');
  game = undoLastStatEvent(game);
  assert.equal(game.events.length, 0);
  assert.deepEqual(game.stats, {});
});

test('football yard tracking can be ignored while preserving one-tap play counts', () => {
  let game = createGameSession('football', {}, new Date('2026-09-17T12:00:00Z'));
  game = { ...game, trackYards: false };
  game = addStatEvent(game, 'pass-yard', new Date('2026-09-17T12:01:00Z'), 40);

  assert.deepEqual(game.stats, { 'pass-yard': 1 });
  assert.deepEqual(game.yardStats, {});
  assert.equal(game.events[0]?.yards, undefined);
});

test('football yard controls use asymmetric five-forward and one-back steps', () => {
  assert.equal(adjustYardValue(0, 5), 5);
  assert.equal(adjustYardValue(5, -1), 4);
  assert.equal(adjustYardValue(0, -1), 0);
  assert.equal(adjustYardValue(8, 5), 13);
});

test('yard adjustments update one recorded football event without adding another play', () => {
  let game = createGameSession('football', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  game = addStatEvent(game, 'reception', new Date('2026-09-17T12:01:00Z'));
  const eventId = game.events[0]?.id;
  assert.ok(eventId);

  game = updateStatEventYards(game, eventId, 12);
  assert.equal(game.events.length, 1);
  assert.equal(game.stats.reception, 1);
  assert.equal(game.events[0]?.yards, 12);
  assert.equal(game.yardStats?.['receiving-yard'], 12);

  game = updateStatEventYards(game, eventId, 7);
  assert.equal(game.events.length, 1);
  assert.equal(game.events[0]?.yards, 7);
  assert.equal(game.yardStats?.['receiving-yard'], 7);

  game = updateStatEventYards(game, eventId, 0);
  assert.equal(game.events[0]?.yards, undefined);
  assert.equal(game.yardStats?.['receiving-yard'], undefined);
});

test('football live tracker hides yard controls while keeping one-tap play counts', () => {
  const game = createGameSession('football', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  const rule = getSportRule('football');
  let changedGame = game;
  let renderer!: ReturnType<typeof create>;
  const renderGame = (currentGame: typeof game) => createElement(LiveTrackerGame, {
    currentGame,
    rule,
    athleteName: 'Jordan',
    teamName: 'Falcons',
    displayStats: rule.stats.filter((item) => item.featured),
    showAllStats: false,
    saving: false,
    captureNotice: '',
    onCapture: () => {},
    onGameChange: (nextGame: typeof game) => { changedGame = nextGame; },
    onToggleShowAllStats: () => {},
    onLeaveGame: () => {},
    onEndGame: () => {},
  });

  act(() => {
    renderer = create(renderGame(game));
  });

  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'football-yard-tracking' }).length, 0);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'toggle-football-yard-tracking' }).length, 0);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'input-yard-pass-yard' }).length, 0);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'input-yard-reception' }).length, 0);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'yard-control-rush-yard' }).length, 0);

  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'live-stat-pass-yard' }).length, 1);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'live-stat-reception' }).length, 1);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'live-stat-pass-reception' }).length, 0);
  act(() => renderer.root.findByProps({ 'data-testid': 'live-stat-pass-yard' }).props.onClick());
  assert.equal(changedGame.events.length, 1);
  assert.equal(changedGame.stats['pass-yard'], 1);
  assert.equal(changedGame.stats.reception ?? 0, 0);
  assert.equal(changedGame.events[0]?.statId, 'pass-yard');
  assert.equal(changedGame.events[0]?.playId, undefined);
  act(() => renderer.update(renderGame(changedGame)));

  act(() => renderer.root.findByProps({ 'data-testid': 'live-stat-reception' }).props.onClick());
  assert.equal(changedGame.events.length, 2);
  assert.equal(changedGame.stats.reception, 1);
  assert.equal(changedGame.events[1]?.statId, 'reception');
  assert.equal(changedGame.events[1]?.playId, undefined);
  act(() => renderer.update(renderGame(changedGame)));

  act(() => renderer.root.findByProps({ 'data-testid': 'live-stat-rush-yard' }).props.onClick());
  act(() => renderer.update(renderGame(changedGame)));
  assert.equal(changedGame.stats['rush-yard'], 1);
  assert.equal(changedGame.events.length, 3);
  assert.deepEqual(changedGame.events.map((event) => event.statId), ['pass-yard', 'reception', 'rush-yard']);
  assert.deepEqual(changedGame.events.map((event) => event.yards), [undefined, undefined, undefined]);
  assert.deepEqual(changedGame.yardStats, {});
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'input-yard-rush-yard' }).length, 0);
});

test('football athlete targets keep attribution working while yardage controls are hidden', () => {
  const game = createGameSession('football', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  const rule = getSportRule('football');
  let changedGame = game;
  let renderer!: ReturnType<typeof create>;
  const renderGame = (currentGame: typeof game) => createElement(LiveTrackerGame, {
    currentGame,
    rule,
    athleteName: 'Jordan',
    teamName: 'Falcons',
    displayStats: rule.stats.filter((item) => item.featured),
    showAllStats: false,
    saving: false,
    captureNotice: '',
    onCapture: () => {},
    onGameChange: (nextGame: typeof game) => { changedGame = nextGame; },
    onToggleShowAllStats: () => {},
    onLeaveGame: () => {},
    onEndGame: () => {},
  });

  act(() => {
    renderer = create(renderGame(game));
  });

  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'input-yard-pass-yard' }).length, 0);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'input-yard-reception' }).length, 0);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'button-correct-yards' }).length, 0);
  act(() => renderer.root.findByProps({ 'data-testid': 'athlete-stat-target-pass-yard' }).props.onClick());
  act(() => renderer.update(renderGame(changedGame)));
  assert.deepEqual(changedGame.events.map((event) => event.statId), ['pass-yard']);
  assert.deepEqual(changedGame.events.map((event) => event.attribution), ['athlete']);
  assert.deepEqual(changedGame.events.map((event) => event.yards), [undefined]);

  act(() => renderer.root.findByProps({ 'data-testid': 'athlete-stat-target-reception' }).props.onClick());
  act(() => renderer.update(renderGame(changedGame)));
  assert.deepEqual(changedGame.events.map((event) => event.statId), ['pass-yard', 'reception']);
  assert.deepEqual(changedGame.events.map((event) => event.attribution), ['athlete', 'athlete']);
  assert.deepEqual(changedGame.events.map((event) => event.yards), [undefined, undefined]);

  act(() => renderer.root.findByProps({ 'data-testid': 'athlete-stat-target-rush-yard' }).props.onClick());
  act(() => renderer.update(renderGame(changedGame)));
  assert.equal(changedGame.events.length, 3);
  assert.deepEqual(changedGame.events.map((event) => event.attribution), ['athlete', 'athlete', 'athlete']);
  assert.deepEqual(changedGame.events.map((event) => event.yards), [undefined, undefined, undefined]);
  assert.equal(changedGame.stats['pass-yard'], 1);
  assert.equal(changedGame.stats.reception, 1);
  assert.equal(changedGame.stats['rush-yard'], 1);
  assert.deepEqual(changedGame.yardStats, {});
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'input-yard-rush-yard' }).length, 0);
});

test('football possession routes stats, points, and saved shares to the selected side', () => {
  let game = createGameSession('football', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  game = setFootballPossessionSide(game, 'opponent');
  game = addStatEvent(game, 'touchdown', new Date('2026-09-17T12:01:00Z'));

  assert.equal(game.possessionSide, 'opponent');
  assert.equal(game.stats.touchdown, undefined, 'opponent stats do not inflate athlete-team totals');
  assert.equal(game.opponentStats?.touchdown, 1);
  assert.equal(game.score, 0);
  assert.equal(game.opponentScore, 6, 'scoring stats update the selected side of the scoreboard');
  assert.equal(game.events[0]?.possessionSide, 'opponent');
  assert.deepEqual(countStatEventsByAttribution(game, 'touchdown'), { team: 0, athlete: 0 });
  assert.equal(updateStatEventAttribution(game, game.events[0]!.id, 'athlete'), game,
    'opponent stats cannot be reassigned to the athlete');

  const saved = normalizeTrackerData({ version: 1, games: [game] }).games[0]!;
  assert.equal(saved.opponentStats?.touchdown, 1);
  assert.equal(saved.opponentScore, 6);
  assert.equal(saved.events[0]?.possessionSide, 'opponent');

  const share = toStatTrackerShareInput(game, 'Jordan', 'Falcons');
  assert.equal(share.game.possessionSide, 'opponent');
  assert.equal(share.game.opponentStats?.touchdown, 1);
  assert.equal(share.game.events[0]?.possessionSide, 'opponent');

  const undone = undoStatEvent(game, game.events[0]!.id);
  assert.equal(undone.opponentStats?.touchdown, undefined);
  assert.equal(undone.opponentScore, 0);
  assert.equal(undone.score, 0);
});

test('football possession toggle is centered below the scoreboard and redirects stat taps', () => {
  const game = createGameSession('football', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  const rule = getSportRule('football');
  let changedGame = game;
  let renderer!: ReturnType<typeof create>;
  const renderGame = (currentGame: typeof game) => createElement(LiveTrackerGame, {
    currentGame,
    rule,
    athleteName: 'Jordan',
    teamName: 'Falcons',
    displayStats: rule.stats,
    showAllStats: true,
    saving: false,
    captureNotice: '',
    onCapture: () => {},
    onGameChange: (nextGame: typeof game) => { changedGame = nextGame; },
    onToggleShowAllStats: () => {},
    onLeaveGame: () => {},
    onEndGame: () => {},
  });

  act(() => {
    renderer = create(renderGame(game));
  });
  const selector = renderer.root.findByProps({ 'data-testid': 'football-possession-selector' });
  const scoreboard = renderer.root.findByProps({ 'data-testid': 'live-tracker-scoreboard' });
  assert.equal(selector.parent, scoreboard);
  assert.equal(renderer.root.findByProps({ 'data-testid': 'football-possession-athlete' }).props['aria-pressed'], true);
  act(() => renderer.root.findByProps({ 'data-testid': 'football-possession-opponent' }).props.onClick());
  assert.equal(changedGame.possessionSide, 'opponent');
  act(() => renderer.update(renderGame(changedGame)));

  assert.equal(renderer.root.findByProps({ 'data-testid': 'football-possession-opponent' }).props['aria-pressed'], true);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'athlete-stat-target-touchdown' }).length, 0);
  act(() => renderer.root.findByProps({ 'data-testid': 'live-stat-touchdown' }).props.onClick());
  assert.equal(changedGame.opponentStats?.touchdown, 1);
  assert.equal(changedGame.stats.touchdown, undefined);
  assert.equal(changedGame.opponentScore, 6);
  assert.equal(changedGame.score, 0);
});

test('football yard totals remain separate by possession side', () => {
  let game = createGameSession('football', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  game = addStatEvent(game, 'pass-yard', new Date('2026-09-17T12:01:00Z'), 8);
  const athleteEventId = game.events[0]!.id;
  game = setFootballPossessionSide(game, 'opponent');
  game = addStatEvent(game, 'pass-yard', new Date('2026-09-17T12:02:00Z'), 12);
  const opponentEventId = game.events[1]!.id;
  assert.equal(game.yardStats?.['pass-yard'], 8);
  assert.equal(game.opponentYardStats?.['pass-yard'], 12);
  game = updateStatEventYards(game, athleteEventId, 13);
  assert.equal(game.events.find((event) => event.id === athleteEventId)?.yards, 13);
  assert.equal(game.events.find((event) => event.id === opponentEventId)?.yards, 12);
  assert.equal(game.yardStats?.['pass-yard'], 13);
  assert.equal(game.opponentYardStats?.['pass-yard'], 12);
});

test('football hidden yard controls preserve totals across possession changes', () => {
  let game = createGameSession('football', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  game = addStatEvent(game, 'pass-yard', new Date('2026-09-17T12:01:00Z'), 8);
  const athleteEventId = game.events[0]!.id;
  game = setFootballPossessionSide(game, 'opponent');
  game = addStatEvent(game, 'pass-yard', new Date('2026-09-17T12:02:00Z'), 12);
  const opponentEventId = game.events[1]!.id;
  assert.equal(game.yardStats?.['pass-yard'], 8);
  assert.equal(game.opponentYardStats?.['pass-yard'], 12);

  const rule = getSportRule('football');
  let changedGame = game;
  let renderer!: ReturnType<typeof create>;
  const renderGame = (currentGame: typeof game) => createElement(LiveTrackerGame, {
    currentGame,
    rule,
    athleteName: 'Jordan',
    teamName: 'Falcons',
    displayStats: rule.stats,
    showAllStats: true,
    saving: false,
    captureNotice: '',
    onCapture: () => {},
    onGameChange: (nextGame: typeof game) => { changedGame = nextGame; },
    onToggleShowAllStats: () => {},
    onLeaveGame: () => {},
    onEndGame: () => {},
  });

  act(() => {
    renderer = create(renderGame(game));
  });
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'input-yard-pass-yard' }).length, 0);

  act(() => renderer.root.findByProps({ 'data-testid': 'football-possession-athlete' }).props.onClick());
  act(() => renderer.update(renderGame(changedGame)));
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'input-yard-pass-yard' }).length, 0);
  assert.equal(changedGame.yardStats?.['pass-yard'], 8);
  assert.equal(changedGame.opponentYardStats?.['pass-yard'], 12);

  changedGame = updateStatEventYards(changedGame, athleteEventId, 13);
  assert.equal(changedGame.events.find((event) => event.id === athleteEventId)?.yards, 13);
  assert.equal(changedGame.events.find((event) => event.id === opponentEventId)?.yards, 12);
  assert.equal(changedGame.yardStats?.['pass-yard'], 13);
  assert.equal(changedGame.opponentYardStats?.['pass-yard'], 12);
});

test('restored football yard values stay saved but hidden while yardage tracking is paused', () => {
  let game = createGameSession('football', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  game = addStatEvent(game, 'pass-yard', new Date('2026-09-17T12:01:00Z'), 5);
  game = addStatEvent(game, 'tackle', new Date('2026-09-17T12:02:00Z'));
  game = addStatEvent(game, 'pass-yard', new Date('2026-09-17T12:03:00Z'), 10);
  const firstPassId = game.events[0]?.id;
  const secondPassId = game.events[2]?.id;
  assert.ok(firstPassId);
  assert.ok(secondPassId);

  const rule = getSportRule('football');
  let changedGame = game;
  let renderer!: ReturnType<typeof create>;
  const renderGame = () => createElement(LiveTrackerGame, {
    currentGame: changedGame,
    rule,
    athleteName: 'Jordan',
    teamName: 'Falcons',
    displayStats: rule.stats.filter((item) => item.featured),
    showAllStats: false,
    saving: false,
    captureNotice: '',
    onCapture: () => {},
    onGameChange: (nextGame: typeof changedGame) => { changedGame = nextGame; },
    onToggleShowAllStats: () => {},
    onLeaveGame: () => {},
    onEndGame: () => {},
  });

  act(() => {
    renderer = create(renderGame());
  });

  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'input-yard-pass-yard' }).length, 0);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'input-yard-reception' }).length, 0);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': `button-correct-yards-${firstPassId}` }).length, 0);
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'report-yardage' }).length, 0);
  assert.doesNotMatch(renderedText(renderer), /5 yds|10 yds/);
  assert.deepEqual(changedGame.events.map((event) => event.id), [firstPassId, game.events[1]?.id, secondPassId]);
  assert.deepEqual(changedGame.events.map((event) => event.yards), [5, undefined, 10]);
  assert.deepEqual(changedGame.stats, { 'pass-yard': 2, tackle: 1 });
  assert.equal(changedGame.yardStats?.['pass-yard'], 15);
});

test('baseball hit waits for a single, double, or triple choice before recording', () => {
  const game = createGameSession('baseball', { opponent: 'Northside' }, new Date('2026-09-20T12:00:00Z'));
  const rule = getSportRule('baseball');
  let changedGame = game;
  let renderer!: ReturnType<typeof create>;
  const renderGame = (currentGame: typeof game) => createElement(LiveTrackerGame, {
    currentGame,
    rule,
    athleteName: 'Jordan',
    teamName: 'Falcons',
    displayStats: rule.stats.filter((item) => !item.liveHidden && item.featured),
    showAllStats: false,
    saving: false,
    captureNotice: '',
    onCapture: () => {},
    onGameChange: (nextGame: typeof game) => { changedGame = nextGame; },
    onToggleShowAllStats: () => {},
    onLeaveGame: () => {},
    onEndGame: () => {},
  });

  act(() => {
    renderer = create(renderGame(game));
  });

  assert.deepEqual(
    rule.stats.filter((item) => item.liveHidden && ['single', 'double', 'triple'].includes(item.id)).map((item) => item.id),
    ['single', 'double', 'triple'],
  );
  act(() => renderer.root.findByProps({ 'data-testid': 'live-stat-hit' }).props.onClick());
  assert.equal(changedGame.events.length, 0);
  assert.equal(renderer.root.findByProps({ 'data-testid': 'baseball-hit-choices' }).children.length, 3);

  act(() => renderer.root.findByProps({ 'data-testid': 'baseball-hit-double' }).props.onClick());
  assert.equal(changedGame.events.length, 1);
  assert.equal(changedGame.events[0]?.statId, 'double');
  assert.equal(changedGame.stats.double, 1);
  assert.equal(changedGame.stats.hit, undefined);

  act(() => renderer.update(renderGame(changedGame)));
  assert.equal(renderer.root.findAllByProps({ 'data-testid': 'baseball-hit-choices' }).length, 0);
  assert.match(renderedText(renderer), /HIT1 · tracked/);
});

test('baseball follow-on choices retain the athlete target that opened them', () => {
  const game = createGameSession('baseball', { opponent: 'Northside' }, new Date('2026-09-20T12:00:00Z'));
  const rule = getSportRule('baseball');
  let changedGame = game;
  let renderer!: ReturnType<typeof create>;

  act(() => {
    renderer = create(createElement(LiveTrackerGame, {
      currentGame: game,
      rule,
      athleteName: 'Jordan',
      teamName: 'Falcons',
      displayStats: rule.stats.filter((item) => !item.liveHidden && item.featured),
      showAllStats: false,
      saving: false,
      captureNotice: '',
      onCapture: () => {},
      onGameChange: (nextGame: typeof game) => { changedGame = nextGame; },
      onToggleShowAllStats: () => {},
      onLeaveGame: () => {},
      onEndGame: () => {},
    }));
  });

  act(() => renderer.root.findByProps({ 'data-testid': 'athlete-stat-target-hit' }).props.onClick());
  act(() => renderer.root.findByProps({ 'data-testid': 'baseball-hit-double' }).props.onClick());
  assert.equal(changedGame.events[0]?.statId, 'double');
  assert.equal(changedGame.events[0]?.attribution, 'athlete');
});

test('baseball pitch expands its choices without expanding the walk card', () => {
  const game = createGameSession('baseball', { opponent: 'Northside' }, new Date('2026-09-20T12:00:00Z'));
  const rule = getSportRule('baseball');
  let changedGame = game;
  let renderer!: ReturnType<typeof create>;
  const renderGame = (currentGame: typeof game) => createElement(LiveTrackerGame, {
    currentGame,
    rule,
    athleteName: 'Jordan',
    teamName: 'Falcons',
    displayStats: rule.stats.filter((item) => !item.liveHidden && item.featured),
    showAllStats: false,
    saving: false,
    captureNotice: '',
    onCapture: () => {},
    onGameChange: (nextGame: typeof game) => { changedGame = nextGame; },
    onToggleShowAllStats: () => {},
    onLeaveGame: () => {},
    onEndGame: () => {},
  });

  act(() => {
    renderer = create(renderGame(game));
  });

  assert.equal(rule.stats.find((item) => item.id === 'strikeout')?.liveHidden, true);
  assert.deepEqual(
    rule.stats.filter((item) => item.liveHidden && ['fastball', 'changeup', 'slider', 'strikeout', 'curveball'].includes(item.id)).map((item) => item.id),
    ['strikeout', 'fastball', 'changeup', 'slider', 'curveball'],
  );
  act(() => renderer.root.findByProps({ 'data-testid': 'live-stat-pitch' }).props.onClick());
  assert.equal(changedGame.events.length, 0);
  assert.equal(renderer.root.findByProps({ 'data-testid': 'baseball-pitch-choices' }).children.length, 5);
  for (const choiceId of ['fastball', 'changeup', 'slider', 'strikeout', 'curveball']) {
    assert.ok(renderer.root.findByProps({ 'data-testid': `baseball-pitch-${choiceId}` }));
  }
  assert.match(renderedText(renderer), /Fastball/);
  assert.match(renderedText(renderer), /Changeup/);
  assert.match(renderedText(renderer), /Slider/);
  assert.match(renderedText(renderer), /Strike \(K\)/);
  assert.match(renderedText(renderer), /Curveball/);

  const walkCard = renderer.root.findByProps({ 'data-testid': 'live-stat-card-walk' });
  assert.equal(walkCard.findByProps({ 'data-testid': 'live-stat-walk' }).props['aria-expanded'], undefined);
  assert.equal(walkCard.findAll((node) => node.props['data-testid'] === 'baseball-pitch-choices').length, 0);

  act(() => renderer.root.findByProps({ 'data-testid': 'baseball-pitch-strikeout' }).props.onClick());
  assert.equal(changedGame.events.length, 1);
  assert.equal(changedGame.events[0]?.statId, 'strikeout');
  assert.equal(changedGame.stats.strikeout, 1);
});

test('rapid baseball hit and pitch choices preserve both plays and recent activity order', () => {
  const rule = getSportRule('baseball');

  const verifyRapidChoices = ({
    cardId,
    choiceIds,
    activityLabels,
  }: {
    cardId: 'hit' | 'pitch';
    choiceIds: [string, string];
    activityLabels: [string, string];
  }) => {
    let changedGame = createGameSession('baseball', { opponent: 'Northside' }, new Date('2026-09-20T12:00:00Z'));
    let renderer!: ReturnType<typeof create>;
    const renderGame = () => createElement(LiveTrackerGame, {
      currentGame: changedGame,
      rule,
      athleteName: 'Jordan',
      teamName: 'Falcons',
      displayStats: rule.stats.filter((item) => !item.liveHidden && item.featured),
      showAllStats: false,
      saving: false,
      captureNotice: '',
      onCapture: () => {},
      onGameChange: (nextGame: typeof changedGame) => { changedGame = nextGame; },
      onToggleShowAllStats: () => {},
      onLeaveGame: () => {},
      onEndGame: () => {},
    });

    act(() => {
      renderer = create(renderGame());
    });
    act(() => {
      renderer.root.findByProps({ 'data-testid': `live-stat-${cardId}` }).props.onClick();
    });

    const firstChoice = renderer.root.findByProps({ 'data-testid': `baseball-${cardId}-${choiceIds[0]}` });
    const secondChoice = renderer.root.findByProps({ 'data-testid': `baseball-${cardId}-${choiceIds[1]}` });
    act(() => {
      firstChoice.props.onClick();
      secondChoice.props.onClick();
    });

    assert.deepEqual(changedGame.events.map((event) => event.statId), choiceIds);
    assert.equal(changedGame.stats[choiceIds[0]], 1);
    assert.equal(changedGame.stats[choiceIds[1]], 1);

    act(() => {
      renderer.update(renderGame());
    });
    const recentActivity = renderedText(renderer);
    assert.ok(recentActivity.indexOf(activityLabels[1]) < recentActivity.indexOf(activityLabels[0]));
  };

  verifyRapidChoices({
    cardId: 'hit',
    choiceIds: ['single', 'double'],
    activityLabels: ['Single', 'Double'],
  });
  verifyRapidChoices({
    cardId: 'pitch',
    choiceIds: ['fastball', 'slider'],
    activityLabels: ['Fastball', 'Slider'],
  });
});

test('softball is available with inning-based game tracking', () => {
  const rule = getSportRule('softball');
  const game = createGameSession('softball', { opponent: 'Westview' }, new Date('2026-09-20T12:00:00Z'));

  assert.equal(rule.label, 'Softball');
  assert.equal(rule.phaseLabel, 'Inning');
  assert.deepEqual(rule.stats.slice(0, 4).map((item) => item.id), ['run', 'hit', 'rbi', 'home-run']);
  assert.equal(game.sport, 'softball');
});

test('live scoreboard keeps camera actions compact, labeled, and attached to the scoreboard', () => {
  const game = createGameSession('basketball', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  const rule = getSportRule('basketball');
  const captures: Array<{ kind: string; file?: File }> = [];
  let renderer!: ReturnType<typeof create>;

  act(() => {
    renderer = create(createElement(LiveTrackerGame, {
      currentGame: game,
      rule,
      athleteName: 'Jordan',
      teamName: 'Falcons',
      displayStats: rule.stats.filter((item) => item.featured),
      showAllStats: false,
      saving: false,
      captureNotice: 'Photo ready for Falcons vs Northside.',
      onCapture: (kind, file) => captures.push({ kind, file }),
      onGameChange: () => {},
      onToggleShowAllStats: () => {},
      onLeaveGame: () => {},
      onEndGame: () => {},
    }));
  });

  const scoreboard = renderer.root.findByProps({ 'data-testid': 'live-tracker-scoreboard' });
  const captureControls = renderer.root.findByProps({ 'data-testid': 'live-tracker-capture-controls' });
  assert.equal(captureControls.parent, scoreboard);
  assert.match(captureControls.props.className, /top-3/);
  assert.doesNotMatch(captureControls.props.className, /bottom-/);
  assert.equal(renderer.root.findByProps({ 'data-testid': 'status-stat-tracker-capture-notice' }).props.role, 'status');
  assert.equal(renderer.root.findByProps({ 'data-testid': 'input-stat-tracker-capture-photo' }).props.accept, 'image/*');
  assert.equal(renderer.root.findByProps({ 'data-testid': 'input-stat-tracker-capture-video' }).props.accept, 'video/*');

  const file = { name: 'moment.jpg' } as File;
  act(() => renderer.root.findByProps({ 'data-testid': 'input-stat-tracker-capture-photo' }).props.onChange({
    currentTarget: { files: [file], value: 'selected' },
  }));
  assert.deepEqual(captures, [{ kind: 'photo', file }]);
});

test('profile sport controls the tracker while accounts without one resume their latest sport', () => {
  const olderBasketballGame = createGameSession(
    'basketball',
    { opponent: 'Northside' },
    new Date('2026-09-10T12:00:00Z'),
  );
  const newerVolleyballGame = createGameSession(
    'volleyball',
    { opponent: 'Westview' },
    new Date('2026-09-12T12:00:00Z'),
  );

  const history = { version: 1, games: [newerVolleyballGame, olderBasketballGame] };

  assert.equal(getTrackerSportForProfile(history, 'soccer'), 'soccer');
  assert.equal(getTrackerSportForProfile(history, null), 'volleyball');
  assert.equal(getTrackerSportForProfile({ version: 1, games: [] }, null), null);
  assert.equal(getTrackerSportForProfile({ version: 1, games: [] }, null, 'baseball'), 'baseball');
  assert.equal(getTrackerSportForSession({ version: 1, games: [] }, null, 'baseball'), 'baseball');
  assert.equal(getTrackerSportForSession(history, 'soccer', 'basketball'), 'basketball');
  assert.equal(getTrackerSportForSession(history, 'basketball', 'soccer'), 'soccer');
  assert.equal(getTrackerSportForSession(history, 'soccer'), 'soccer');
  assert.equal(getPreferredTrackerSport({ version: 1, games: [] }, 'baseball'), 'baseball');
});

test('tracker prefers a connected live game and skips explicit finals', () => {
  const selected = getNextScheduledGame([
    { id: 'final', type: 'game', date: '2026-09-19', time: '08:00', opponent: 'Early', status: 'final' },
    { id: 'upcoming', type: 'game', date: '2026-09-19', time: '18:00', opponent: 'Later', status: 'upcoming' },
    { id: 'live', type: 'game', date: '2026-09-18', time: '18:00', opponent: 'Delayed', status: 'live' },
  ]);

  assert.equal(selected?.id, 'live');
});

test('fan-owned game start and end persist locally and to the owned schedule in order', async () => {
  const scheduledGame = {
    id: 'game-1',
    type: 'game',
    date: '2026-09-19',
    time: '18:00',
    opponent: 'Northside',
    location: 'Central Field',
    snacks: '',
    drinks: '',
    notes: '',
    status: 'upcoming' as const,
  };
  const draft: ScheduleDraft = {
    teamName: 'Falcons',
    season: 'Fall 2026',
    events: [scheduledGame],
    template: 0,
  };
  const storage = createMemoryStorage({
    [scheduleStorageKey]: JSON.stringify(draft),
  }) as unknown as Storage;
  const cloudWrites: Array<{ status: string | undefined; completedAt: string | undefined; expectedRevision: number }> = [];
  let revision = 4;
  const updateCloudProject = async (input: {
    data: { project: { events: typeof draft.events }; expectedRevision: number };
  }) => {
    cloudWrites.push({
      status: input.data.project.events[0]?.status,
      completedAt: input.data.project.events[0]?.completedAt,
      expectedRevision: input.data.expectedRevision,
    });
    revision += 1;
    return { revision };
  };
  const ownedScheduleProject = {
    id: 'schedule-1',
    revision: 4,
    project: { tool: 'schedule' as const, events: draft.events },
  };

  let queued = Promise.resolve();
  let latestRevision = ownedScheduleProject.revision;
  const queueStatus = (status: 'live' | 'final', completedAt?: string) => {
    queued = queued
      .catch(() => undefined)
      .then(async () => {
        const updated = await persistScheduledGameStatus({
          scheduledGame,
          status,
          completedAt,
          canWrite: true,
          storage,
          ownedScheduleProject,
          expectedRevision: latestRevision,
          updateCloudProject,
        });
        if (updated) latestRevision = updated.revision;
      });
  };

  queueStatus('live');
  queueStatus('final', '2026-09-22T20:45:00Z');
  await queued;

  assert.equal(readScheduleDraft(storage)?.events[0]?.status, 'final');
  assert.equal(readScheduleDraft(storage)?.events[0]?.completedAt, '2026-09-22T20:45:00Z');
  assert.deepEqual(cloudWrites, [
    { status: 'live', completedAt: undefined, expectedRevision: 4 },
    { status: 'final', completedAt: '2026-09-22T20:45:00Z', expectedRevision: 5 },
  ]);
});

test('ending a fan-owned game stays final locally when its cloud write fails', async () => {
  const scheduledGame = {
    id: 'game-1',
    type: 'game',
    date: '2026-09-19',
    time: '18:00',
    opponent: 'Northside',
    location: '',
    snacks: '',
    drinks: '',
    notes: '',
    status: 'live' as const,
  };
  const draft: ScheduleDraft = {
    teamName: 'Falcons',
    season: 'Fall 2026',
    events: [scheduledGame],
    template: 0,
  };
  const storage = createMemoryStorage({
    [scheduleStorageKey]: JSON.stringify(draft),
  }) as unknown as Storage;

  await assert.rejects(persistScheduledGameStatus({
    scheduledGame,
    status: 'final',
    canWrite: true,
    storage,
    ownedScheduleProject: {
      id: 'schedule-1',
      revision: 8,
      project: { tool: 'schedule', events: draft.events },
    },
    updateCloudProject: async () => {
      throw new Error('cloud unavailable');
    },
  }));

  assert.equal(readScheduleDraft(storage)?.events[0]?.status, 'final');
});

test('connected team schedules remain read-only when tracker actions request phase changes', async () => {
  const scheduledGame = {
    id: 'connected-game',
    type: 'game',
    date: '2026-09-19',
    time: '18:00',
    opponent: 'Westview',
    location: '',
    snacks: '',
    drinks: '',
    notes: '',
    status: 'upcoming' as const,
  };
  const draft: ScheduleDraft = {
    teamName: 'Falcons',
    season: 'Fall 2026',
    events: [scheduledGame],
    template: 0,
  };
  const storage = createMemoryStorage({
    [scheduleStorageKey]: JSON.stringify(draft),
  }) as unknown as Storage;
  let cloudWriteCount = 0;

  await persistScheduledGameStatus({
    scheduledGame,
    status: 'live',
    canWrite: false,
    storage,
    ownedScheduleProject: {
      id: 'schedule-1',
      revision: 2,
      project: { tool: 'schedule', events: draft.events },
    },
    updateCloudProject: async () => {
      cloudWriteCount += 1;
      return { revision: 3 };
    },
  });

  assert.equal(readScheduleDraft(storage)?.events[0]?.status, 'upcoming');
  assert.equal(cloudWriteCount, 0);
});

test('long live tracker names cannot push score or featured stat controls off-screen', () => {
  const game = createGameSession('basketball', {
    opponent: 'The Very Long Opponent Name That Should Stay Inside The Scoreboard',
  }, new Date('2026-09-17T12:00:00Z'));
  const rule = getSportRule('basketball');
  let renderer!: ReturnType<typeof create>;

  act(() => {
    renderer = create(createElement(LiveTrackerGame, {
      currentGame: game,
      rule,
      athleteName: 'Athlete With An Exceptionally Long Name',
      teamName: 'A Team Name That Is Much Longer Than A Phone Should Need To Display',
      displayStats: rule.stats.filter((item) => item.featured),
      showAllStats: false,
      saving: false,
      captureNotice: '',
      onCapture: () => {},
      onGameChange: () => {},
      onToggleShowAllStats: () => {},
      onLeaveGame: () => {},
      onEndGame: () => {},
    }));
  });

  assert.match(
    renderer.root.findByProps({ 'data-testid': 'live-tracker-scoreboard' }).props.className,
    /min-w-0/,
  );
  assert.match(
    renderer.root.findByProps({ 'data-testid': 'live-tracker-matchup' }).props.className,
    /truncate/,
  );
  for (const side of ['athlete', 'opponent']) {
    const scoreCard = renderer.root.findByProps({ 'data-testid': `live-tracker-score-card-${side}` });
    assert.match(scoreCard.props.className, /min-w-0/);
    assert.match(
      renderer.root.findByProps({ 'data-testid': `score-adjust-${side}-increase` }).props.className,
      /shrink-0/,
    );
    assert.match(
      renderer.root.findByProps({ 'data-testid': `score-adjust-${side}-decrease` }).props.className,
      /shrink-0/,
    );
  }

  assert.match(renderer.root.findByType('h2').props.className, /break-words/);
  assert.match(
    renderer.root.findByProps({ 'data-testid': 'live-tracker-stat-controls' }).props.className,
    /min-w-0/,
  );
  const featuredStatButtons = renderer.root.findAll(
    (node) => node.type === 'button'
      && typeof node.props['data-testid'] === 'string'
      && node.props['data-testid'].startsWith('live-stat-'),
  );
  assert.ok(featuredStatButtons.length > 0);
  for (const button of featuredStatButtons) {
    assert.match(button.props.className, /min-w-0/);
    assert.match(button.props.className, /overflow-hidden/);
    for (const label of button.findAllByType('span')) {
      assert.match(label.props.className, /truncate/);
      if (label.props['data-testid']?.startsWith('stat-title-')) {
        assert.match(label.props.className, /text-xs/);
        assert.match(label.props.className, /sm:text-sm/);
      }
    }
  }
});

test('sport rules award points while retaining zero-point stat counts', () => {
  let game = createGameSession('soccer', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  game = addStatEvent(game, 'goal', new Date('2026-09-17T12:01:00Z'));
  game = addStatEvent(game, 'shot', new Date('2026-09-17T12:02:00Z'));

  assert.equal(game.score, 1);
  assert.deepEqual(game.stats, { goal: 1, shot: 1 });
  assert.equal(game.events.length, 2);
});

test('undo reverses the most recent event and its score contribution', () => {
  let game = createGameSession('basketball', {}, new Date('2026-09-17T12:00:00Z'));
  game = addStatEvent(game, 'three-point', new Date('2026-09-17T12:01:00Z'));
  game = addStatEvent(game, 'rebound', new Date('2026-09-17T12:02:00Z'));
  game = undoLastStatEvent(game);

  assert.equal(game.score, 3);
  assert.deepEqual(game.stats, { 'three-point': 1 });
  assert.equal(game.events.length, 1);
});

test('undoing one event removes its paired pass and reception together', () => {
  let game = createGameSession('football', {}, new Date('2026-09-17T12:00:00Z'));
  game = addFootballPassReception(game, new Date('2026-09-17T12:01:00Z'), 22, 'athlete');
  game = addStatEvent(game, 'touchdown', new Date('2026-09-17T12:02:00Z'));

  const result = undoStatEvent(game, game.events[0]!.id);

  assert.deepEqual(result.events.map((event) => event.statId), ['touchdown']);
  assert.deepEqual(result.stats, { touchdown: 1 });
  assert.equal(result.score, 6);
  assert.deepEqual(result.yardStats, {});
});

test('manual score adjustments track both sides and never go below zero', () => {
  let game = createGameSession('basketball', {}, new Date('2026-09-17T12:00:00Z'));
  game = addStatEvent(game, 'three-point', new Date('2026-09-17T12:01:00Z'));
  game = adjustScore(game, 'opponent', 4);
  game = adjustScore(game, 'athlete', -10);

  assert.equal(game.score, 0);
  assert.equal(game.opponentScore, 4);
  assert.equal(game.stats['three-point'], 1);
});

test('paused games ignore stat taps until resumed', () => {
  const game = { ...createGameSession('football', {}, new Date('2026-09-17T12:00:00Z')), status: 'paused' as const };
  assert.deepEqual(addStatEvent(game, 'touchdown'), game);
});

test('season totals only include completed games of the selected sport', () => {
  let soccer = createGameSession('soccer', {}, new Date('2026-09-17T12:00:00Z'));
  soccer = endGame(addStatEvent(soccer, 'goal', new Date('2026-09-17T12:01:00Z')), new Date('2026-09-17T13:00:00Z'));
  const basketball = endGame(createGameSession('basketball', {}, new Date('2026-09-18T12:00:00Z')));

  assert.deepEqual(seasonTotals([soccer, basketball], 'soccer'), {
    gamesPlayed: 1,
    score: 1,
    stats: { goal: 1 },
  });
});

test('game reports calculate season-to-date values through the selected game', () => {
  const first = endGame(
    addStatEvent(createGameSession('soccer', { opponent: 'Northside' }, new Date('2026-09-10T12:00:00Z')), 'goal'),
    new Date('2026-09-10T13:00:00Z'),
  );
  const second = endGame(
    addStatEvent(
      addStatEvent(createGameSession('soccer', { opponent: 'Westview' }, new Date('2026-09-12T12:00:00Z')), 'assist'),
      'assist',
    ),
    new Date('2026-09-12T13:00:00Z'),
  );
  const later = endGame(
    addStatEvent(createGameSession('soccer', { opponent: 'Central' }, new Date('2026-09-14T12:00:00Z')), 'goal'),
    new Date('2026-09-14T13:00:00Z'),
  );
  const otherSport = endGame(createGameSession('basketball', {}, new Date('2026-09-11T12:00:00Z')));

  const report = buildGameReport([later, otherSport, second, first], 'soccer', second.id);

  assert.ok(report);
  assert.deepEqual(report.games.map((game) => game.id), [first.id, second.id, later.id]);
  assert.equal(report.previousGame?.id, first.id);
  assert.deepEqual(report.seasonToDate, {
    gamesPlayed: 2,
    score: 1,
    stats: { goal: 1, assist: 2 },
  });
  assert.equal(report.averages.score, 1); // Games without a recorded score do not lower the average.
  assert.equal(report.averages.stats.assist, 1);
});

test('football reports calculate game, season, and average yard totals', () => {
  let first = createGameSession('football', { opponent: 'Northside' }, new Date('2026-09-10T12:00:00Z'));
  first = addStatEvent(first, 'pass-yard', new Date('2026-09-10T12:01:00Z'), 20);
  first = addStatEvent(first, 'reception', new Date('2026-09-10T12:02:00Z'), 8);
  first = endGame(first, new Date('2026-09-10T13:00:00Z'));

  let second = createGameSession('football', { opponent: 'Westview' }, new Date('2026-09-12T12:00:00Z'));
  second = addStatEvent(second, 'pass-yard', new Date('2026-09-12T12:01:00Z'), 10);
  second = addStatEvent(second, 'rush-yard', new Date('2026-09-12T12:02:00Z'), 5);
  second = addStatEvent(second, 'reception', new Date('2026-09-12T12:03:00Z'), 4);
  second = endGame(second, new Date('2026-09-12T13:00:00Z'));

  const report = buildGameReport([second, first], 'football', second.id);

  assert.ok(report);
  assert.deepEqual(report.selectedGame.yardStats, {
    'pass-yard': 10,
    'rush-yard': 5,
    'receiving-yard': 4,
  });
  assert.deepEqual(report.seasonToDateYards, {
    'pass-yard': 30,
    'rush-yard': 5,
    'receiving-yard': 12,
  });
  assert.equal(report.averages.yards['pass-yard'], 15);
  assert.equal(report.averages.yards['receiving-yard'], 6);
  assert.deepEqual(seasonYardTotals([second, first], 'football'), report.seasonToDateYards);
});

test('game reports safely reject missing and unfinished selections', () => {
  const live = createGameSession('soccer', {}, new Date('2026-09-10T12:00:00Z'));
  assert.equal(buildGameReport([live], 'soccer', live.id), null);
  assert.equal(buildGameReport([], 'soccer', 'missing'), null);
});

test('game report renders every sport stat and closes without changing the report', () => {
  const game = endGame(addStatEvent(
    createGameSession('soccer', { opponent: 'Northside', notes: 'Strong finish.' }),
    'goal',
    new Date(),
    0,
    'athlete',
  ));
  const report = buildGameReport([game], 'soccer', game.id);
  assert.ok(report);
  let closeCount = 0;
  let renderer!: ReturnType<typeof create>;

  act(() => {
    renderer = create(createElement(Router, { hook: () => ['/studio', () => {}] },
      createElement(GameReportView, {
        report,
        rule: getSportRule('soccer'),
        onClose: () => { closeCount += 1; },
        onSelectGame: () => {},
      })));
  });

  assert.equal(renderer.root.findAll((node) => (
    typeof node.props['data-testid'] === 'string'
    && node.props['data-testid'].startsWith('report-stat-')
  )).length, getSportRule('soccer').stats.length);
  assert.match(renderedText(renderer), /Season: 1/);
  assert.match(renderedText(renderer), /Team 0 · Athlete 1/);
   assert.match(renderedText(renderer), /Athlete credited/);
   assert.equal(renderer.root.findByProps({ 'data-testid': 'report-athlete-attribution-goal' }).props['aria-label'], '1 Goal attributed to athlete');
  assert.match(renderedText(renderer), /Strong finish/);
  act(() => renderer.root.findByProps({ 'data-testid': 'game-report-close' }).props.onClick());
  assert.equal(closeCount, 1);
  assert.equal(report.selectedGame.id, game.id);
});

test('game report keeps statistics visible and retries a failed chart download', async () => {
  const first = endGame(addStatEvent(createGameSession('soccer', { opponent: 'Northside' }), 'goal'));
  const second = endGame(addStatEvent(createGameSession('soccer', { opponent: 'Westview' }), 'assist'));
  const report = buildGameReport([first, second], 'soccer', second.id);
  assert.ok(report);
  let loadAttempts = 0;
  let retryCount = 0;
  const TestCharts = () => createElement('div', { 'data-testid': 'loaded-test-charts' }, 'Charts loaded');
  const loadCharts = async () => {
    loadAttempts += 1;
    if (loadAttempts === 1) throw new Error('Network connection lost');
    return { default: TestCharts };
  };
  let renderer!: ReturnType<typeof create>;

  await act(async () => {
    renderer = create(createElement(Router, { hook: () => ['/studio', () => {}] },
      createElement(GameReportView, {
        report,
        rule: getSportRule('soccer'),
        onClose: () => {},
        onSelectGame: () => {},
        loadCharts,
        onRetryCharts: () => { retryCount += 1; },
      })));
  });

  assert.match(renderedText(renderer), /Charts couldn’t load/);
  assert.match(renderedText(renderer), /Season to Date/);
  assert.match(renderedText(renderer), /Box Score/);
  assert.equal(report.selectedGame.id, second.id);

  await act(async () => {
    renderer.root.findByProps({ 'data-testid': 'report-charts-retry' }).props.onClick();
  });

  assert.equal(retryCount, 1);
  assert.equal(loadAttempts, 2);
  assert.match(renderedText(renderer), /Charts loaded/);
  assert.match(renderedText(renderer), /Box Score/);
  assert.equal(report.selectedGame.id, second.id);
});

test('invalid saved tracker payloads normalize to an empty season', () => {
  assert.deepEqual(normalizeTrackerData({ version: 99, games: [{ id: 'bad', sport: 'curling' }] }), {
    version: 1,
    games: [],
  });
});

test('legacy saved games receive safe opponent score and notes defaults', () => {
  const game = createGameSession('soccer', { opponent: 'Northside' });
  const normalized = normalizeTrackerData({ games: [{ ...game, opponentScore: undefined, notes: undefined }] });

  assert.equal(normalized.games[0]?.opponentScore, 0);
  assert.equal(normalized.games[0]?.notes, '');
});

test('football yard data survives normalization, local storage, and cloud payloads', () => {
  let game = createGameSession('football', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z'));
  game = endGame(addStatEvent(game, 'reception', new Date('2026-09-17T12:01:00Z'), 11));
  const storage = createMemoryStorage({
    [getTrackerStorageKeys('yard_user').history]: JSON.stringify({ version: 1, games: [game] }),
  });

  const restored = readStoredTrackerData(storage, 'yard_user');
  assert.equal(restored.games[0]?.trackYards, true);
  assert.deepEqual(restored.games[0]?.yardStats, { 'receiving-yard': 11 });
  assert.equal(restored.games[0]?.events[0]?.yards, 11);
  assert.deepEqual(trackerPayload(restored).games[0]?.yardStats, { 'receiving-yard': 11 });
});

test('reload merges locally saved games with cloud history without replacing either copy', () => {
  const localGame = endGame(
    addStatEvent(createGameSession('soccer', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z')), 'goal'),
    new Date('2026-09-17T13:00:00Z'),
  );
  const cloudGame = endGame(
    addStatEvent(createGameSession('soccer', { opponent: 'Westview' }, new Date('2026-09-16T12:00:00Z')), 'assist'),
    new Date('2026-09-16T13:00:00Z'),
  );

  const merged = mergeTrackerData(
    { version: 1, games: [localGame] },
    { version: 1, games: [cloudGame] },
  );

  assert.deepEqual(merged.games.map((game) => game.id), [localGame.id, cloudGame.id]);
  assert.equal(merged.games.find((game) => game.id === localGame.id)?.opponent, 'Northside');
  assert.equal(seasonTotals(merged.games, 'soccer').gamesPlayed, 2);
});

test('legacy tracker storage migrates into the first signed-in account namespace', () => {
  const game = endGame(createGameSession('soccer', { opponent: 'Northside' }));
  const storage = createMemoryStorage({
    'leaguematrix-stat-tracker': JSON.stringify({ version: 1, games: [game] }),
    'leaguematrix-stat-tracker-active-game': JSON.stringify(createGameSession('basketball', {})),
  });

  const accountA = readStoredTrackerData(storage, 'user_a');
  const activeA = readStoredActiveGame(storage, 'user_a');

  assert.deepEqual(accountA.games.map((item) => item.id), [game.id]);
  assert.equal(activeA?.sport, 'basketball');
  assert.equal(storage.has('leaguematrix-stat-tracker'), false);
  assert.equal(storage.has('leaguematrix-stat-tracker-active-game'), false);
  assert.equal(storage.has(getTrackerStorageKeys('user_a').history), true);
  assert.equal(storage.has(getTrackerStorageKeys('user_a').activeGame), true);
});

test('dashboard inline stats use the same account-scoped active game as Stat Tracker', () => {
  const accountId = 'inline-dashboard-user';
  const storage = createMemoryStorage();
  const game = addStatEvent(
    createGameSession('basketball', { date: '2026-09-21', opponent: 'Rivals' }, new Date('2026-09-21T18:30:00Z')),
    'two-point',
    new Date('2026-09-21T18:32:00Z'),
    0,
    'team',
  );

  saveStoredActiveGame(storage, accountId, game);

  assert.equal(readStoredActiveGame(storage, accountId)?.id, game.id);
  assert.equal(readLocalTrackerSession(storage, accountId).currentGame?.stats['two-point'], 1);
  assert.equal(readLocalTrackerSession(storage, accountId).currentGame?.score, 2);
  saveStoredActiveGame(storage, accountId, null);
  assert.equal(readStoredActiveGame(storage, accountId), null);
});

test('signed-in tracker reload restores the active game into the live scoreboard', () => {
  const accountId = 'user_phone_reload';
  const activeGame = {
    ...addStatEvent(
      createGameSession('basketball', {
        date: '2026-09-17',
        opponent: 'Northside',
        notes: 'Keep attacking the paint.',
      }, new Date('2026-09-17T12:00:00Z')),
      'three-point',
      new Date('2026-09-17T12:01:00Z'),
    ),
    period: 3,
    opponentScore: 41,
  };
  const storage = createMemoryStorage({
    [getTrackerStorageKeys(accountId).activeGame]: JSON.stringify(activeGame),
    [getTrackerStorageKeys('another_account').activeGame]: JSON.stringify(
      createGameSession('soccer', { opponent: 'Different team' }),
    ),
  });

  const restored = readLocalTrackerSession(storage, accountId);
  assert.deepEqual(restored.currentGame, activeGame);
  assert.notEqual(readLocalTrackerSession(storage, 'another_account').currentGame?.id, activeGame.id);
  assert.equal(readLocalTrackerSession(storage, 'another_account').currentGame?.sport, 'soccer');

  const rule = getSportRule('basketball');
  let renderer!: ReturnType<typeof create>;
  act(() => {
    renderer = create(createElement(LiveTrackerGame, {
      currentGame: restored.currentGame!,
      rule,
      athleteName: 'Jordan',
      teamName: 'Northside',
      displayStats: rule.stats.filter((item) => item.featured),
      showAllStats: false,
      saving: false,
      captureNotice: '',
      onCapture: () => {},
      onGameChange: () => {},
      onToggleShowAllStats: () => {},
      onLeaveGame: () => {},
      onEndGame: () => {},
    }));
  });

  assert.equal(
    renderer.root.findByProps({ 'data-testid': 'live-tracker-score-card-athlete' })
      .findAllByType('p')[1]?.children[0],
    '3',
  );
  assert.equal(
    renderer.root.findByProps({ 'data-testid': 'live-tracker-score-card-opponent' })
      .findAllByType('p')[1]?.children[0],
    '41',
  );
  assert.deepEqual(
    renderer.root.findByProps({ 'data-testid': 'live-stat-three-point' }).findAllByType('span')[2]?.children,
    ['1', ' · +3'],
  );
  assert.equal(renderer.root.findByType('textarea').props.value, 'Keep attacking the paint.');
  assert.match(renderedText(renderer), /Quarter 3/);
});

test('a score tap survives tracker refresh and remains in the next sync payload', () => {
  const accountId = 'user_score_refresh';
  const activeGame = createGameSession('basketball', {
    date: '2026-09-17',
    opponent: 'Northside',
  }, new Date('2026-09-17T12:00:00Z'));
  const activeKey = getTrackerStorageKeys(accountId).activeGame;
  const storage = createMemoryStorage({ [activeKey]: JSON.stringify(activeGame) });
  let currentGame = readLocalTrackerSession(storage, accountId).currentGame!;
  let renderer!: ReturnType<typeof create>;

  act(() => {
    renderer = create(createElement(LiveTrackerGame, {
      currentGame,
      rule: getSportRule('basketball'),
      athleteName: 'Jordan',
      teamName: 'Falcons',
      displayStats: getSportRule('basketball').stats.filter((item) => item.featured),
      showAllStats: false,
      saving: false,
      captureNotice: '',
      onCapture: () => {},
      onGameChange: (nextGame: typeof currentGame) => {
        currentGame = nextGame;
        storage.setItem(activeKey, JSON.stringify(nextGame));
      },
      onToggleShowAllStats: () => {},
      onLeaveGame: () => {},
      onEndGame: () => {},
    }));
  });

  act(() => {
    renderer.root.findByProps({ 'data-testid': 'score-adjust-athlete-increase' }).props.onClick();
    renderer.root.findByProps({ 'data-testid': 'score-adjust-opponent-increase' }).props.onClick();
  });

  const refreshed = readLocalTrackerSession(storage, accountId).currentGame;
  assert.equal(refreshed?.score, 1);
  assert.equal(refreshed?.opponentScore, 1);
  const payload = trackerPayload({ version: 1, games: [endGame(refreshed!)] });
  assert.equal(payload.games[0]?.score, 1);
  assert.equal(payload.games[0]?.opponentScore, 1);
});

test('selected conflict history survives reload until cloud sync succeeds', () => {
  const localGame = endGame(createGameSession('soccer', { opponent: 'Northside' }));
  const cloudGame = endGame(createGameSession('soccer', { opponent: 'Westview' }));
  const storage = createMemoryStorage();
  const pending = {
    resolution: 'local' as const,
    data: { version: 1 as const, games: [localGame] },
    cloudData: { version: 1 as const, games: [cloudGame] },
    cloudProject: { id: 'tracker-1', revision: 4 },
  };

  saveStoredTrackerConflict(storage, 'user_a', pending);
  assert.deepEqual(readStoredTrackerConflict(storage, 'user_a'), pending);

  clearStoredTrackerConflict(storage, 'user_a');
  assert.equal(readStoredTrackerConflict(storage, 'user_a'), null);
});

test('retryable cloud failures survive reload per account and clear after confirmation', () => {
  const storage = createMemoryStorage();

  saveStoredTrackerSyncFailure(storage, 'user_a', 'retry');
  saveStoredTrackerSyncFailure(storage, 'user_b', 'revision-conflict');

  assert.equal(readStoredTrackerSyncFailure(storage, 'user_a'), 'retry');
  assert.equal(readStoredTrackerSyncFailure(storage, 'user_b'), 'revision-conflict');
  assert.equal(readStoredTrackerSyncFailure(storage, 'user_c'), null);

  clearStoredTrackerSyncFailure(storage, 'user_a');
  assert.equal(readStoredTrackerSyncFailure(storage, 'user_a'), null);
  assert.equal(readStoredTrackerSyncFailure(storage, 'user_b'), 'revision-conflict');
});

test('reconnect retries ordinary failures only while online and never retries a revision conflict', () => {
  const ordinaryTarget = new EventTarget() as unknown as Pick<Window, 'addEventListener' | 'removeEventListener'>;
  let online = false;
  let retryCount = 0;
  const removeOrdinaryListener = subscribeToTrackerOnlineRetry({
    retryAvailable: true,
    revisionConflict: false,
    saving: false,
    isOnline: () => online,
    targetWindow: ordinaryTarget,
    onRetry: () => { retryCount += 1; },
  });

  ordinaryTarget.dispatchEvent(new Event('online'));
  assert.equal(retryCount, 0);
  online = true;
  ordinaryTarget.dispatchEvent(new Event('online'));
  assert.equal(retryCount, 1);
  removeOrdinaryListener();
  ordinaryTarget.dispatchEvent(new Event('online'));
  assert.equal(retryCount, 1);

  const conflictTarget = new EventTarget() as unknown as Pick<Window, 'addEventListener' | 'removeEventListener'>;
  const removeConflictListener = subscribeToTrackerOnlineRetry({
    retryAvailable: true,
    revisionConflict: true,
    saving: false,
    isOnline: () => true,
    targetWindow: conflictTarget,
    onRetry: () => { retryCount += 1; },
  });
  conflictTarget.dispatchEvent(new Event('online'));
  assert.equal(retryCount, 1);
  removeConflictListener();
});

test('switching accounts and reloading never reads or merges the previous account history', () => {
  const accountAGame = endGame(createGameSession('soccer', { opponent: 'Northside' }));
  const accountBGame = endGame(createGameSession('soccer', { opponent: 'Westview' }));
  const storage = createMemoryStorage({
    [getTrackerStorageKeys('user_a').history]: JSON.stringify({ version: 1, games: [accountAGame] }),
  });

  const accountA = readStoredTrackerData(storage, 'user_a');
  const accountBOnSwitch = readStoredTrackerData(storage, 'user_b');
  storage.setItem(getTrackerStorageKeys('user_b').history, JSON.stringify({ version: 1, games: [accountBGame] }));
  const accountBAfterReload = readStoredTrackerData(storage, 'user_b');
  const accountAAfterSwitchBack = readStoredTrackerData(storage, 'user_a');

  assert.deepEqual(accountA.games.map((item) => item.id), [accountAGame.id]);
  assert.deepEqual(accountBOnSwitch.games, []);
  assert.deepEqual(accountBAfterReload.games.map((item) => item.id), [accountBGame.id]);
  assert.deepEqual(accountAAfterSwitchBack.games.map((item) => item.id), [accountAGame.id]);
  assert.equal(accountBAfterReload.games.some((item) => item.id === accountAGame.id), false);
});

test('a later successful sync preserves games kept locally through a failed sync and reload', () => {
  const firstGame = endGame(
    addStatEvent(createGameSession('basketball', { opponent: 'Northside' }, new Date('2026-09-17T12:00:00Z')), 'three-point'),
    new Date('2026-09-17T13:00:00Z'),
  );
  const secondGame = endGame(
    addStatEvent(createGameSession('basketball', { opponent: 'Westview' }, new Date('2026-09-18T12:00:00Z')), 'two-point'),
    new Date('2026-09-18T13:00:00Z'),
  );

  // The failed update leaves the first completed game only on the device.
  const afterFailedSync = { version: 1 as const, games: [firstGame] };
  // Reload must merge that local copy with the older cloud project rather than
  // replacing it, so the next successful save can send both games.
  const afterReload = mergeTrackerData(afterFailedSync, { version: 1, games: [] });
  const afterLaterSave = mergeTrackerData(
    { ...afterReload, games: [...afterReload.games, secondGame] },
    { version: 1, games: [firstGame, secondGame] },
  );

  assert.deepEqual(afterLaterSave.games.map((game) => game.id), [firstGame.id, secondGame.id]);
  assert.deepEqual(seasonTotals(afterLaterSave.games, 'basketball'), {
    gamesPlayed: 2,
    score: 5,
    stats: { 'three-point': 1, 'two-point': 1 },
  });
});

test('revision conflicts explain how to choose a history without discarding the local game', () => {
  const message = trackerSaveErrorMessage({ status: 409 });
  const recovery = getTrackerSyncRecovery({ status: 409 });

  assert.equal(isTrackerRevisionConflict({ status: 409 }), true);
  assert.match(message, /local history is safe/);
  assert.match(message, /choose which history to keep/);
  assert.equal(recovery.revisionConflict, true);
  assert.equal(recovery.retryAvailable, false);
  assert.match(recovery.message, /syncing again/);
});

test('revision conflicts expose the newer cloud history and revision for in-page resolution', () => {
  const localGame = endGame(createGameSession('soccer', { opponent: 'Northside' }));
  const cloudGame = endGame(createGameSession('soccer', { opponent: 'Westview' }));
  const conflict = getTrackerConflict({
    status: 409,
    data: {
      error: 'Project revision is stale',
      current: {
        id: 'tracker-1',
        revision: 9,
        project: { tool: 'stat-tracker', version: 1, games: [cloudGame] },
      },
    },
  }, { version: 1, games: [localGame] });

  assert.deepEqual(conflict?.cloudProject, { id: 'tracker-1', revision: 9 });
  assert.deepEqual(conflict?.localData.games.map((game) => game.id), [localGame.id]);
  assert.deepEqual(conflict?.cloudData.games.map((game) => game.id), [cloudGame.id]);
});

test('malformed revision conflict payloads do not create an unsafe recovery choice', () => {
  const localData = { version: 1 as const, games: [] };

  assert.equal(getTrackerConflict({ status: 409 }, localData), null);
  assert.equal(getTrackerConflict({
    status: 409,
    data: { current: { id: 'tracker-1', revision: 0, project: {} } },
  }, localData), null);
});

test('ordinary sync failures remain retryable instead of looking like conflicts', () => {
  const recovery = getTrackerSyncRecovery({ status: 503 });

  assert.equal(isTrackerRevisionConflict({ status: 503 }), false);
  assert.match(trackerSaveErrorMessage({ status: 503 }), /Try saving again/);
  assert.equal(recovery.revisionConflict, false);
  assert.equal(recovery.retryAvailable, true);
});

test('completed-game save statuses explain cloud and local outcomes', () => {
  assert.equal(trackerSaveStatusMessage('saving'), 'Saving game to cloud…');
  assert.equal(trackerSaveStatusMessage('cloud-saved'), 'Game saved to cloud');
  assert.equal(
    trackerSaveStatusMessage('local-saved'),
    'Saved on this device — cloud sync needs attention',
  );
});

test('retry preserves locally saved scores and resends them after cloud failure', async () => {
  let firstLiveGame = createGameSession('basketball', { opponent: 'Northside' });
  firstLiveGame = adjustScore(firstLiveGame, 'athlete', 8);
  firstLiveGame = adjustScore(firstLiveGame, 'opponent', 2);
  const firstGame = endGame(firstLiveGame);
  const secondGame = endGame(
    addStatEvent(createGameSession('basketball', { opponent: 'Westview' }), 'two-point'),
  );
  const data = { version: 1 as const, games: [firstGame, secondGame] };
  const accountId = 'user_retry_scores';
  const storage = createMemoryStorage({
    [getTrackerStorageKeys(accountId).history]: JSON.stringify(data),
  });
  const requests: Array<{ projectId: string; data: { project: ReturnType<typeof trackerPayload>; expectedRevision: number } }> = [];
  let attempts = 0;
  const client = {
    createProject: async () => {
      throw new Error('retry should update the existing project');
    },
    updateProject: async (input: typeof requests[number]) => {
      requests.push(input);
      attempts += 1;
      if (attempts === 1) throw { status: 503 };
      return { id: 'tracker-1', revision: 8 };
    },
  };
  const cloudProject = { id: 'tracker-1', revision: 7 };

  await assert.rejects(
    syncTrackerDataToCloud({
      data,
      cloudProject,
      athleteName: 'Jordan',
      guestUsageKey: 'guest-key',
      client,
    }),
    (error: unknown) => (error as { status?: number }).status === 503,
  );
  const localAfterFailure = readLocalTrackerSession(storage, accountId).data;
  assert.equal(localAfterFailure.games[0]?.score, 8);
  assert.equal(localAfterFailure.games[0]?.opponentScore, 2);
  const localReport = buildGameReport(localAfterFailure.games, 'basketball', firstGame.id);
  assert.equal(localReport?.selectedGame.score, 8);
  assert.equal(localReport?.selectedGame.opponentScore, 2);

  const saved = await syncTrackerDataToCloud({
    data: localAfterFailure,
    cloudProject,
    athleteName: 'Jordan',
    guestUsageKey: 'guest-key',
    client,
  });

  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1]?.data.project, trackerPayload(localAfterFailure));
  assert.deepEqual(requests[1]?.data.project.games, [firstGame, secondGame]);
  assert.equal(requests[1]?.data.project.games[0]?.score, 8);
  assert.equal(requests[1]?.data.project.games[0]?.opponentScore, 2);
  assert.equal(requests[1]?.data.expectedRevision, 7);
  assert.deepEqual(saved, { id: 'tracker-1', revision: 8 });
});

test('a revision conflict preserves local history until a selected copy is synced', async () => {
  const localGame = endGame(createGameSession('soccer', { opponent: 'Northside' }));
  const data = { version: 1 as const, games: [localGame] };
  const client = {
    createProject: async () => {
      throw { status: 409 };
    },
    updateProject: async () => {
      throw { status: 409 };
    },
  };

  await assert.rejects(
    syncTrackerDataToCloud({
      data,
      cloudProject: null,
      athleteName: 'Jordan',
      client,
    }),
    (error: unknown) => (error as { status?: number }).status === 409,
  );

  assert.deepEqual(data.games, [localGame]);
  const recovery = getTrackerSyncRecovery({ status: 409 });
  assert.equal(recovery.retryAvailable, false);
  assert.equal(recovery.revisionConflict, true);
  assert.match(recovery.message, /choose which history to keep/);
});
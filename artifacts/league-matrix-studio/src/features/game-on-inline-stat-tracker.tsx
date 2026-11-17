import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { CircleStop, ExternalLink, Minus, Pause, Play, Plus, RotateCcw } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import {
  getListAthleteInvitesQueryKey,
  getListStatTrackerSharesQueryKey,
  useCreateStatTrackerShare,
  useListAthleteInvites,
  useListStatTrackerShares,
  useStartAthleteInviteLive,
  useUpdateStatTrackerShare,
  type StatTrackerShare,
} from '@workspace/api-client-react';
import {
  addStatEvent,
  addFootballPassReception,
  advanceGamePeriod,
  adjustScore,
  countStatEventsByAttribution,
  createGameSession,
  endGame,
  getGamePhaseLabel,
  getSportRule,
  getLiveTrackingStats,
  isAthleteStatAssigned,
  getTrackerStorageKeys,
  getTrackerSportForProfile,
  readStoredActiveGame,
  readStoredTrackerData,
  saveStoredActiveGame,
  sports,
  undoLastStatEvent,
  type GameSession,
  type GameOutcome,
  type Sport,
} from './stat-tracker';
import { buildWorkspaceToolHref } from './workspace-context';
import { TrackerEndGameChoices } from './tracker-end-game-choices';
import { SoccerPeriodChoice } from './tracker-period-controls';
import { saveCompletionHandoff, trackerCompletionHandoffEvent } from './tracker-completion-handoff';
import { clearPendingTrackerCalendarSync, savePendingTrackerCalendarSync, trackerCalendarSyncEvent } from './tracker-calendar-sync';
import { toStatTrackerShareInput } from './stat-tracker-share';
import { AthleteStatSetup } from './athlete-stat-setup';
import './game-on-inline-stat-tracker.css';

type GameOnInlineStatTrackerProps = {
  userId?: string | null;
  sport: Sport | null;
  athleteName: string;
  teamName: string;
  eventId: string;
  date: string;
  time: string;
  location: string;
  opponent: string;
  onGameEnded?: (completedAt: string) => Promise<void>;
};

function eventMatchesGame(game: GameSession, date: string, opponent: string, eventId?: string) {
  if (game.sourceEventId) return game.sourceEventId === eventId;
  return game.date === date
    && game.opponent.trim().toLowerCase() === opponent.trim().toLowerCase();
}

function findCompletedGame(userId: string, date: string, opponent: string, eventId?: string) {
  const { games } = readStoredTrackerData(window.localStorage, userId);
  const exact = eventId && [...games].reverse().find((candidate) => (
    candidate.status === 'final' && candidate.sourceEventId === eventId
  ));
  if (exact) return exact;
  const legacy = games.filter((candidate) => (
    candidate.status === 'final' && !candidate.sourceEventId && eventMatchesGame(candidate, date, opponent, eventId)
  ));
  return legacy.length === 1 ? legacy[0] : null;
}

function initials(name: string) {
  return name.trim().split(/\s+/).filter(Boolean).slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '').join('') || 'A';
}

export function GameOnInlineStatTracker({
  userId,
  sport,
  athleteName,
  teamName,
  eventId,
  date,
  time,
  location,
  opponent,
  onGameEnded,
}: GameOnInlineStatTrackerProps) {
  const [, setLocation] = useLocation();
  const titleId = useId();
  const endConfirmationId = useId();
  const endConfirmationHeadingId = useId();
  const currentGameRef = useRef<GameSession | null>(null);
  const endGameButtonRef = useRef<HTMLButtonElement>(null);
  const cancelEndGameButtonRef = useRef<HTMLButtonElement>(null);
  const completedStatusRef = useRef<HTMLDivElement>(null);
  const savingFinalRef = useRef(false);
  const wasConfirmingEndGame = useRef(false);
  const focusCompletedStatusOnEnd = useRef(false);
  const [game, setGame] = useState<GameSession | null>(null);
  const [completedGame, setCompletedGame] = useState<GameSession | null>(null);
  const [otherActiveGame, setOtherActiveGame] = useState<GameSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [sportChoiceRequired, setSportChoiceRequired] = useState(false);
  const [athleteSetupOpen, setAthleteSetupOpen] = useState(false);
  const [setupSport, setSetupSport] = useState<Sport | null>(null);
  const [athleteAssignedStatIds, setAthleteAssignedStatIds] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [calendarStatusSyncing, setCalendarStatusSyncing] = useState(false);
  const [calendarStatusSyncError, setCalendarStatusSyncError] = useState('');
  const [savingFinal, setSavingFinal] = useState(false);
  const [endedElsewhere, setEndedElsewhere] = useState(false);
  const [confirmEndGame, setConfirmEndGame] = useState(false);
  const [includeFinalScore, setIncludeFinalScore] = useState(false);
  const [manualOutcome, setManualOutcome] = useState<GameOutcome | null>(null);
  const [liveTapStatus, setLiveTapStatus] = useState('');
  const [liveTapError, setLiveTapError] = useState('');
  const [liveTapRetry, setLiveTapRetry] = useState(0);
  const [liveTapShare, setLiveTapShare] = useState<StatTrackerShare | null>(null);
  const liveTapShareRef = useRef<StatTrackerShare | null>(null);
  const attemptedLiveTapGameId = useRef<string | null>(null);
  const liveShareUpdateQueue = useRef(Promise.resolve());
  const queryClient = useQueryClient();
  const athleteInvitesQuery = useListAthleteInvites({
    query: {
      enabled: Boolean(userId),
      queryKey: [...getListAthleteInvitesQueryKey(), userId],
      staleTime: 10_000,
    },
  });
  const trackerShareQueryKey = [...getListStatTrackerSharesQueryKey(), userId];
  const trackerSharesQuery = useListStatTrackerShares({
    query: {
      enabled: Boolean(userId && game),
      queryKey: trackerShareQueryKey,
      staleTime: 10_000,
    },
  });
  const createLiveTrackerShare = useCreateStatTrackerShare();
  const updateLiveTrackerShare = useUpdateStatTrackerShare();
  const startAthleteLive = useStartAthleteInviteLive();
  const trackerHref = buildWorkspaceToolHref('stats', {
    id: eventId,
    type: 'game',
    date,
    time,
    location,
    opponent,
  });

  const setCurrentGame = (next: GameSession | null) => {
    currentGameRef.current = next;
    setGame(next);
  };

  useEffect(() => {
    if (confirmEndGame) {
      cancelEndGameButtonRef.current?.focus();
    } else if (wasConfirmingEndGame.current) {
      endGameButtonRef.current?.focus();
    }
    wasConfirmingEndGame.current = confirmEndGame;
  }, [confirmEndGame]);

  useEffect(() => {
    if (completedGame && focusCompletedStatusOnEnd.current) {
      completedStatusRef.current?.focus();
      focusCompletedStatusOnEnd.current = false;
    }
  }, [completedGame]);

  useEffect(() => {
    setConfirmEndGame(false);
  }, [game?.id]);

  const createEventGame = (chosenSport?: Sport, athleteAssignedStatIds?: string[]) => {
    if (!userId) return;
    try {
      const storedData = readStoredTrackerData(window.localStorage, userId);
      const nextSport = chosenSport ?? getTrackerSportForProfile(storedData, sport);
      if (!nextSport) {
        setSportChoiceRequired(true);
        return;
      }
      if (athleteAssignedStatIds === undefined) {
        setSetupSport(nextSport);
        setAthleteAssignedStatIds([]);
        setAthleteSetupOpen(true);
        return;
      }
      const next = createGameSession(nextSport, {
        date,
        opponent,
        sourceEventId: eventId,
        ...(nextSport === 'soccer' ? { soccerPeriodFormat: null } : {}),
        athleteAssignedStatIds,
      });
      saveStoredActiveGame(window.localStorage, userId, next);
      setOtherActiveGame(null);
      setCompletedGame(null);
      setEndedElsewhere(false);
      setCurrentGame(next);
      setSportChoiceRequired(false);
      setAthleteSetupOpen(false);
      setSetupSport(null);
      setAthleteAssignedStatIds([]);
      setError('');
    } catch {
      setError('This game could not be saved on this device. Check storage access and try again.');
    }
  };

  const publishLiveTrackerGame = (next: GameSession) => {
    if (!liveTapShareRef.current || liveTapShareRef.current.game.id !== next.id) return Promise.resolve();
    liveShareUpdateQueue.current = liveShareUpdateQueue.current.catch(() => undefined).then(async () => {
      const currentShare = liveTapShareRef.current;
      if (!currentShare || currentShare.game.id !== next.id) return;
      const data = {
        ...toStatTrackerShareInput(next, athleteName, teamName),
        expectedRevision: currentShare.revision,
      };
      try {
        const updated = await updateLiveTrackerShare.mutateAsync({
          shareToken: currentShare.shareToken,
          data,
        });
        liveTapShareRef.current = updated;
        setLiveTapShare(updated);
      } catch (error) {
        const refreshed = await trackerSharesQuery.refetch();
        const latest = (refreshed.data ?? queryClient.getQueryData<StatTrackerShare[]>(trackerShareQueryKey))
          ?.find((share) => share.shareToken === currentShare.shareToken);
        if (!latest || latest.game.id !== next.id) {
          setLiveTapError('The live scoreboard could not sync. Tracking is still saved on this device.');
          return;
        }
        try {
          const updated = await updateLiveTrackerShare.mutateAsync({
            shareToken: latest.shareToken,
            data: {
              ...toStatTrackerShareInput(next, athleteName, teamName),
              expectedRevision: latest.revision,
            },
          });
          liveTapShareRef.current = updated;
          setLiveTapShare(updated);
          setLiveTapError('');
        } catch {
          setLiveTapError('The live scoreboard could not sync. Tracking is still saved on this device.');
        }
      }
      if (next.status === 'final') {
        await queryClient.invalidateQueries({ queryKey: getListAthleteInvitesQueryKey() });
        setLiveTapStatus('Game Day Live ended. Family Live Taps are closed for this game.');
      }
    });
    return liveShareUpdateQueue.current;
  };

  useEffect(() => {
    const activeGame = game;
    if (
      !activeGame
      || activeGame.status !== 'live'
      || !userId
      || !athleteInvitesQuery.isSuccess
      || attemptedLiveTapGameId.current === activeGame.id
    ) return;
    const invite = athleteInvitesQuery.data?.find((candidate) => (
      !candidate.paused && candidate.sport === activeGame.sport
    ));
    if (!invite) return;

    attemptedLiveTapGameId.current = activeGame.id;
    setLiveTapError('');
    setLiveTapStatus('');
    void (async () => {
      try {
        const share = await createLiveTrackerShare.mutateAsync({
          data: toStatTrackerShareInput(activeGame, athleteName, teamName),
        });
        if (currentGameRef.current?.id !== activeGame.id) return;
        liveTapShareRef.current = share;
        setLiveTapShare(share);
        await startAthleteLive.mutateAsync({
          inviteToken: invite.inviteToken,
          data: { shareToken: share.shareToken },
        });
        await queryClient.invalidateQueries({ queryKey: getListStatTrackerSharesQueryKey() });
        await queryClient.invalidateQueries({ queryKey: getListAthleteInvitesQueryKey() });
        setLiveTapStatus('Game Day Live is active. The public HYPE Card shows the scoreboard; family Live Taps require QR access.');
        const latestGame = currentGameRef.current;
        if (latestGame?.id === activeGame.id) await publishLiveTrackerGame(latestGame);
      } catch (error) {
        const detail = error && typeof error === 'object' && 'data' in error
          ? (error as { data?: { error?: string } }).data?.error
          : null;
        setLiveTapError(detail || 'The game is tracking on this device, but Game Day Live and family Live Taps could not start.');
      }
    })();
  }, [
    game?.id,
    game?.status,
    userId,
    athleteInvitesQuery.data,
    athleteInvitesQuery.isSuccess,
    liveTapRetry,
  ]);

  useEffect(() => {
    if (!game || !liveTapShare || game.id !== liveTapShare.game.id) return;
    const timer = window.setTimeout(() => { void publishLiveTrackerGame(game); }, 450);
    return () => window.clearTimeout(timer);
  }, [game, liveTapShare?.shareToken]);

  useEffect(() => {
    setLoading(true);
    setError('');
    setOtherActiveGame(null);
    setCompletedGame(null);
    setEndedElsewhere(false);
    setSportChoiceRequired(false);
    setCurrentGame(null);

    if (!userId) {
      setLoading(false);
      return;
    }

    try {
      const activeGame = readStoredActiveGame(window.localStorage, userId);
      if (activeGame) {
        if (eventMatchesGame(activeGame, date, opponent, eventId)) setCurrentGame(activeGame);
        else setOtherActiveGame(activeGame);
      } else {
        const completed = findCompletedGame(userId, date, opponent, eventId);
        if (completed) setCompletedGame(completed);
        else if (!getTrackerSportForProfile(readStoredTrackerData(window.localStorage, userId), sport)) {
          setSportChoiceRequired(true);
        }
      }
    } catch {
      setError('The saved Stat Tracker game could not be opened on this device.');
    } finally {
      setLoading(false);
    }
  }, [userId, date, opponent, sport, eventId]);

  useEffect(() => {
    if (!userId) return;
    const key = getTrackerStorageKeys(userId).activeGame;
    const handleStorage = (event: StorageEvent) => {
      if (event.storageArea && event.storageArea !== window.localStorage) return;
      if (event.key !== key) return;
      try {
        const activeGame = readStoredActiveGame(window.localStorage, userId);
        if (!activeGame) {
          setOtherActiveGame(null);
          setCurrentGame(null);
          const completed = findCompletedGame(userId, date, opponent, eventId);
          setCompletedGame(completed);
          setEndedElsewhere(!completed);
          return;
        }
        setEndedElsewhere(false);
        if (eventMatchesGame(activeGame, date, opponent, eventId)) {
          setOtherActiveGame(null);
          setCompletedGame(null);
          setCurrentGame(activeGame);
        } else {
          setCurrentGame(null);
          setCompletedGame(null);
          setOtherActiveGame(activeGame);
        }
      } catch {
        setError('The saved Stat Tracker game could not be refreshed.');
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [userId, date, opponent, eventId]);

  const updateGame = (change: (current: GameSession) => GameSession) => {
    const current = currentGameRef.current;
    if (!current) return;
    const next = change(current);
    setCurrentGame(next);
    if (!userId) return;
    try {
      saveStoredActiveGame(window.localStorage, userId, next);
      setError('');
    } catch {
      setError('This update could not be saved on this device. Check storage access before continuing.');
    }
  };

  const syncCompletedGameToCalendar = async (completed: GameSession) => {
    if (!onGameEnded) return true;
    setCalendarStatusSyncing(true);
    setCalendarStatusSyncError('');
    try {
      await onGameEnded(completed.endedAt ?? new Date().toISOString());
      if (userId) {
        try {
          clearPendingTrackerCalendarSync(window.localStorage, userId, completed.id);
          window.dispatchEvent(new Event(trackerCalendarSyncEvent));
        } catch {
          // A successful Calendar update remains successful even if cleanup storage is unavailable.
        }
      }
      return true;
    } catch (error) {
      const status = error && typeof error === 'object' && 'status' in error ? error.status : null;
      setCalendarStatusSyncError(
        status === 409
          ? 'Stats are saved on this device, but Calendar changed while this game was open. Retry to update the latest schedule.'
          : 'Stats are saved on this device, but the Calendar game could not be marked Final. Check your connection and retry the Calendar update.',
      );
      if (userId) {
        try {
          savePendingTrackerCalendarSync(window.localStorage, userId, {
            eventId, gameId: completed.id, completedAt: completed.endedAt ?? new Date().toISOString(),
          });
          window.dispatchEvent(new Event(trackerCalendarSyncEvent));
        } catch {
          setCalendarStatusSyncError('Stats are saved, but Calendar could not be updated or queued for retry. Keep this tracker open and retry the Calendar update.');
        }
      }
      return false;
    } finally {
      setCalendarStatusSyncing(false);
    }
  };

  const finishDashboardHandoff = (completed: GameSession) => {
    if (!userId) return false;
    try {
      saveCompletionHandoff(window.localStorage, userId, completed.id, 'local-saved');
      window.dispatchEvent(new Event(trackerCompletionHandoffEvent));
      setLocation('/studio');
      return true;
    } catch {
      setError('Stats and Calendar are saved, but the dashboard completion could not open. Open the full tracker to review this game.');
      return false;
    }
  };

  const finishGame = async () => {
    const current = currentGameRef.current;
    if (!current || !userId || savingFinalRef.current) return;
    savingFinalRef.current = true;
    setSavingFinal(true);
    let handedOff = false;
    try {
      const completed = endGame({ ...current, ...(manualOutcome ? { outcome: manualOutcome } : {}) }, new Date(), includeFinalScore);
      await publishLiveTrackerGame(completed);
      const storedData = readStoredTrackerData(window.localStorage, userId);
      const nextData = {
        ...storedData,
        games: [...storedData.games.filter((savedGame) => savedGame.id !== completed.id), completed],
      };
      window.localStorage.setItem(getTrackerStorageKeys(userId).history, JSON.stringify(nextData));
      saveStoredActiveGame(window.localStorage, userId, null);
      setCurrentGame(null);
      setOtherActiveGame(null);
      setEndedElsewhere(false);
      setConfirmEndGame(false);
      setError('');
      if (await syncCompletedGameToCalendar(completed)) {
        handedOff = finishDashboardHandoff(completed);
      }
      if (!handedOff) {
        focusCompletedStatusOnEnd.current = true;
        setCompletedGame(completed);
      }
    } catch {
      setError('The game could not be saved and handed off. Keep this tracker open, check device storage, and try ending the game again.');
    } finally {
      savingFinalRef.current = false;
      if (!handedOff) setSavingFinal(false);
    }
  };

  const rule = game ? getSportRule(game.sport) : null;
  const featuredStats = rule?.stats.filter((item) => item.featured && !item.liveHidden) ?? [];
  const assignedAdditionalStats = rule && game && Array.isArray(game.athleteAssignedStatIds)
    ? rule.stats.filter((item) => (
      !item.liveHidden
      && game.athleteAssignedStatIds?.includes(item.id)
      && !featuredStats.some((featured) => featured.id === item.id)
    ))
    : [];
  const inlineStats = [...featuredStats, ...assignedAdditionalStats];
  const stats = rule
    ? getLiveTrackingStats(rule.id, inlineStats.length ? inlineStats : rule.stats.filter((item) => !item.liveHidden).slice(0, 6))
    : [];
  const setupStats = setupSport
    ? setupSport === 'football'
      ? getLiveTrackingStats('football', getSportRule('football').stats.filter((item) => !item.liveHidden))
      : getSportRule(setupSport).stats.filter((item) => !item.liveHidden)
    : [];

  return (
    <section className="game-on-quick-tracker" aria-labelledby={titleId} data-testid={`game-on-inline-stat-tracker-${eventId}`}>
      <div className="game-on-quick-tracker__heading">
        <div className="game-on-quick-tracker__heading-copy">
          <p className="game-on-quick-tracker__eyebrow">Game day · Stat Tracker</p>
          <h3 id={titleId} tabIndex={-1} className="game-on-quick-tracker__title">
            {opponent ? `vs ${opponent}` : 'Live scoreboard'}
          </h3>
        </div>
        <Link href={trackerHref} className="game-on-quick-tracker__full-link" data-testid={`link-card-stats-${eventId}`}>
          Full tracker <ExternalLink size={14} aria-hidden="true" />
        </Link>
      </div>

      {liveTapStatus && (
        <p className="game-on-quick-tracker__message" role="status" data-testid="status-inline-athlete-live">
          {liveTapStatus}
        </p>
      )}
      {liveTapError && (
        <div className="game-on-quick-tracker__message" role="alert" data-testid="error-inline-athlete-live">
          <p>{liveTapError}</p>
          {game?.status === 'live' && (
            <button
              type="button"
              className="game-on-quick-tracker__primary"
              onClick={() => {
                attemptedLiveTapGameId.current = null;
                setLiveTapRetry((value) => value + 1);
              }}
              data-testid="button-retry-inline-athlete-live"
            >
              Retry Game Day Live
            </button>
          )}
        </div>
      )}

      {loading ? (
        <p className="game-on-quick-tracker__message" role="status">Opening this game’s tracker…</p>
      ) : !userId ? (
        <div className="game-on-quick-tracker__message">
          <p>Sign in to save the scoreboard and tap stats for this game.</p>
          <Link href={trackerHref} className="game-on-quick-tracker__primary">Sign in to track stats</Link>
        </div>
      ) : otherActiveGame ? (
        <div className="game-on-quick-tracker__message" role="alert" data-testid="status-inline-tracker-conflict">
          <p>
            Another game is already open in Stat Tracker
            {otherActiveGame.opponent ? `: vs ${otherActiveGame.opponent}` : ''}. Its stats are safe; finish it before starting this game.
          </p>
          <Link href={trackerHref} className="game-on-quick-tracker__primary">Open the active tracker</Link>
        </div>
      ) : savingFinal ? (
        <p className="game-on-quick-tracker__finishing" role="status" data-testid="status-inline-tracker-finishing">
          Saving your game and preparing the summary…
        </p>
      ) : endedElsewhere && !game ? (
        <div className="game-on-quick-tracker__message" role="status">
          <p>This game was ended in another tab.</p>
          <Link href={trackerHref} className="game-on-quick-tracker__primary">Open Stat Tracker</Link>
        </div>
      ) : completedGame && !game ? (
        <div ref={completedStatusRef} tabIndex={-1} className="game-on-quick-tracker__message" role="status" data-testid="status-inline-tracker-completed">
          <p>This game is ended and saved on this device. Open the full tracker to review or sync it.</p>
          {error && <p className="game-on-quick-tracker__save-warning" role="alert">{error}</p>}
          {calendarStatusSyncing && (
            <p className="game-on-quick-tracker__save-warning" role="status" data-testid="status-inline-calendar-sync">
              Updating this game’s Calendar status…
            </p>
          )}
          {calendarStatusSyncError && (
            <div className="game-on-quick-tracker__save-warning" role="alert" data-testid="error-inline-calendar-sync">
              <p>{calendarStatusSyncError}</p>
              <button
                type="button"
                className="game-on-quick-tracker__primary"
                disabled={calendarStatusSyncing}
                onClick={() => { if (completedGame) void syncCompletedGameToCalendar(completedGame).then((synced) => { if (synced) finishDashboardHandoff(completedGame); }); }}
                data-testid="button-inline-retry-calendar-sync"
              >
                Retry Calendar update
              </button>
            </div>
          )}
          <Link href={trackerHref} className="game-on-quick-tracker__primary">Open full tracker</Link>
        </div>
      ) : athleteSetupOpen && !game && setupSport ? (
        <div className="game-on-quick-tracker__message game-on-quick-tracker__athlete-setup" data-testid="inline-athlete-stat-setup">
          <AthleteStatSetup
            athleteName={athleteName}
            stats={setupStats}
            selectedStatIds={athleteAssignedStatIds}
            onChange={setAthleteAssignedStatIds}
            testIdPrefix={`inline-${eventId}`}
          />
          <p>Tap the large stat button for a team stat. Selected stats also get a player-initial button.</p>
          <div className="game-on-quick-tracker__athlete-setup-actions">
            <button type="button" className="game-on-quick-tracker__game-action" onClick={() => setAthleteSetupOpen(false)} data-testid={`button-inline-cancel-athlete-setup-${eventId}`}>
              Back
            </button>
            <button type="button" className="game-on-quick-tracker__primary" onClick={() => createEventGame(setupSport, athleteAssignedStatIds)} data-testid={`button-inline-confirm-athlete-setup-${eventId}`}>
              Start {getSportRule(setupSport).label} tracking
            </button>
          </div>
        </div>
      ) : sportChoiceRequired && !game ? (
        <div className="game-on-quick-tracker__message" role="group" aria-label="Choose a sport before tracking" data-testid="inline-tracker-sport-choice">
          <p>Choose a sport to start tracking this game.</p>
          {error && <p className="game-on-quick-tracker__save-warning" role="alert">{error}</p>}
          <div className="game-on-quick-tracker__sport-choices">
            {sports.map((option) => (
              <button
                key={option}
                type="button"
                className="game-on-quick-tracker__primary game-on-quick-tracker__sport-choice"
                onClick={() => createEventGame(option)}
                data-testid={`button-inline-start-sport-${option}`}
              >
                Start {getSportRule(option).label}
              </button>
            ))}
          </div>
        </div>
      ) : !game ? (
        <div className="game-on-quick-tracker__message" data-testid="inline-tracker-ready">
          <p>This game is not tracking yet. Press Start game when you’re ready.</p>
          {error && <p className="game-on-quick-tracker__save-warning" role="alert">{error}</p>}
          <button
            type="button"
            className="game-on-quick-tracker__primary"
            onClick={() => createEventGame()}
            data-testid="button-inline-start-game"
          >
            Start game
          </button>
        </div>
      ) : game && rule && game.sport === 'soccer' && game.soccerPeriodFormat === null ? (
        <div className="game-on-quick-tracker__message" data-testid="inline-soccer-period-setup">
          <p>Choose the soccer game format before recording plays.</p>
          <SoccerPeriodChoice
            value={null}
            onChange={(format) => updateGame((current) => ({ ...current, soccerPeriodFormat: format }))}
            className="mt-3"
          />
          {error && <p className="game-on-quick-tracker__save-warning" role="alert">{error}</p>}
        </div>
      ) : game && rule ? (
        <>
          <div className="game-on-quick-tracker__scoreboard" data-testid="game-on-inline-scoreboard" aria-live="polite">
            <div className="game-on-quick-tracker__scoreboard-top">
              <span className={`game-on-quick-tracker__live${game.status === 'paused' ? ' game-on-quick-tracker__live--paused' : ''}`} data-testid="game-on-inline-status">
                <span aria-hidden="true" /> {game.status === 'paused' ? 'Paused' : 'Live'}
              </span>
              <span className="game-on-quick-tracker__period" data-testid="inline-tracker-period">{getGamePhaseLabel(game)} {game.period}</span>
            </div>
            <div className="game-on-quick-tracker__score-grid">
              {([
                ['athlete', teamName || athleteName || 'Your score', game.score],
                ['opponent', opponent || 'Opponent', game.opponentScore],
              ] as const).map(([side, label, score]) => (
                <div className="game-on-quick-tracker__score-card" key={side} data-testid={`game-on-inline-score-${side}`}>
                  <span className="game-on-quick-tracker__score-label">{label}</span>
                  <strong className="game-on-quick-tracker__score-value" data-testid={`game-on-inline-score-value-${side}`}>{score}</strong>
                  <div className="game-on-quick-tracker__score-actions">
                    <button type="button" disabled={game.status !== 'live'} onClick={() => updateGame((current) => adjustScore(current, side, -1))} aria-label={`Subtract one from ${label}`} data-testid={`button-inline-score-${side}-decrease`}><Minus size={16} aria-hidden="true" /></button>
                    <button type="button" disabled={game.status !== 'live'} onClick={() => updateGame((current) => adjustScore(current, side, 1))} aria-label={`Add one to ${label}`} data-testid={`button-inline-score-${side}-increase`}><Plus size={16} aria-hidden="true" /></button>
                  </div>
                </div>
              ))}
            </div>
            <div className="game-on-quick-tracker__period-row">
              <span>Now tracking {getGamePhaseLabel(game).toLowerCase()} {game.period}</span>
              <button
                type="button"
                disabled={confirmEndGame}
                onClick={() => updateGame(advanceGamePeriod)}
                aria-label={`Advance to ${getGamePhaseLabel(game)} ${game.period + 1}`}
                data-testid="button-inline-advance-game-period"
              >
                Next {getGamePhaseLabel(game)}
              </button>
            </div>
          </div>

          <div className="game-on-quick-tracker__stats-heading">
            <div>
              <p className="game-on-quick-tracker__eyebrow">Tap a stat</p>
              <p className="game-on-quick-tracker__stats-summary">
                {Object.values(game.stats).reduce((sum, count) => sum + count, 0)} plays · {game.score} pts
              </p>
            </div>
          </div>

          <div className="game-on-quick-tracker__stat-grid">
            {stats.map((item) => {
              const isPassReception = game.sport === 'football' && item.id === 'pass-reception';
              const athleteStatEnabled = isAthleteStatAssigned(game, item.id);
              const rawCounts = countStatEventsByAttribution(game, isPassReception ? ['pass-yard', 'reception'] : [item.id]);
              const counts = isPassReception
                ? { team: Math.ceil(rawCounts.team / 2), athlete: Math.ceil(rawCounts.athlete / 2) }
                : rawCounts;
              const count = isPassReception
                ? Math.max(game.stats['pass-yard'] ?? 0, game.stats.reception ?? 0)
                : game.stats[item.id] ?? 0;
              return (
                <div className="game-on-quick-tracker__stat-card" key={item.id} data-athlete-enabled={athleteStatEnabled ? 'true' : 'false'} data-testid={`card-inline-stat-${item.id}`}>
                  <button
                    type="button"
                    disabled={game.status !== 'live'}
                    onClick={() => updateGame((current) => isPassReception
                      ? addFootballPassReception(current, new Date(), 0, 'team', 'athlete')
                      : addStatEvent(current, item.id, new Date(), 0, 'team', undefined, 'athlete'))}
                    aria-label={`Record ${item.label} for ${teamName || 'team'}`}
                    data-testid={`button-tap-stat-${eventId}-${item.id}-team`}
                  >
                    <span className="game-on-quick-tracker__stat-label">{item.shortLabel}</span>
                    <strong>{count}</strong>
                    <span className="game-on-quick-tracker__stat-counts">Team {counts.team} · Athlete {counts.athlete}</span>
                  </button>
                  {athleteStatEnabled && <button
                    type="button"
                    disabled={game.status !== 'live'}
                    onClick={() => updateGame((current) => isPassReception
                      ? addFootballPassReception(current, new Date(), 0, 'athlete', 'athlete')
                      : addStatEvent(current, item.id, new Date(), 0, 'athlete', undefined, 'athlete'))}
                    aria-label={`Record ${item.label} for ${athleteName || 'athlete'}`}
                    data-testid={`button-tap-stat-${eventId}-${item.id}-athlete`}
                    className="game-on-quick-tracker__athlete-tap"
                  >
                    {initials(athleteName)}
                  </button>}
                </div>
              );
            })}
          </div>
          <button
            type="button"
            className="game-on-quick-tracker__undo"
            disabled={game.status !== 'live' || game.events.length === 0}
            onClick={() => updateGame(undoLastStatEvent)}
            aria-label="Undo last stat"
            data-testid="button-inline-stat-undo"
          >
            <RotateCcw size={15} aria-hidden="true" /> Undo last stat
          </button>
          {error && <p className="game-on-quick-tracker__save-warning" role="alert">{error}</p>}
          {confirmEndGame ? (
            <div
              className="game-on-quick-tracker__game-confirmation"
              id={endConfirmationId}
              role="group"
              aria-labelledby={endConfirmationHeadingId}
              data-testid="confirm-inline-end-game"
            >
              <div role="alert">
                <p id={endConfirmationHeadingId} className="game-on-quick-tracker__confirmation-title">End this game?</p>
                <p className="game-on-quick-tracker__confirmation-copy">This saves the current stats as a completed game on this device.</p>
              </div>
              <TrackerEndGameChoices
                score={game.score}
                opponentScore={game.opponentScore}
                includeFinalScore={includeFinalScore}
                onIncludeFinalScoreChange={setIncludeFinalScore}
                manualOutcome={manualOutcome}
                onManualOutcomeChange={setManualOutcome}
              />
              <div className="game-on-quick-tracker__game-confirmation-actions">
                <button
                  type="button"
                  ref={cancelEndGameButtonRef}
                  onClick={() => setConfirmEndGame(false)}
                  data-testid="button-inline-cancel-end-game"
                >
                  {game.status === 'paused' ? 'Keep game paused' : 'Keep tracking'}
                </button>
                <button type="button" className="game-on-quick-tracker__confirm-end" onClick={finishGame} data-testid="button-inline-confirm-end-game">
                  <CircleStop size={15} aria-hidden="true" /> End &amp; save game
                </button>
              </div>
            </div>
          ) : (
            <div className="game-on-quick-tracker__game-actions" data-testid="inline-tracker-game-actions">
              <button
                type="button"
                className="game-on-quick-tracker__game-action"
                onClick={() => updateGame((current) => ({ ...current, status: current.status === 'paused' ? 'live' : 'paused' }))}
                aria-label={game.status === 'paused' ? 'Resume live tracking' : 'Pause this game'}
                data-testid="button-inline-toggle-game-pause"
              >
                {game.status === 'paused' ? <Play size={15} aria-hidden="true" /> : <Pause size={15} aria-hidden="true" />}
                {game.status === 'paused' ? 'Resume game' : 'Pause game'}
              </button>
              <button
                type="button"
                ref={endGameButtonRef}
                className="game-on-quick-tracker__game-action game-on-quick-tracker__game-action--end"
                 onClick={() => { setIncludeFinalScore(game.scoreRecorded === true || game.score > 0 || game.opponentScore > 0); setManualOutcome(null); setConfirmEndGame(true); }}
                aria-controls={endConfirmationId}
                data-testid="button-inline-end-game"
              >
                <CircleStop size={15} aria-hidden="true" /> End game
              </button>
            </div>
          )}
          <p className="game-on-quick-tracker__save-note" role="status">Stats save on this device and are ready when you open the full tracker.</p>
        </>
      ) : (
        <p className="game-on-quick-tracker__message game-on-quick-tracker__message--error" role="alert">The Stat Tracker could not start for this game.</p>
      )}
    </section>
  );
}
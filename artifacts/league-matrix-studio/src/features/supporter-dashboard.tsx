import { lazy, Suspense, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { BackNavigationLink } from '@/components/back-navigation-link';
import { AdminEntryLink } from './admin-console';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetSupporterActiveGameQueryKey,
  getGetAthleteFanCardQueryKey,
  getListAthleteInvitesQueryKey,
  getListProjectsQueryKey,
  getListOwnedGameOnCardsQueryKey,
  useGetSupporterActiveGame,
  useListAthleteInvites,
  useUpdateAthleteInvite,
  useListProjects,
  useListOwnedGameOnCards,
  useDeleteOwnedGameOnCard,
  useUpdateSupporterActiveGame,
  type OwnedAthleteInvite,
} from '@workspace/api-client-react';
import {
  CalendarDays, Zap, MapPin, Trophy, ChevronRight, User,
  ArrowLeft, ArrowRight, PenSquare, Loader2, AlertTriangle, X,
  Menu, Bell, ShieldCheck
} from 'lucide-react';
import { differenceInCalendarDays, format, parseISO, isValid } from 'date-fns';
import {
  getActiveSupporterGame,
  getVisibleSupporterSelection,
  getSupporterGameStage,
  getSupporterFanCardHref,
  getSupporterFanCard,
  getSupporterFanCardReconnectionCandidates,
  getSupporterPreparationContext,
  getSupporterDashboardContextEvent,
  getSupporterPreparationCopy,
  getSupporterWeekRecommendation,
  getSupporterStageAcknowledgmentKey,
  hasAcknowledgedSupporterGameStage,
  acknowledgeSupporterGameStage,
  parseSupporterStorageSyncEvent,
  readSupporterActiveGame,
  saveSupporterActiveGame,
  supporterActiveGameStorageKey,
  supporterToolRoutes,
  type SupporterGameStage,
} from './supporter-dashboard-model';
import type { ScheduleEventStatus } from './schedule-draft';
import { HypeCardReplyInboxTrigger } from './hype-card-reply-inbox';
import { DashboardFeedbackBubble } from './support-center';
import {
  SupporterDashboardChecklist,
  SupporterDashboardChecklistCompletionDialog,
  type SupporterDashboardChecklistProps,
} from './supporter-dashboard-checklist';
import {
  isDashboardChecklistComplete,
  type DashboardChecklistItemId,
} from './supporter-dashboard-checklist-state';
import { GameOnCardPanel } from './game-on-card';
import { GameOnInlineEditor } from './game-on-inline-editor';
import {
  GameOnDashboardCollection,
  type GameOnCardRenderOptions,
  type DashboardGameOnCard,
} from './game-on-dashboard-collection';
import { buildGameOnDashboardEntries, getFeaturedGameOnCardId, getNextGameOnDashboardEntry, getRecentlyCompletedGameOnCard, sortGameOnCardsByDate, type GameOnDashboardEntry, type OwnedGameOnShare } from './game-on-dashboard-model';
import {
  offlineGameOnCardDraftsStorageKey,
  readOfflineGameOnCardDrafts,
  readSavedGameOnCards,
  removeOfflineGameOnCardDraft,
  removeSavedGameOnCard,
  type OfflineGameOnCardDraft,
  type SavedGameOnCard,
} from './game-on-card-storage';
import { resolveGameOnTimeZone } from './game-on-timezone';
import { combineTrackerReviewHistory, getTrackerStorageKeys, readStoredTrackerData, type GameSession, type Sport } from './stat-tracker';
import { consumeCompletionHandoff, trackerCompletionHandoffEvent } from './tracker-completion-handoff';
import { TrackerCompletionDialog } from './tracker-completion-dialog';
import { buildSupporterGameRecord } from './supporter-game-record-model';
import { SupporterGameOnSummary } from './supporter-game-on-summary';
import { FanBaseEntry } from './fan-base-owner-card';
import { SupporterEventGuidanceMessageBoard } from './supporter-event-guidance-message-board';
import { SupporterHypeCardPreview } from './supporter-hype-card-preview';
import { NotificationSettings } from './notification-settings';
import {
  DashboardInstallInstructionsDialog,
  DashboardInstallReminder,
} from './dashboard-install-reminder';
import { useAppInstallPrompt } from './app-install-prompt';
import { HypeManagerTaskCard } from './hype-manager-wallet';
import {
  dismissEventDaySharing,
  eventDaySharingDismissalPrefix,
  getOwnerEventDayReminders,
  hasDismissedEventDaySharing,
} from './event-day-sharing-model';
import { trackEvent } from '../lib/analytics';
import {
  readWorkspaceEventContext,
  saveWorkspaceEventContext,
  workspaceEventContextStorageKey,
} from './workspace-context';
import './supporter-dashboard-pixl.css';
import './supporter-game-on-summary.css';
import './supporter-profile-wallet.css';
import './supporter-dashboard-locker.css';

type SupporterGameOnCollectionCard = GameOnDashboardEntry & Pick<
  DashboardGameOnCard,
  'layoutId' | 'offlineDraftId' | 'recordedGameId' | 'isUnsavedDraft' | 'isOfflineDraft'
>;

const SupporterStatTrends = lazy(() => import('./supporter-stat-trends'));

export interface SupporterProfile {
  displayName: string;
  teamName: string;
  seasonName?: string;
  athleteName: string;
  jerseyNumber: string;
  position: string;
  relationship: string;
  accessMode: 'full' | 'guest' | null;
  sport: Sport | null;
}

export interface SupporterEvent {
  id: string;
  calendarProjectId?: string;
  type: 'game' | 'practice' | 'meeting';
  date: string;
  time: string;
  timezone?: string;
  status?: ScheduleEventStatus;
  completedAt?: string;
  location: string;
  opponent?: string;
  notes?: string;
}

function readRecordedScoreGameIds(storage: Storage, accountId: string) {
  try {
    const stored = JSON.parse(storage.getItem(getTrackerStorageKeys(accountId).history) ?? '{}') as {
      games?: unknown;
    };
    if (!Array.isArray(stored.games)) return new Set<string>();
    return new Set(
      stored.games.flatMap((entry): string[] => {
        if (typeof entry !== 'object' || entry === null) return [];
        const game = entry as Record<string, unknown>;
        if (typeof game.scoreRecorded === 'boolean') {
          return typeof game.id === 'string' && game.scoreRecorded ? [game.id] : [];
        }
        return typeof game.id === 'string'
          && typeof game.score === 'number'
          && Number.isFinite(game.score)
          && typeof game.opponentScore === 'number'
          && Number.isFinite(game.opponentScore)
          ? [game.id]
          : [];
      }),
    );
  } catch {
    return new Set<string>();
  }
}

export interface SupporterScheduleOption {
  id: string;
  label: string;
  name?: string;
  teamName: string;
  season: string;
  revision?: number;
  updatedAt: string | Date;
  eventCount: number;
}

export interface SupporterDashboardViewProps {
  profile: SupporterProfile;
  userId?: string | null;
  eventsOnly?: boolean;
  showDashboardChecklist?: boolean;
  dashboardChecklistCheckedItemIds?: DashboardChecklistItemId[];
  onSaveDashboardChecklistProgress?: (checkedItemIds: DashboardChecklistItemId[]) => Promise<void>;
  onDismissDashboardChecklist?: (checkedItemIds: DashboardChecklistItemId[]) => Promise<void>;
  prepUserId?: string | null;
  events: SupporterEvent[];
  onSaveCalendarEvent?: (event: SupporterEvent) => Promise<void>;
  onCompleteScheduledGame?: (eventId: string, completedAt: string) => Promise<void>;
  selectionSyncReady?: boolean;
  onSignOut?: () => void;
}

function formatDateDisplay(dateStr: string) {
  try {
    const d = parseISO(dateStr);
    if (isValid(d)) {
      return format(d, 'MMM d, yyyy');
    }
  } catch {
    // ignore
  }
  return dateStr;
}

function formatTimeDisplay(time: string) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!match) return time;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return time;
  const suffix = hours >= 12 ? 'PM' : 'AM';
  const displayHour = hours % 12 || 12;
  return `${displayHour}:${match[2]} ${suffix}`;
}

function getUpcomingEventCardTitle(
  card: Pick<DashboardGameOnCard, 'type' | 'opponent'>,
  teamName: string,
) {
  if (card.type === 'game') {
    return card.opponent
      ? `${teamName || 'Your team'} vs ${card.opponent}`
      : (teamName ? `${teamName} game` : 'Game');
  }
  return card.opponent.trim() || 'Practice';
}

function formatDaysUntil(dateStr: string) {
  const date = parseISO(dateStr);
  if (!isValid(date)) return 'Next event';
  const days = differenceInCalendarDays(date, new Date());
  if (days <= 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  return `${days} days`;
}

function getEventDateParts(dateStr: string) {
  try {
    const d = parseISO(dateStr);
    if (isValid(d)) {
      return {
        month: format(d, 'MMM'),
        day: format(d, 'd'),
        dayOfWeek: format(d, 'EEE')
      };
    }
  } catch (e) {
    // ignore
  }
  return { month: 'TBD', day: '-', dayOfWeek: '' };
}

const stageCopy: Record<SupporterGameStage, {
  label: string;
  kicker: string;
  description: string;
  accent: string;
}> = {
  upcoming: {
    label: 'Get ready',
    kicker: 'Next up',
    description: 'Pack the details now so your next event feels easy.',
    accent: 'Preparation',
  },
  live: {
    label: 'Capture the game',
    kicker: 'Capture window open',
    description: 'Your capture window is open. Start game day and save the moments worth replaying.',
    accent: 'Capture',
  },
  completed: {
    label: 'Send the hype',
    kicker: 'After the whistle',
    description: 'Turn the best part of the game into something worth sharing.',
    accent: 'Celebrate',
  },
};

export function SupporterDashboardView({
  profile,
  userId,
  eventsOnly = false,
  showDashboardChecklist = false,
  dashboardChecklistCheckedItemIds = [],
  onSaveDashboardChecklistProgress,
  onDismissDashboardChecklist,
  prepUserId,
  events,
  onSaveCalendarEvent,
  onCompleteScheduledGame,
  selectionSyncReady = true,
  onSignOut,
}: SupporterDashboardViewProps) {
  const queryClient = useQueryClient();
  const activeGameSelectionQueryKey = [...getGetSupporterActiveGameQueryKey(), userId ?? null];
  const activeGameSelectionQuery = useGetSupporterActiveGame({
    query: {
      enabled: Boolean(userId && selectionSyncReady),
      queryKey: activeGameSelectionQueryKey,
      staleTime: 0,
      refetchOnMount: 'always',
      refetchOnWindowFocus: true,
    },
  });
  const athleteInvitesQuery = useListAthleteInvites({
    query: {
      enabled: Boolean(userId),
      queryKey: [...getListAthleteInvitesQueryKey(), userId ?? null],
      staleTime: 0,
      refetchOnMount: 'always',
      refetchOnWindowFocus: true,
      retry: false,
    },
  });
  const fanCardHref = getSupporterFanCardHref(athleteInvitesQuery.data ?? [], profile);
  const savedFanCard = getSupporterFanCard(athleteInvitesQuery.data ?? [], profile);
  const fanCardReconnectionCandidates = getSupporterFanCardReconnectionCandidates(
    athleteInvitesQuery.data ?? [],
    profile,
  );
  const updateAthleteInvite = useUpdateAthleteInvite();
  const [reconnectingFanCardToken, setReconnectingFanCardToken] = useState<string | null>(null);
  const [fanCardReconnectError, setFanCardReconnectError] = useState('');
  const reconnectFanCard = useCallback(async (invite: OwnedAthleteInvite): Promise<boolean> => {
    if (!userId || !profile.athleteName.trim() || !profile.teamName.trim()) return false;
    setReconnectingFanCardToken(invite.inviteToken);
    setFanCardReconnectError('');
    try {
      await updateAthleteInvite.mutateAsync({
        inviteToken: invite.inviteToken,
        data: {
          athleteName: profile.athleteName.trim(),
          teamName: profile.teamName.trim(),
          seasonName: invite.seasonName,
          seasonEndsAt: invite.seasonEndsAt,
          timezone: invite.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
          sport: invite.sport,
          trackerProjectId: invite.trackerProjectId,
          scheduleProjectId: null,
          showHypeCard: invite.showHypeCard,
          showStats: invite.showStats,
          showSchedule: false,
          showEvents: invite.showEvents,
          hypesEnabled: invite.hypesEnabled,
          paused: invite.paused,
        },
      });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getListAthleteInvitesQueryKey() }),
        queryClient.invalidateQueries({ queryKey: getGetAthleteFanCardQueryKey(invite.inviteToken) }),
      ]);
      return true;
    } catch {
      setFanCardReconnectError('We couldn’t reconnect that card. Your saved design is unchanged; try again.');
      return false;
    } finally {
      setReconnectingFanCardToken(null);
    }
  }, [profile.athleteName, profile.teamName, queryClient, updateAthleteInvite.mutateAsync, userId]);
  const updateActiveGameSelection = useUpdateSupporterActiveGame();
  const deleteOwnedGameOnCard = useDeleteOwnedGameOnCard();
  const mobileMenuButtonRef = useRef<HTMLButtonElement>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [currentTime, setCurrentTime] = useState(() => new Date());
  const {
    action: installAction,
    isIOS: installIsIOS,
    showInstructions: showInstallInstructions,
    handleInstall: handleInstallPrompt,
    dismissInstructions: dismissInstallInstructions,
  } = useAppInstallPrompt();
  const ownedGameOnCardsQuery = useListOwnedGameOnCards({
    query: {
      enabled: Boolean(userId),
      queryKey: [...getListOwnedGameOnCardsQueryKey(), userId ?? null],
      refetchOnWindowFocus: true,
    },
  });
  const trackerProjectsQuery = useListProjects({
    query: {
      enabled: Boolean(userId),
      queryKey: [...getListProjectsQueryKey(), userId ?? null],
      staleTime: 0,
      refetchOnMount: 'always',
    },
  });
  const [localGameOnCards, setLocalGameOnCards] = useState<SavedGameOnCard[]>(() => userId ? readSavedGameOnCards(userId) : []);
  const [localGameOnCardDrafts, setLocalGameOnCardDrafts] = useState<OfflineGameOnCardDraft[]>(
    () => userId ? readOfflineGameOnCardDrafts(userId) : [],
  );
  const [cardSelection, setCardSelection] = useState<{ kind: 'event' | 'share'; id: string; nonce: number } | null>(null);
  const [gameOnCardOutcome, setGameOnCardOutcome] = useState('');
  const [newCardDraft, setNewCardDraft] = useState<{
    id: string;
    nonce: number;
    event: SupporterEvent;
    sourceEventId: string;
    editing: boolean;
  } | null>(null);
  const [cardLayoutIds, setCardLayoutIds] = useState<Record<string, string>>({});
  const [justCompleted, setJustCompleted] = useState<{ game: GameSession; saveStatus: 'cloud-saved' | 'local-saved' } | null>(null);
  const [dashboardChecklistCompletionOpen, setDashboardChecklistCompletionOpen] = useState(false);
  const [eventDayDismissalVersion, setEventDayDismissalVersion] = useState(0);
  const eventDayDialogRef = useRef<HTMLDivElement>(null);
  const eventDayReturnFocusRef = useRef<HTMLElement | null>(null);
  const eventDayWasOpenRef = useRef(false);
  const skipEventDayFocusReturnRef = useRef(false);
  useEffect(() => {
    setJustCompleted(null);
    if (!userId) return;
    const showCompletion = () => {
      const handoff = consumeCompletionHandoff(window.localStorage, userId);
      if (!handoff) return;
      const game = readStoredTrackerData(window.localStorage, userId).games.find(
        (item) => item.id === handoff.gameId && item.status === 'final',
      );
      if (game) setJustCompleted({ game, saveStatus: handoff.saveStatus });
    };
    showCompletion();
    window.addEventListener(trackerCompletionHandoffEvent, showCompletion);
    return () => window.removeEventListener(trackerCompletionHandoffEvent, showCompletion);
  }, [userId]);
  const nextNewCardNonce = useRef(0);
  const [isDesktopDashboard, setIsDesktopDashboard] = useState(() => (
    typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches
  ));
  useEffect(() => {
    setCardSelection(null);
    setNewCardDraft(null);
    setCardLayoutIds({});
    setLocalGameOnCards(userId ? readSavedGameOnCards(userId) : []);
    setLocalGameOnCardDrafts(userId ? readOfflineGameOnCardDrafts(userId) : []);
    if (!userId) return;
    const syncCards = (event: StorageEvent) => {
      if (event.storageArea && event.storageArea !== window.localStorage) return;
      if (
        event.key
        && event.key !== `pixlsports-game-on-card:${userId}`
        && event.key !== `pixlsports-game-on-cards:${userId}`
        && event.key !== offlineGameOnCardDraftsStorageKey(userId)
      ) return;
      setLocalGameOnCards(readSavedGameOnCards(userId));
      setLocalGameOnCardDrafts(readOfflineGameOnCardDrafts(userId));
      void queryClient.invalidateQueries({ queryKey: getListOwnedGameOnCardsQueryKey() });
    };
    window.addEventListener('storage', syncCards);
    return () => window.removeEventListener('storage', syncCards);
  }, [userId, queryClient]);
  const refreshLocalGameOnCardDrafts = useCallback(() => {
    setLocalGameOnCardDrafts(userId ? readOfflineGameOnCardDrafts(userId) : []);
  }, [userId]);
  const selectionTouchedForUserRef = useRef<string | null>(null);
  const lastReconciledRemoteSelectionRef = useRef<{ userId: string; gameId: string | null } | null>(null);
  const [selectionSyncError, setSelectionSyncError] = useState(false);
  const [selectedGameId, setSelectedGameId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    return readWorkspaceEventContext(window.localStorage)?.id
      ?? readSupporterActiveGame(window.localStorage);
  });
  useEffect(() => {
    const interval = window.setInterval(() => setCurrentTime(new Date()), 30_000);
    return () => window.clearInterval(interval);
  }, []);
  useEffect(() => {
    const desktop = window.matchMedia('(min-width: 1024px)');
    const updateViewport = () => setIsDesktopDashboard(desktop.matches);
    updateViewport();
    desktop.addEventListener('change', updateViewport);
    return () => desktop.removeEventListener('change', updateViewport);
  }, []);

  const gameEvents = events.filter((event) => event.type === 'game');
  const activeJourneyEvents = events.filter((event) => event.type !== 'meeting');
  const selectedWorkspaceEvent = getVisibleSupporterSelection(
    activeJourneyEvents,
    selectedGameId,
    currentTime,
  );
  const weekRecommendation = getSupporterWeekRecommendation(
    activeJourneyEvents,
    currentTime,
  );
  const recommendedPreparationEvent = selectedWorkspaceEvent ?? getSupporterPreparationContext(
    weekRecommendation,
    gameEvents,
    selectedGameId,
    false,
    currentTime,
  );
  const nextGame = getActiveSupporterGame(gameEvents, selectedGameId, currentTime);
  const serverCardShares = ownedGameOnCardsQuery.data ?? [];
  const serverCardTokens = new Set(serverCardShares.map((share) => share.shareToken));
  const localCardShares: OwnedGameOnShare[] = localGameOnCards
    .filter((card) => !serverCardTokens.has(card.shareToken))
    .map((card) => ({
      shareToken: card.shareToken,
      title: card.title,
      createdAt: card.savedAt,
      events: [{ ...card.event, type: card.event.type ?? 'game' }],
    }));
  const ownedGameOnShares: OwnedGameOnShare[] = [...serverCardShares, ...localCardShares];
  const trackerData = userId ? readStoredTrackerData(window.localStorage, userId) : null;
  const cloudTrackerProject = [...(trackerProjectsQuery.data ?? [])]
    .filter((project) => project.project.tool === 'stat-tracker')
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())[0];
  const completedLocalGames = userId
    ? combineTrackerReviewHistory(trackerData, cloudTrackerProject?.project).games.filter((game) => game.status === 'final')
    : [];
  const recordedGameForCard = (card: { type: string; date: string; opponent: string; eventId?: string }) => {
    if (card.type !== 'game') return undefined;
    const exact = card.eventId && completedLocalGames.find((game) => game.sourceEventId === card.eventId);
    if (exact) return exact;
    const matchesLegacy = (date: string, opponent: string) => (
      date === card.date && opponent.trim().toLowerCase() === card.opponent.trim().toLowerCase()
    );
    const matchingCards = dashboardCards.filter((entry) => entry.type === 'game' && matchesLegacy(entry.date, entry.opponent));
    const matchingGames = completedLocalGames.filter((game) => !game.sourceEventId && matchesLegacy(game.date, game.opponent));
    return matchingCards.length === 1 && matchingGames.length === 1 ? matchingGames[0] : undefined;
  };
  const scoredGameIds = userId ? readRecordedScoreGameIds(window.localStorage, userId) : new Set<string>();
  const recordSport = profile.sport ?? trackerData?.games.find((game) => game.status === 'final')?.sport ?? null;
  const gameRecord = buildSupporterGameRecord(trackerData?.games ?? [], scoredGameIds, recordSport);
  const dashboardCards = buildGameOnDashboardEntries(events, ownedGameOnShares, profile.athleteName, currentTime, completedLocalGames);
  const recommendedGameCard = getNextGameOnDashboardEntry(dashboardCards, currentTime);
  const recommendedGame: SupporterEvent | undefined = recommendedGameCard ? {
    id: recommendedGameCard.eventId,
    type: 'game',
    date: recommendedGameCard.date,
    time: recommendedGameCard.time,
    timezone: recommendedGameCard.timezone,
    location: recommendedGameCard.location,
    opponent: recommendedGameCard.opponent,
    status: recommendedGameCard.status === 'Live' ? 'live' : 'upcoming',
  } : undefined;
  const contextEvent = getSupporterDashboardContextEvent(
    recommendedPreparationEvent,
    nextGame,
    recommendedGame,
    currentTime,
  );
  const newDraftCollectionCard: SupporterGameOnCollectionCard | null = newCardDraft ? {
    id: newCardDraft.id,
    layoutId: newCardDraft.id,
    eventId: newCardDraft.event.id,
    type: newCardDraft?.event.type === 'practice' ? 'practice' as const : 'game' as const,
    athleteName: profile.athleteName || 'Your athlete',
    opponent: newCardDraft?.event.opponent ?? '',
    date: newCardDraft?.event.date ?? '',
    time: newCardDraft?.event.time ?? '',
    timezone: newCardDraft?.event.timezone,
    location: newCardDraft?.event.location ?? '',
    status: 'Draft' as const,
    isPublished: false,
    isUnsavedDraft: true,
  } : null;
  const offlineDraftCollectionCards: SupporterGameOnCollectionCard[] = localGameOnCardDrafts.map((draft) => {
    const id = `offline-draft:${draft.id}`;
    return {
      id,
      offlineDraftId: draft.id,
      layoutId: cardLayoutIds[id] ?? id,
      eventId: draft.event.id,
      type: draft.event.type === 'practice' ? 'practice' as const : 'game' as const,
      athleteName: profile.athleteName || 'Your athlete',
      opponent: draft.event.opponent,
      date: draft.event.date,
      time: draft.event.time,
      timezone: draft.event.timezone,
      location: draft.event.location,
      status: 'Draft' as const,
      isPublished: false,
      isUnsavedDraft: true,
      isOfflineDraft: true,
    };
  });
  const replacedScheduleEventIds = new Set([
    ...(newCardDraft && newCardDraft.sourceEventId !== 'new' ? [newCardDraft.sourceEventId] : []),
    ...localGameOnCardDrafts
      .filter((draft) => draft.sourceEventId !== 'new')
      .map((draft) => draft.sourceEventId),
  ]);
  const collectionCards: SupporterGameOnCollectionCard[] = sortGameOnCardsByDate([
    ...dashboardCards
      .filter((card) => !replacedScheduleEventIds.has(card.eventId))
       .map((card) => ({ ...card, layoutId: cardLayoutIds[card.id] ?? card.id, recordedGameId: recordedGameForCard(card)?.id })),
    ...offlineDraftCollectionCards,
    ...(newDraftCollectionCard ? [newDraftCollectionCard] : []),
  ]);
  const featuredCardId = getFeaturedGameOnCardId(collectionCards, currentTime);
  const updateNewCardDraft = useCallback((event: SupporterEvent, sourceEventId: string) => {
    setNewCardDraft((previous) => {
      if (!previous) return previous;
      if (previous
        && previous.sourceEventId === sourceEventId
        && previous.event.id === event.id
        && previous.event.type === event.type
        && previous.event.date === event.date
        && previous.event.time === event.time
        && previous.event.timezone === event.timezone
        && previous.event.location === event.location
        && previous.event.opponent === event.opponent) return previous;
      return { ...previous, event, sourceEventId };
    });
  }, []);
  const cancelCardDraft = useCallback((draftId: string) => {
    if (newCardDraft?.id === draftId) {
      setNewCardDraft(null);
      setCardSelection(null);
      return;
    }
    const prefix = 'offline-draft:';
    const offlineDraftId = draftId.startsWith(prefix) ? draftId.slice(prefix.length) : null;
    if (userId && offlineDraftId) {
      removeOfflineGameOnCardDraft(userId, offlineDraftId);
      setLocalGameOnCardDrafts(readOfflineGameOnCardDrafts(userId));
    }
    setCardSelection(null);
  }, [newCardDraft?.id, userId]);
  const openCardWorkspace = () => {
    setCardSelection(null);
    let idToReveal: string;
    if (newCardDraft) {
      idToReveal = newCardDraft.id;
      setNewCardDraft((previous) => previous ? { ...previous, editing: true } : previous);
    } else {
      const nonce = ++nextNewCardNonce.current;
      const id = `new-card-${nonce}`;
      idToReveal = id;
      const eventId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `game-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const event: SupporterEvent = {
        id: eventId,
        type: 'game',
        date: '',
        time: '',
        timezone: resolveGameOnTimeZone(savedFanCard?.timezone ?? undefined),
        location: '',
        opponent: '',
        status: 'upcoming',
      };
      setNewCardDraft({ id, nonce, event, sourceEventId: 'new', editing: true });
    }
    requestAnimationFrame(() => requestAnimationFrame(() => {
      document.querySelector(`[data-testid="card-game-on-${idToReveal}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
    }));
  };
  const selectCard = (id: string) => {
    if (newCardDraft?.editing) {
      if (newCardDraft.id !== id) return;
      setNewCardDraft((previous) => previous ? { ...previous, editing: false } : previous);
      return;
    }
    if (newCardDraft?.id === id) {
      setCardSelection(null);
      setNewCardDraft((previous) => previous ? { ...previous, editing: true } : previous);
      return;
    }
    setCardSelection((previous) => previous?.id === id ? null : {
      kind: id.startsWith('share:') ? 'share' : 'event', id, nonce: (previous?.nonce ?? 0) + 1,
    });
  };
  const handleGameOnCardChanged = (selectedId?: string, notice?: string, preserveLiveCard = false) => {
    const draftId = newCardDraft?.editing ? newCardDraft.id : null;
    const creatingFromDraft = draftId !== null;
    if (notice) {
      const outcome = creatingFromDraft
        ? notice.replace(/^Event Card saved\./, 'Event Card created and opened.')
        : notice;
      setGameOnCardOutcome(outcome);
      window.setTimeout(() => {
        setGameOnCardOutcome((current) => current === outcome ? '' : current);
      }, 8000);
    }
    if (userId) {
      setLocalGameOnCards(readSavedGameOnCards(userId));
      setLocalGameOnCardDrafts(readOfflineGameOnCardDrafts(userId));
    }
    void queryClient.invalidateQueries({ queryKey: getListOwnedGameOnCardsQueryKey() });
    if (creatingFromDraft) {
      if (selectedId && draftId) {
        setCardLayoutIds((previous) => ({ ...previous, [selectedId]: draftId }));
      }
      setNewCardDraft(null);
      if (selectedId) {
        setCardSelection((previous) => ({
          kind: selectedId.startsWith('share:') ? 'share' : 'event',
          id: selectedId,
          nonce: (previous?.nonce ?? 0) + 1,
        }));
      } else {
        setCardSelection(null);
      }
    } else if (!preserveLiveCard) {
      setCardSelection(null);
    }
  };
  const saveDashboardChecklistProgress = async (checkedItemIds: DashboardChecklistItemId[]) => {
    if (!onSaveDashboardChecklistProgress) return;
    await onSaveDashboardChecklistProgress(checkedItemIds);
    if (isDashboardChecklistComplete(checkedItemIds)) {
      setDashboardChecklistCompletionOpen(true);
    }
  };
  const dashboardChecklistProps: SupporterDashboardChecklistProps | undefined = showDashboardChecklist
    && userId
    && onSaveDashboardChecklistProgress
    && onDismissDashboardChecklist
    ? {
        userId,
        profileHref: supporterToolRoutes.profile,
        hypeCardHref: supporterToolRoutes.hypeCard,
        checkedItemIds: dashboardChecklistCheckedItemIds,
        installAction,
        installInstructionsOpen: showInstallInstructions,
        installDeviceClass: isDesktopDashboard ? 'desktop' : 'mobile',
        onInstall: () => handleInstallPrompt(isDesktopDashboard ? 'desktop' : 'mobile'),
        onCreateEventCard: openCardWorkspace,
        onSaveProgress: saveDashboardChecklistProgress,
        onDismiss: onDismissDashboardChecklist,
      }
    : undefined;
  const dashboardChecklist = dashboardChecklistProps
    ? (
      <SupporterDashboardChecklist
        key={`${userId}-${isDesktopDashboard ? 'desktop' : 'mobile'}`}
        {...dashboardChecklistProps}
      />
    )
    : undefined;
  const deleteGameOnCard = useCallback(async (card: DashboardGameOnCard) => {
    if (!userId) throw new Error('Sign in to delete this Event Card.');
    if (!card.shareToken) throw new Error('This card is not saved yet.');

    const result = await deleteOwnedGameOnCard.mutateAsync({ shareToken: card.shareToken });
    removeSavedGameOnCard(userId, card.shareToken);
    setLocalGameOnCards((current) => current.filter((saved) => saved.shareToken !== card.shareToken));
    setCardSelection(null);
    void queryClient.invalidateQueries({ queryKey: getListOwnedGameOnCardsQueryKey() });
    void queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
    return result;
  }, [deleteOwnedGameOnCard, queryClient, userId]);
  const renderSelectedGameOnCard = (
    card: (typeof collectionCards)[number],
    surface: 'mobile' | 'desktop',
    options: GameOnCardRenderOptions,
  ) => {
    if (card.offlineDraftId) {
      const offlineDraft = localGameOnCardDrafts.find((draft) => draft.id === card.offlineDraftId);
      if (!offlineDraft) return null;
      if ((surface === 'desktop') !== isDesktopDashboard) return null;
      return <GameOnCardPanel
        key={`offline-draft:${offlineDraft.id}`}
        profile={profile}
        userId={userId}
        events={events}
        selectedCard={null}
        startFresh
        embedded
        initialDraft={offlineDraft.event as SupporterEvent}
        initialSourceEventId={offlineDraft.sourceEventId}
        offlineDraft={offlineDraft}
        onOfflineDraftSaved={refreshLocalGameOnCardDrafts}
        onOfflineDraftRemoved={refreshLocalGameOnCardDrafts}
        onSaveCalendarEvent={onSaveCalendarEvent}
        existingCardTokensByEventId={Object.fromEntries(dashboardCards.filter((entry) => entry.shareToken).map((entry) => [entry.eventId, entry.shareToken!]))}
        onChanged={handleGameOnCardChanged}
      />;
    }
    if (newCardDraft?.editing && card.id === newCardDraft.id) {
      if ((surface === 'desktop') !== isDesktopDashboard) return null;
      return <GameOnCardPanel
        key={`new:${newCardDraft.nonce}`}
        profile={profile}
        userId={userId}
        events={events}
        selectedCard={null}
        startFresh
        embedded
        initialDraft={newCardDraft.event}
        initialSourceEventId={newCardDraft.sourceEventId}
        onDraftChange={updateNewCardDraft}
        onSaveCalendarEvent={onSaveCalendarEvent}
        existingCardTokensByEventId={Object.fromEntries(dashboardCards.filter((entry) => entry.shareToken).map((entry) => [entry.eventId, entry.shareToken!]))}
        onChanged={handleGameOnCardChanged}
      />;
    }
    return userId ? (
      <GameOnInlineEditor
        card={card}
        scheduledEvent={events.find((event) => event.id === card.eventId)}
        teamName={profile.teamName}
        userId={userId}
        view={options.view}
        onOpenPrep={options.onOpenPrep}
        onOpenTracker={options.onOpenTracker}
        onSaveCalendarEvent={onSaveCalendarEvent ?? (async () => { throw new Error('Calendar editing is unavailable. Refresh and try again.'); })}
        onChanged={handleGameOnCardChanged}
      />
    ) : null;
  };
  const renderMobileSelectedGameOnCard = (card: (typeof collectionCards)[number], options: GameOnCardRenderOptions) => renderSelectedGameOnCard(card, 'mobile', options);
  const renderDesktopSelectedGameOnCard = (card: (typeof collectionCards)[number], options: GameOnCardRenderOptions) => renderSelectedGameOnCard(card, 'desktop', options);
  const gameStage: SupporterGameStage = contextEvent
      ? getSupporterGameStage(contextEvent, currentTime, { includePregameCaptureWindow: false })
      : 'upcoming';
  const recommendedGameStage = recommendedGame
    ? getSupporterGameStage(recommendedGame, currentTime, { includePregameCaptureWindow: false })
    : null;
  const currentStage = contextEvent && gameStage === 'upcoming'
    ? {
      ...stageCopy[gameStage],
      kicker: contextEvent.type === 'practice' ? 'Practice next' : stageCopy[gameStage].kicker,
      description: contextEvent.type === 'practice'
        ? 'Pack the essentials now so practice feels easy.'
        : 'Pack the details now so game day feels easy.',
    }
    : stageCopy[gameStage];
  const stageReminderGame = contextEvent?.type === 'game' ? contextEvent : undefined;
  const stageReminderKey = stageReminderGame
    ? getSupporterStageAcknowledgmentKey(stageReminderGame.id, gameStage)
    : null;
  const [, setReminderVersion] = useState(0);
  const showStageReminder = Boolean(
    stageReminderGame
    && stageReminderKey
    && typeof window !== 'undefined'
    && !hasAcknowledgedSupporterGameStage(window.localStorage, stageReminderGame.id, gameStage),
  );
  const eventDayReminders = userId && athleteInvitesQuery.isSuccess && !athleteInvitesQuery.isFetching && !athleteInvitesQuery.isError
    ? getOwnerEventDayReminders({
      invites: athleteInvitesQuery.data ?? [],
      dashboardEvents: events,
      now: currentTime,
    })
    : [];
  // Keep the local-storage read reactive to this tab's own dismissal and to
  // storage events from other dashboard tabs.
  void eventDayDismissalVersion;
  const visibleEventDayReminders = userId
    ? eventDayReminders.filter((reminder) => !hasDismissedEventDaySharing(
      window.localStorage,
      userId,
      reminder.localDate,
    ))
    : [];
  const showEventDayReminder = Boolean(
    visibleEventDayReminders.length
    && !showStageReminder
    && !justCompleted
    && !mobileMenuOpen,
  );
  const gameTitleEvent = contextEvent?.type === 'game' ? contextEvent : nextGame;
  const gameTitle = gameTitleEvent
    ? `${profile.teamName || 'Your team'}${gameTitleEvent.opponent ? ` vs ${gameTitleEvent.opponent}` : ''}`
    : 'Your next game';
  const preparationCopy = getSupporterPreparationCopy(contextEvent?.type ?? null);
  const preparationSchedule = contextEvent
    ? [formatDateDisplay(contextEvent.date), formatTimeDisplay(contextEvent.time)].filter(Boolean).join(' · ')
    : '';
  const preparationTitle = preparationSchedule
    ? `${preparationCopy.title.replace(/\.$/, '')} — ${preparationSchedule}`
    : preparationCopy.title;
  const dashboardStatsHref = '/studio/season-stats';
  useEffect(() => {
    if (!showStageReminder || !stageReminderGame || !stageReminderKey) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      acknowledgeSupporterGameStage(window.localStorage, stageReminderGame.id, gameStage);
      setReminderVersion((version) => version + 1);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [gameStage, showStageReminder, stageReminderGame, stageReminderKey]);

  useEffect(() => {
    if (showEventDayReminder && !eventDayWasOpenRef.current) {
      eventDayReturnFocusRef.current = document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
      window.requestAnimationFrame(() => {
        const firstAction = eventDayDialogRef.current?.querySelector<HTMLElement>('[data-event-day-first-action]');
        firstAction?.focus();
      });
    } else if (!showEventDayReminder && eventDayWasOpenRef.current) {
      if (!skipEventDayFocusReturnRef.current) {
        window.requestAnimationFrame(() => eventDayReturnFocusRef.current?.focus());
      }
      skipEventDayFocusReturnRef.current = false;
    }
    eventDayWasOpenRef.current = showEventDayReminder;
  }, [showEventDayReminder]);

  useEffect(() => {
    const handleEventDayDismissalSync = (event: StorageEvent) => {
      if (event.storageArea && event.storageArea !== window.localStorage) return;
      if (event.key && !event.key.startsWith(`${eventDaySharingDismissalPrefix}:`)) return;
      setEventDayDismissalVersion((version) => version + 1);
    };
    window.addEventListener('storage', handleEventDayDismissalSync);
    return () => window.removeEventListener('storage', handleEventDayDismissalSync);
  }, []);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.storageArea && event.storageArea !== window.localStorage) return;
      if (event.key === workspaceEventContextStorageKey) {
        const context = readWorkspaceEventContext(window.localStorage);
        if (context && activeJourneyEvents.some((item) => item.id === context.id)) {
          setSelectedGameId(context.id);
        }
        return;
      }
      const syncEvent = parseSupporterStorageSyncEvent(event);
      if (!syncEvent) return;

      if (syncEvent.type === 'active-game') {
        if (!gameEvents.some((game) => game.id === syncEvent.gameId)) return;
        setSelectedGameId(syncEvent.gameId);
        return;
      }

      if (syncEvent.type === 'stage-acknowledgment' && syncEvent.key === stageReminderKey) {
        setReminderVersion((version) => version + 1);
      }
    };

    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, [activeJourneyEvents, gameEvents, stageReminderKey]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setMobileMenuOpen(false);
      window.requestAnimationFrame(() => mobileMenuButtonRef.current?.focus());
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileMenuOpen]);

  const dismissStageReminder = () => {
    if (!stageReminderGame) return;
    acknowledgeSupporterGameStage(window.localStorage, stageReminderGame.id, gameStage);
    setReminderVersion((version) => version + 1);
  };

  const dismissEventDayReminder = (restoreFocus = true) => {
    if (!userId) return;
    skipEventDayFocusReturnRef.current = !restoreFocus;
    dismissEventDaySharing(
      window.localStorage,
      userId,
      eventDayReminders.map((reminder) => reminder.localDate),
    );
    setEventDayDismissalVersion((version) => version + 1);
  };

  const handleEventDayDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      dismissEventDayReminder();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = eventDayDialogRef.current?.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])',
    );
    if (!focusable?.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const persistActiveGameSelection = (gameId: string | null) => {
    if (!userId || !selectionSyncReady) return;
    setSelectionSyncError(false);
    void updateActiveGameSelection.mutateAsync({ data: { gameId } })
      .then((selection) => {
        queryClient.setQueryData(activeGameSelectionQueryKey, selection);
      })
      .catch(() => setSelectionSyncError(true));
  };

  const remoteSelectedGameId = activeGameSelectionQuery.data?.gameId ?? null;
  useEffect(() => {
    if (!userId || !selectionSyncReady || !activeGameSelectionQuery.isSuccess) return;
    const previous = lastReconciledRemoteSelectionRef.current;
    if (previous && previous.userId === userId && previous.gameId === remoteSelectedGameId) return;
    lastReconciledRemoteSelectionRef.current = { userId, gameId: remoteSelectedGameId };
    if (selectionTouchedForUserRef.current === userId) return;

    if (remoteSelectedGameId) {
      const remoteGame = gameEvents.find((game) => game.id === remoteSelectedGameId);
      if (remoteGame) {
        setSelectedGameId(remoteGame.id);
        try {
          saveSupporterActiveGame(window.localStorage, remoteGame.id);
          saveWorkspaceEventContext(window.localStorage, {
            ...remoteGame,
            opponent: remoteGame.opponent ?? '',
            snacks: '',
            drinks: '',
            notes: '',
          });
        } catch {
          // The server remains authoritative when browser storage is unavailable.
        }
        return;
      }

      selectionTouchedForUserRef.current = userId;
      setSelectedGameId(null);
      try {
        window.localStorage.removeItem(supporterActiveGameStorageKey);
        if (readWorkspaceEventContext(window.localStorage)?.id === remoteSelectedGameId) {
          window.localStorage.removeItem(workspaceEventContextStorageKey);
        }
      } catch {
        // A missing local cache does not prevent the server selection from clearing.
      }
      persistActiveGameSelection(null);
      return;
    }

    const cachedGameId = readSupporterActiveGame(window.localStorage)
      ?? readWorkspaceEventContext(window.localStorage)?.id
      ?? null;
    const cachedGame = gameEvents.find((game) => game.id === cachedGameId);
    if (cachedGame) {
      selectionTouchedForUserRef.current = userId;
      setSelectedGameId(cachedGame.id);
      persistActiveGameSelection(cachedGame.id);
    }
  }, [
    activeGameSelectionQuery.isSuccess,
    gameEvents,
    persistActiveGameSelection,
    remoteSelectedGameId,
    selectionSyncReady,
    userId,
  ]);

  const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");
  const upcomingEventCards = sortGameOnCardsByDate(dashboardCards.filter((card) => {
    if (!card.date.trim()) return false;
    const status = card.status === 'Complete'
      ? 'final'
      : card.status === 'Live' || card.status === 'Sharing'
        ? 'live'
        : 'upcoming';
    return getSupporterGameStage({
      date: card.date,
      time: card.time,
      timezone: card.timezone,
      type: card.type,
      status,
    }, currentTime, { includePregameCaptureWindow: false, maxLiveDurationMs: 2 * 60 * 60 * 1000 }) === 'upcoming';
  }));
  const nextUpcomingEvent = upcomingEventCards[0] ?? null;
  const liveEventCard = sortGameOnCardsByDate(dashboardCards).find((card) =>
    !card.completedAt && card.date.trim() && getSupporterGameStage({
      date: card.date, time: card.time, timezone: card.timezone, type: card.type,
      status: card.status === 'Complete' ? 'final' : card.status === 'Live' || card.status === 'Sharing' ? 'live' : 'upcoming',
    }, currentTime, { includePregameCaptureWindow: false, maxLiveDurationMs: 2 * 60 * 60 * 1000 }) === 'live',
  );
  const completedEventCard = getRecentlyCompletedGameOnCard(dashboardCards, currentTime);
  const hasPostGameGuidance = !liveEventCard && Boolean(completedEventCard);
  const guidanceEventCard = liveEventCard ?? completedEventCard ?? nextUpcomingEvent;
  const hasLiveGuidance = Boolean(liveEventCard);
  const guidanceStepLabel = hasPostGameGuidance || (liveEventCard?.status === 'Sharing' && Boolean(liveEventCard.shareToken))
    ? 'Share'
    : stageCopy[hasLiveGuidance ? 'live' : 'upcoming'].label;
  const openGuidanceEventCard = () => {
    if (!guidanceEventCard) return;
    // Open the displayed event explicitly; the collection's toggle handler can close
    // an already-selected card or refuse a different event while a draft is open.
    setNewCardDraft((previous) => previous?.editing ? { ...previous, editing: false } : previous);
    setCardSelection((previous) => ({
      kind: guidanceEventCard.id.startsWith('share:') ? 'share' : 'event',
      id: guidanceEventCard.id,
      nonce: (previous?.nonce ?? 0) + 1,
    }));
    window.requestAnimationFrame(() => {
      Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="card-game-on-${CSS.escape(guidanceEventCard.id)}"]`))
        .find((card) => card.getClientRects().length > 0)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  };

  const renderUpcomingEventsList = (variant: 'mobile' | 'desktop') => {
    if (upcomingEventCards.length === 0) {
      return (
        <p
          className={variant === 'desktop' ? 'sr-only' : 'supporter-game-on-summary__event-empty'}
          data-testid="upcoming-calendar-events-empty"
        >
          No upcoming games or practices are available as Event Cards.
        </p>
      );
    }

    return (
      <ul
        className="sr-only"
        data-testid="upcoming-calendar-events"
        aria-label="Upcoming Event Cards"
      >
        {upcomingEventCards.map((card) => {
          const eventTitle = getUpcomingEventCardTitle(card, profile.teamName);

          return (
            <li
              key={card.id}
              className="supporter-game-on-summary__upcoming-item"
              data-testid="upcoming-calendar-event"
              data-event-id={card.eventId}
              data-event-card-id={card.id}
              data-event-type={card.type}
            >
              <div className="supporter-game-on-summary__upcoming-meta">
                <span className="supporter-game-on-summary__upcoming-type">
                  {card.type === 'game' ? 'Game' : 'Practice'}
                </span>
                <span
                  className="supporter-game-on-summary__upcoming-date"
                  data-testid="upcoming-calendar-event-date"
                >
                  {formatDateDisplay(card.date)} · {formatTimeDisplay(card.time)}
                </span>
              </div>
              <h3 className="supporter-game-on-summary__upcoming-title" data-testid="upcoming-calendar-event-title">
                {eventTitle}
              </h3>
              {card.location && (
                <p className="supporter-game-on-summary__upcoming-location">
                  <MapPin size={13} aria-hidden="true" />
                  {card.location}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    );
  };

  const renderDesktopStatTrends = () => (
    <div className="supporter-stat-trends-stage" data-testid="dashboard-stat-trends-panel">
      <Suspense fallback={(
        <div
          className="supporter-stat-trends supporter-stat-trends--loading"
          role="status"
          aria-labelledby="supporter-stat-trends-heading"
        >
          <h2 id="supporter-stat-trends-heading" className="sr-only">Stat trends</h2>
          <span>Loading stat trends…</span>
        </div>
      )}>
        <SupporterStatTrends games={completedLocalGames} profileSport={profile.sport ?? null} />
      </Suspense>
    </div>
  );

  const renderGameOnEventMessageBoard = (variant: 'mobile' | 'desktop') => {
    const isMobile = variant === 'mobile';
    const actionTestId = isMobile ? 'button-guidance-event-card' : 'button-guidance-event-card-desktop';
    return (
      <div className={`supporter-event-graphic ${isMobile ? 'supporter-event-graphic--mobile' : 'supporter-event-graphic--desktop-message'}${hasLiveGuidance || !guidanceEventCard ? ' supporter-event-graphic--guidance' : ''}`}>
        <h2
          id={isMobile ? 'mobile-upcoming-calendar-events-heading' : 'desktop-upcoming-calendar-events-heading'}
          className="sr-only"
          data-testid={isMobile ? 'upcoming-calendar-events-heading' : 'desktop-upcoming-calendar-events-heading'}
        >
          Game-day guidance
        </h2>
        {guidanceEventCard && !hasLiveGuidance && (
          <SupporterEventGuidanceMessageBoard
            category={hasPostGameGuidance ? 'Game ended · Share your Event Card' : `Upcoming ${guidanceEventCard.type === 'game' ? 'game' : 'practice'}`}
            title={getUpcomingEventCardTitle(guidanceEventCard, profile.teamName)}
            dateTime={[
              formatDateDisplay(guidanceEventCard.date),
              formatTimeDisplay(guidanceEventCard.time),
            ].filter(Boolean).join(' · ')}
            actionLabel={guidanceStepLabel}
            onOpen={openGuidanceEventCard}
            testId={isMobile ? 'upcoming-event-badge' : 'dashboard-desktop-message-board-ticket'}
            actionTestId={actionTestId}
          />
        )}
        {(!guidanceEventCard || hasLiveGuidance) && <div className="supporter-event-guidance" data-testid={isMobile ? 'mobile-event-guidance' : 'desktop-event-guidance'} data-state={hasLiveGuidance ? 'live' : 'empty'}>
          <span className="supporter-event-guidance__label">{hasLiveGuidance ? 'Happening now' : 'Ready for what’s next'}</span>
          <h3>{hasLiveGuidance
            ? guidanceEventCard?.type === 'practice' ? 'Practice is live.' : 'Game day is live.'
            : 'Keep your athlete’s week moving.'}</h3>
          {liveEventCard && <strong className="supporter-event-guidance__event">{getUpcomingEventCardTitle(liveEventCard, profile.teamName)}</strong>}
          <p>{hasLiveGuidance
            ? guidanceEventCard?.type === 'practice'
              ? 'Practice is underway. Open your Event Card for details and preparation.'
              : 'Keep tracking your athlete’s moments. Open the game to update stats and the score.'
            : 'Start by creating an Event Card for your athlete’s next game or practice. Your game-day guidance will appear here.'}</p>
          {guidanceEventCard ? (
            <button type="button" onClick={openGuidanceEventCard} data-testid={actionTestId} aria-label={`${guidanceStepLabel}: open Event Card for ${getUpcomingEventCardTitle(guidanceEventCard, profile.teamName)}`}>
              {guidanceStepLabel} <ArrowRight size={14} aria-hidden="true" />
            </button>
          ) : (
            <button type="button" onClick={openCardWorkspace} data-testid={isMobile ? 'button-guidance-create-event' : 'button-guidance-create-event-desktop'}>{newCardDraft ? 'Continue Event Card' : 'Create Event Card'} <ArrowRight size={14} aria-hidden="true" /></button>
          )}
        </div>}
        {!guidanceEventCard && !hasLiveGuidance && <span className="sr-only" data-testid={isMobile ? 'upcoming-calendar-events-empty' : 'desktop-upcoming-calendar-events-empty'}>No upcoming games or practices are available as Event Cards.</span>}
        {isMobile && upcomingEventCards.length > 0 && renderUpcomingEventsList('mobile')}
      </div>
    );
  };

  const renderGameOnEventContent = (variant: 'mobile' | 'desktop') => (
    variant === 'desktop'
      ? <div>{renderUpcomingEventsList('desktop')}</div>
      : renderGameOnEventMessageBoard('mobile')
  );

  const renderEventCardCollection = (variant: 'mobile' | 'desktop', preview = false) => (
    <GameOnDashboardCollection
      cards={collectionCards}
      previewLimit={preview ? 3 : undefined}
      viewAllHref={preview ? '/studio/events' : undefined}
      hypeCardShareToken={savedFanCard && !savedFanCard.paused && savedFanCard.showHypeCard && Date.parse(savedFanCard.seasonEndsAt) > currentTime.getTime() ? savedFanCard.inviteToken : undefined}
      hypeCardManageHref={savedFanCard ? `/player/${savedFanCard.inviteToken}/manage` : '/studio/athlete-page'}
      onCreate={openCardWorkspace}
      createLabel={newCardDraft ? 'Continue Event Card' : undefined}
      onOpen={selectCard}
      onCancelDraft={cancelCardDraft}
      onDeleteCard={deleteGameOnCard}
      selectedId={newCardDraft?.editing ? newCardDraft.id : cardSelection?.id}
      isActiveShell={variant === 'desktop' ? isDesktopDashboard : !isDesktopDashboard}
      featuredCardId={featuredCardId}
      renderSelectedCard={variant === 'desktop' ? renderDesktopSelectedGameOnCard : renderMobileSelectedGameOnCard}
      statTrackerUserId={userId}
      prepUserId={prepUserId ?? userId}
      statTrackerSport={profile.sport}
      statTrackerAthleteName={profile.athleteName}
      statTrackerTeamName={profile.teamName}
      onCompleteScheduledGame={onCompleteScheduledGame}
    />
  );

  const renderEventsOnlyPage = (variant: 'mobile' | 'desktop') => {
    const mobile = variant === 'mobile';
    return (
      <div
        className={mobile
          ? 'supporter-dashboard-mobile-shell pixl-locker-dashboard relative z-0 min-h-dvh w-full pixl-dashboard-mobile flex-col'
          : 'supporter-dashboard-desktop-shell pixl-locker-dashboard w-full'}
        data-testid={mobile ? 'supporter-events-mobile-page' : 'supporter-events-desktop-page'}
      >
        {mobile && (
          <header className="mx-4 mt-3 flex min-h-[72px] shrink-0 items-center justify-between rounded-2xl border border-white/10 bg-[#0B1F3A] px-4 py-2 shadow-[0_14px_32px_rgba(3,17,36,.22)]">
            <Link href="/studio" aria-label="Return to Supporter Hub" data-testid="link-events-mobile-logo-home">
              <img src={`${basePath}/pixlsports-logo.png`} alt="Pixl Sports" className="h-6 w-auto object-contain" />
            </Link>
            <Link
              href={supporterToolRoutes.profile}
              className="grid h-11 w-11 place-items-center overflow-hidden rounded-full border border-black/10 bg-slate-200 text-lg font-bold text-slate-700"
              aria-label="Supporter profile"
              data-testid="btn-events-mobile-open-profile"
            >
              {profile.displayName ? profile.displayName.charAt(0).toUpperCase() : 'S'}
            </Link>
          </header>
        )}
        <main className={mobile
          ? 'flex flex-1 flex-col gap-6 px-4 py-6'
          : 'pixl-dashboard pixl-locker-content mx-auto w-full max-w-[1400px] px-5 py-8 sm:px-8'}>
          <h1 className="sr-only">Event Cards</h1>
          <Link
            href="/studio"
            className={`inline-flex min-h-10 w-fit items-center gap-2 text-xs font-bold uppercase tracking-widest ${
              mobile ? 'text-[#17365f] hover:text-[#154a78]' : 'text-[#b8f45c] hover:text-white'
            }`}
            data-testid={mobile ? 'link-events-mobile-back' : 'link-events-desktop-back'}
          >
            <ArrowLeft size={15} aria-hidden="true" /> Supporter Hub
          </Link>
          {renderEventCardCollection(variant)}
          {selectionSyncError && <p role="status" className="text-sm text-red-700" data-testid="active-game-sync-error">Your game is saved on this device, but could not sync to your account.</p>}
          {ownedGameOnCardsQuery.isError && userId && (
            <p role="alert" className="text-sm text-red-700">Published cards could not be refreshed. Showing cards saved on this device.</p>
          )}
        </main>
        {mobile && (
          <footer className="mx-4 mt-8 flex items-center justify-center gap-6 border-t border-[#12213A]/15 pt-5 pb-8 text-xs font-bold uppercase tracking-wider text-[#334969]">
            <Link href="/help" data-testid="link-events-mobile-footer-help">Help / FAQ</Link>
            <Link href="/privacy" data-testid="link-events-mobile-footer-privacy">Privacy</Link>
          </footer>
        )}
      </div>
    );
  };

  const ownerDayEventRows = visibleEventDayReminders.flatMap((reminder) => (
    reminder.events.map((event) => ({
      ...event,
      localDate: reminder.localDate,
      timezone: reminder.timezone,
      inviteToken: reminder.inviteToken,
      athleteName: reminder.athleteName,
    }))
  ));
  const firstOwnerDayEvent = ownerDayEventRows[0];
  const ownerManageHref = firstOwnerDayEvent
    ? `/player/${encodeURIComponent(firstOwnerDayEvent.inviteToken)}/manage`
    : '';
  const ownerNotifyHref = firstOwnerDayEvent
    ? `${ownerManageHref}?shareToken=${encodeURIComponent(firstOwnerDayEvent.shareToken)}#owner-notify-followers`
    : '';

  if (eventsOnly) {
    return (
      <>
        {renderEventsOnlyPage('mobile')}
        {renderEventsOnlyPage('desktop')}
      </>
    );
  }

  return (
    <>
      {showEventDayReminder && firstOwnerDayEvent && (
        <div
          className="fixed inset-0 z-[110] flex items-end justify-center bg-[#071426]/75 p-3 backdrop-blur-sm sm:items-center sm:p-5"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) dismissEventDayReminder();
          }}
          data-testid="owner-event-day-sharing-backdrop"
        >
          <div
            ref={eventDayDialogRef}
            className="max-h-[min(90dvh,760px)] w-full max-w-xl overflow-y-auto border border-primary/40 bg-card p-5 shadow-2xl sm:p-8"
            role="dialog"
            aria-modal="true"
            aria-labelledby="owner-event-day-sharing-heading"
            aria-describedby="owner-event-day-sharing-description"
            onKeyDown={handleEventDayDialogKeyDown}
            data-testid="owner-event-day-sharing-dialog"
          >
            <p className="text-[10px] font-bold uppercase tracking-[0.2em] text-primary">Game day is here</p>
            <h2 id="owner-event-day-sharing-heading" className="mt-2 font-display text-3xl uppercase tracking-wide sm:text-4xl">
              Share the moment
            </h2>
            <p id="owner-event-day-sharing-description" className="mt-3 text-sm leading-relaxed text-muted-foreground">
              {firstOwnerDayEvent.athleteName || 'Your athlete'} has {ownerDayEventRows.length === 1 ? 'a Game On event' : `${ownerDayEventRows.length} Game On events`} today. Share the Hype Card or open the follower notification tools when you’re ready.
            </p>
            <ul className="mt-5 space-y-3" aria-label="Today's shared games">
              {ownerDayEventRows.map((event) => (
                <li key={`${event.inviteToken}:${event.eventId}`} className="border border-border/70 bg-muted/40 p-3">
                  <p className="font-bold">{event.title || 'Game On'}{event.opponent ? ` vs ${event.opponent}` : ''}</p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {event.date}{event.time ? ` · ${formatTimeDisplay(event.time)}` : ''}
                    {event.location ? ` · ${event.location}` : ''}
                    {event.timezone ? ` · ${event.timezone}` : ''}
                  </p>
                </li>
              ))}
            </ul>
            <div className="mt-6 flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              <Link
                href={ownerManageHref}
                onClick={() => dismissEventDayReminder(false)}
                className="inline-flex min-h-12 flex-1 items-center justify-center bg-primary px-4 py-3 text-center text-xs font-bold uppercase tracking-widest text-primary-foreground transition-colors hover:bg-primary/90"
                data-event-day-first-action
                data-testid="owner-event-day-share-hype-card"
              >
                Share Hype Card
              </Link>
              <Link
                href={ownerNotifyHref}
                onClick={() => dismissEventDayReminder(false)}
                className="inline-flex min-h-12 flex-1 items-center justify-center border border-primary px-4 py-3 text-center text-xs font-bold uppercase tracking-widest text-primary transition-colors hover:bg-primary/10"
                data-testid="owner-event-day-notify-followers"
              >
                Notify followers
              </Link>
              <button
                type="button"
                onClick={() => dismissEventDayReminder()}
                className="inline-flex min-h-12 flex-1 items-center justify-center border border-border px-4 py-3 text-xs font-bold uppercase tracking-widest text-foreground transition-colors hover:border-primary"
                data-testid="owner-event-day-not-now"
              >
                Not now
              </button>
            </div>
          </div>
        </div>
      )}
      {gameOnCardOutcome && (
        <div
          className="fixed inset-x-4 bottom-4 z-[100] mx-auto max-w-xl border border-[#55A4FF]/45 bg-[#0B1F3A] px-5 py-4 text-sm font-semibold text-white shadow-xl"
          role="status"
          aria-live="polite"
          data-testid="status-game-on-card-outcome"
        >
          {gameOnCardOutcome}
        </div>
      )}
      {/* MOBILE VIEW */}
      <div className="supporter-dashboard-mobile-shell pixl-locker-dashboard relative z-0 min-h-dvh w-full pixl-dashboard-mobile flex-col">
        {/* Mobile Header */}
        <header className="mx-4 mt-3 flex min-h-[72px] shrink-0 items-center justify-between rounded-2xl border border-white/10 bg-[#0B1F3A] px-4 py-2 shadow-[0_14px_32px_rgba(3,17,36,.22)] relative z-10" data-testid="mobile-header">
          <div className="flex items-center gap-2">
            <img src={`${basePath}/pixlsports-logo.png`} alt="Pixl Sports" className="h-6 w-auto object-contain" />
          </div>
          <div className="flex items-center gap-2">
            <div className="relative w-11 h-11 flex items-center justify-center">
              <HypeCardReplyInboxTrigger className="mobile-notification-trigger !absolute inset-0 w-full h-full p-0 flex items-center justify-center bg-transparent border-none text-white shadow-none hover:bg-white/10" />
            </div>
            <Link href={supporterToolRoutes.profile} className="w-11 h-11 rounded-full bg-slate-200 overflow-hidden flex items-center justify-center border border-black/10 text-lg font-bold text-slate-700" aria-label="Supporter profile" data-testid="btn-mobile-open-profile">
               {profile.displayName ? profile.displayName.charAt(0).toUpperCase() : 'S'}
            </Link>
             <button
               ref={mobileMenuButtonRef}
               type="button"
               onClick={() => setMobileMenuOpen((open) => !open)}
               className="grid h-11 w-11 place-items-center rounded-full border border-white/20 text-white transition-colors hover:border-white/40 hover:bg-white/10"
               aria-label={mobileMenuOpen ? 'Close navigation' : 'Open navigation'}
               aria-expanded={mobileMenuOpen}
               aria-controls="mobile-dashboard-menu"
               data-testid="button-mobile-dashboard-menu"
             >
               {mobileMenuOpen ? <X className="h-6 w-6" /> : <Menu className="h-6 w-6" />}
             </button>
          </div>
          {mobileMenuOpen && (
            <nav
              id="mobile-dashboard-menu"
              className="absolute inset-x-0 top-full border-b border-black/10 bg-white p-4 shadow-xl"
              aria-label="Mobile dashboard navigation"
              data-testid="mobile-dashboard-menu"
            >
              <div className="flex flex-col gap-2">
                <Link href="/studio" className="flex items-center justify-between bg-[#12213A] p-4 text-lg font-display tracking-wide text-white" onClick={() => setMobileMenuOpen(false)} data-testid="link-mobile-dashboard-home">
                  SUPPORTER HUB <ArrowRight className="h-5 w-5 text-[#55A4FF]" />
                </Link>
                <AdminEntryLink
                  className="flex items-center justify-between bg-[#12213A] p-4 text-lg font-display tracking-wide text-white"
                  onClick={() => setMobileMenuOpen(false)}
                />
                {onSignOut && (
                  <button type="button" onClick={() => { setMobileMenuOpen(false); onSignOut(); }} className="flex w-full items-center justify-between bg-black/5 p-4 text-left text-lg font-display tracking-wide text-destructive" data-testid="btn-mobile-dashboard-sign-out">
                    SIGN OUT <ArrowRight className="h-5 w-5" />
                  </button>
                )}
              </div>
            </nav>
          )}
        </header>

        {/* Content */}
        <div className="px-4 py-6 flex flex-col gap-6 flex-1">
          <SupporterGameOnSummary
            variant="mobile"
            seasonName={profile.seasonName}
            sport={recordSport}
            record={gameRecord}
            fanBaseInviteToken={savedFanCard?.inviteToken}
            seasonStatsHref={dashboardStatsHref}
            headerAction={!isDesktopDashboard ? dashboardChecklist : undefined}
            installReminder={<DashboardInstallReminder action={installAction} showInstructions={showInstallInstructions} onInstall={handleInstallPrompt} variant="mobile" />}
            mobileHypeCard={
              <SupporterHypeCardPreview
                key={`${userId ?? 'signed-out'}:${savedFanCard?.inviteToken ?? 'none'}`}
                placement="mobile"
                card={savedFanCard}
                targetAthleteName={profile.athleteName}
                targetTeamName={profile.teamName}
                href={fanCardHref}
                reconnectionCandidates={fanCardReconnectionCandidates}
                onReconnect={reconnectFanCard}
                reconnectingToken={reconnectingFanCardToken}
                reconnectError={fanCardReconnectError}
                loading={Boolean(userId) && athleteInvitesQuery.isLoading}
                failed={Boolean(userId) && athleteInvitesQuery.isError}
                onRetry={() => { void athleteInvitesQuery.refetch(); }}
              />
            }
          >
            {renderGameOnEventContent('mobile')}
          </SupporterGameOnSummary>
          <div id="event-cards-mobile" className="scroll-mt-20" />
          {renderEventCardCollection('mobile', true)}
          {selectionSyncError && <p role="status" className="text-sm text-red-700" data-testid="active-game-sync-error">Your game is saved on this device, but could not sync to your account.</p>}
          {ownedGameOnCardsQuery.isError && userId && (
            <p role="alert" className="text-sm text-red-700">Published cards could not be refreshed. Showing cards saved on this device.</p>
          )}

        </div>

        <footer className="mx-4 mt-8 flex items-center justify-center gap-6 border-t border-[#12213A]/15 pt-5 pb-8 text-xs font-bold uppercase tracking-wider text-[#334969]">
          <Link href="/help" className="hover:text-[#2474F5]" data-testid="link-mobile-dashboard-footer-help">Help / FAQ</Link>
          <Link href="/privacy" className="hover:text-[#2474F5]" data-testid="link-mobile-dashboard-footer-privacy">Privacy</Link>
        </footer>

      </div>

      {/* DESKTOP VIEW (hidden on mobile) */}
      <div className="supporter-dashboard-desktop-shell pixl-locker-dashboard w-full">
    <div className="pixl-dashboard pixl-locker-content w-full max-w-[1400px] mx-auto px-5 py-8 sm:px-8">
      {showStageReminder && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-background/80 p-5 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="stage-reminder-heading"
          data-testid="stage-reminder-dialog"
        >
          <div className="relative w-full max-w-lg border border-primary/40 bg-card p-6 shadow-2xl clip-angled sm:p-8">
            <button
              type="button"
              onClick={dismissStageReminder}
              className="absolute right-4 top-4 grid h-10 w-10 place-items-center border border-border bg-muted text-foreground transition-colors hover:border-primary hover:text-primary"
              aria-label="Close stage reminder"
              data-testid="stage-reminder-close"
            >
              <X className="h-5 w-5" />
            </button>
            <p className="pr-12 text-[10px] font-bold uppercase tracking-[0.2em] text-primary">{currentStage.kicker}</p>
            <h2 id="stage-reminder-heading" className="mt-3 pr-12 font-display text-4xl uppercase tracking-wide">{currentStage.label}</h2>
            <p className="mt-4 text-base font-medium leading-relaxed text-muted-foreground">{currentStage.description}</p>
            <p className="mt-4 border-l-2 border-primary pl-3 text-sm font-bold uppercase tracking-wide">{gameTitle}</p>
            <button
              type="button"
              onClick={dismissStageReminder}
              className="mt-7 inline-flex min-h-12 w-full items-center justify-center bg-primary px-5 py-3 text-xs font-bold uppercase tracking-widest text-primary-foreground transition-colors hover:bg-primary/90 clip-angled-sm"
              data-testid="stage-reminder-got-it"
            >
              Got it
            </button>
          </div>
        </div>
      )}
      <div className="dashboard-hype-trends-row" data-testid="dashboard-hype-trends-row">
        <aside className="supporter-dashboard-desktop-sidebar" aria-label="HYPE Card and quick links" data-testid="dashboard-desktop-sidebar">
          <section
            className="combined-actions-card dashboard-hype-card-panel"
            aria-labelledby="dashboard-hype-card-heading-desktop"
            data-testid="dashboard-hype-card-desktop"
          >
            <div className="combined-actions-card__heading">
              <span className="combined-actions-card__heading-mark" aria-hidden="true" />
              <span id="dashboard-hype-card-heading-desktop">
                {profile.athleteName ? `${profile.athleteName}’s HYPE Card` : 'HYPE Card'}
              </span>
            </div>
            <div className="dashboard-hype-card-panel__body">
              <div className="dashboard-hype-card-panel__meta">
                <span>Player spotlight</span>
                <span>
                  {profile.jerseyNumber ? `#${profile.jerseyNumber} · ` : ''}
                  {recordSport?.toUpperCase() || 'Athlete'}
                </span>
              </div>
              <SupporterHypeCardPreview
                key={`${userId ?? 'signed-out'}:${savedFanCard?.inviteToken ?? 'none'}:desktop`}
                placement="desktop"
                card={savedFanCard}
                targetAthleteName={profile.athleteName}
                targetTeamName={profile.teamName}
                href={fanCardHref}
                reconnectionCandidates={fanCardReconnectionCandidates}
                onReconnect={reconnectFanCard}
                reconnectingToken={reconnectingFanCardToken}
                reconnectError={fanCardReconnectError}
                loading={Boolean(userId) && athleteInvitesQuery.isLoading}
                failed={Boolean(userId) && athleteInvitesQuery.isError}
                onRetry={() => { void athleteInvitesQuery.refetch(); }}
              />
              <FanBaseEntry inviteToken={savedFanCard?.inviteToken} />
            </div>
          </section>
          <section className="combined-actions-card" aria-label="Quick links" data-testid="dashboard-primary-actions-desktop">
            <div className="combined-actions-card__heading">
              <span className="combined-actions-card__heading-mark" aria-hidden="true" />
              <span>Quick links</span>
            </div>
            <div className="combined-actions-card__grid combined-actions-card__grid--single" data-testid="dashboard-primary-actions-grid">
              <Link href={dashboardStatsHref} className="combined-actions-card__stats-link" data-testid="link-desktop-independent-stats">
                <ArrowLeft size={16} aria-hidden="true" />
                <span>View stats</span>
              </Link>
            </div>
          </section>
        </aside>
        <section
          className="dashboard-desktop-message-board"
          aria-label="Game-day message board"
          data-testid="dashboard-desktop-message-board"
        >
          {renderGameOnEventMessageBoard('desktop')}
        </section>
        <div className="dashboard-desktop-stat-stack" data-testid="dashboard-desktop-stat-stack">
          <div className="dashboard-desktop-overview-heading" data-testid="dashboard-desktop-overview-heading">
            <h2 id="game-on-summary-heading-desktop">Athlete overview</h2>
            <div className="supporter-game-on-summary__locker-kicker">
              <span className="supporter-game-on-summary__locker-dot" aria-hidden="true" />
              <span>All in, all season</span>
              {profile.seasonName && (
                <span className="supporter-game-on-summary__locker-season">
                  Family season · {profile.seasonName}
                </span>
              )}
            </div>
          </div>
          {renderDesktopStatTrends()}
          <SupporterGameOnSummary
            variant="desktop"
            seasonName={profile.seasonName}
            sport={recordSport}
            record={gameRecord}
            fanBaseInviteToken={savedFanCard?.inviteToken}
            showTitle={false}
            showSeasonKicker={false}
            headerAction={isDesktopDashboard ? dashboardChecklist : undefined}
          >
            {renderGameOnEventContent('desktop')}
          </SupporterGameOnSummary>
        </div>
      </div>
      <div id="event-cards-desktop" className="dashboard-event-cards-row scroll-mt-6">
        {renderEventCardCollection('desktop', true)}
      </div>
      {selectionSyncError && <p role="status" className="text-sm text-red-300" data-testid="active-game-sync-error">Your game is saved on this device, but could not sync to your account.</p>}
      {ownedGameOnCardsQuery.isError && userId && (
        <p role="alert" className="text-sm text-red-300">Published cards could not be refreshed. Showing cards saved on this device.</p>
      )}

      {/* TWO COLUMNS: UPCOMING & RECENT */}
      <div hidden>
        
        {/* TEAM SCHEDULE */}
        <section data-testid="section-upcoming">
          <div className="flex items-center justify-between mb-4 border-b border-border pb-3">
            <div className="flex items-center gap-3">
              <h3 className="studio-textured-accent font-display text-2xl text-primary uppercase tracking-wide">Upcoming</h3>
            </div>
          </div>

          <div className="bg-card border border-border relative min-h-[220px] flex flex-col clip-angled-sm">
            <div className="absolute inset-0 bg-tech-grid opacity-30 pointer-events-none" />
            <div className="relative p-3 sm:p-4 flex-1 flex flex-col">
              {events.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground gap-3 text-center">
                  <p className="font-bold uppercase tracking-widest">Your Event Cards live here</p>
                  <p className="text-sm max-w-xs text-balance">Add an Event Card to keep game details close.</p>
                </div>
              ) : (
                <div className="flex flex-col gap-1">
                  {events.slice(0, 3).map((event, idx) => {
                    const isFirst = idx === 0;
                    const dateParts = getEventDateParts(event.date);
                    const title = event.opponent ? `${profile.teamName || 'Team'} vs ${event.opponent}` : (event.notes || 'Team Event');

                    if (isFirst) {
                      return (
                        <div key={event.id} className="group relative mb-2.5 grid grid-cols-[3.5rem_minmax(0,1fr)] items-center gap-3 border border-primary/40 bg-primary/5 p-3 transition-colors hover:border-primary/60 sm:grid-cols-[4rem_minmax(0,1fr)_auto] clip-angled-sm">
                          {/* Date Block */}
                          <div className="flex h-14 w-14 shrink-0 flex-col items-center justify-center rounded-sm border border-border/50 bg-background shadow-sm sm:h-16 sm:w-16">
                            <span className="text-[11px] font-bold uppercase tracking-widest text-foreground/60 leading-none mb-1">{dateParts.month}</span>
                            <span className="font-display text-2xl leading-none text-foreground sm:text-3xl">{dateParts.day}</span>
                          </div>

                          {/* Info */}
                          <div className="flex-1 min-w-0 flex flex-col justify-center">
                            <div className="text-[10px] font-bold text-primary uppercase tracking-widest mb-0.5">
                              Next {event.type}
                            </div>
                            <div className="font-display text-xl uppercase tracking-wide leading-none truncate mb-1.5 group-hover:text-primary transition-colors">
                              {title}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium text-muted-foreground">
                              <span className="uppercase">{dateParts.dayOfWeek} · {formatTimeDisplay(event.time)}</span>
                              {event.location && (
                                <>
                                  <span className="opacity-50">•</span>
                                  <span className="flex items-center gap-1 truncate"><MapPin className="w-3 h-3 shrink-0" /> <span className="truncate">{event.location}</span></span>
                                </>
                              )}
                            </div>
                          </div>

                          {/* Badges and Actions */}
                          <div className="col-span-2 mt-0.5 flex w-full shrink-0 flex-row items-center justify-between gap-2 border-t border-border/30 pt-2 sm:col-span-1 sm:mt-0 sm:w-auto sm:flex-col sm:items-end sm:justify-center sm:border-0 sm:pt-0">
                            <div className="bg-primary/20 text-primary text-[10px] font-bold uppercase tracking-widest px-2.5 py-1 rounded-sm flex items-center justify-center min-w-[70px]">
                              {formatDaysUntil(event.date)}
                            </div>
                            <div className="flex items-center gap-2">
                              {event.location && (
                                <a href={`https://maps.google.com/?q=${encodeURIComponent(event.location)}`} target="_blank" rel="noreferrer" className="bg-muted text-foreground text-[10px] font-bold uppercase tracking-widest px-3 py-1.5 rounded-sm flex items-center gap-1.5 hover:bg-foreground hover:text-background transition-colors clip-angled-sm">
                                  <MapPin className="w-3.5 h-3.5" /> Map
                                </a>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    }

                    return (
                      <div key={event.id} className="group relative flex items-center gap-3 sm:gap-4 py-2.5 px-2 hover:bg-muted/30 transition-colors border-b border-border/40 last:border-0 rounded-sm">
                        {/* Date Block */}
                        <div className="flex flex-col items-center justify-center bg-muted/40 rounded-sm w-12 h-14 shrink-0 border border-border/30">
                          <span className="text-[10px] font-bold uppercase tracking-widest text-foreground/60 leading-none mb-1">{dateParts.month}</span>
                          <span className="font-display text-xl leading-none text-foreground">{dateParts.day}</span>
                        </div>

                        {/* Info */}
                        <div className="flex-1 min-w-0 flex flex-col justify-center pointer-events-none relative z-20">
                          <div className="font-display text-lg uppercase tracking-wide leading-none truncate mb-1 group-hover:text-primary transition-colors">
                            {title}
                          </div>
                          <div className="flex items-center text-xs text-muted-foreground truncate font-medium">
                            <span className="uppercase">{dateParts.dayOfWeek}, {formatTimeDisplay(event.time)}</span>
                            {event.location && (
                              <>
                                <span className="mx-1.5 opacity-50">•</span>
                                <span className="truncate">{event.location}</span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="shrink-0 text-muted-foreground opacity-30 group-hover:opacity-100 group-hover:text-foreground transition-all group-hover:translate-x-1 relative z-20 pointer-events-none">
                          <ChevronRight className="w-4 h-4" />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </section>

        <section className="border border-border bg-card p-6 clip-angled-sm" data-testid="section-athlete-fan-card">
          <p className="text-xs font-bold uppercase tracking-widest text-primary">HYPE Card</p>
          <h3 className="mt-2 font-display text-3xl uppercase tracking-wide">One story. One HYPE Card link.</h3>
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">Create or manage the evolving HYPE Card fans use to follow your athlete’s highlights and season.</p>
          <Link href="/studio/athlete-page" className="mt-5 inline-flex min-h-11 items-center bg-primary px-5 text-xs font-bold uppercase tracking-widest text-primary-foreground" data-testid="link-manage-athlete-fan-card">
            Manage HYPE Card
          </Link>
        </section>

      </div>

    </div>
      </div>
      <DashboardInstallInstructionsDialog
        open={showInstallInstructions}
        isIOS={installIsIOS}
        onOpenChange={(open) => {
          if (!open) dismissInstallInstructions();
        }}
      />
      <SupporterDashboardChecklistCompletionDialog
        open={dashboardChecklistCompletionOpen}
        onOpenChange={setDashboardChecklistCompletionOpen}
      />
      <TrackerCompletionDialog
        game={justCompleted?.game ?? null}
        open={Boolean(justCompleted)}
        onOpenChange={(open) => { if (!open) setJustCompleted(null); }}
        teamName={profile.teamName}
        saveStatus={justCompleted?.saveStatus}
        viewHref={justCompleted ? `/studio/season-stats?gameId=${encodeURIComponent(justCompleted.game.id)}` : undefined}
      />
      <DashboardFeedbackBubble />
    </>
  );
}

// ----------------------------------------------------------------------
// PROFILE VIEW
// ----------------------------------------------------------------------

export interface SupporterProfileViewProps {
  accountInformation?: ReactNode;
  athletePhotoControls?: ReactNode;
  initialSection?: 'athlete' | 'alerts' | 'account' | null;
  userId?: string | null;
  profile: SupporterProfile;
  backHref?: string;
  backLabel?: string;
  saving: boolean;
  error: string;
  onChange: (field: keyof SupporterProfile, value: string) => void;
  onSave: () => void;
  onCancel: () => void;
}

export function SupporterProfileView({
  accountInformation,
  athletePhotoControls,
  initialSection = null,
  userId,
  profile,
  backHref = '/studio',
  backLabel = 'Back to Supporter Hub',
  saving,
  error,
  onChange,
  onSave,
  onCancel,
}: SupporterProfileViewProps) {
  const [activeSection, setActiveSection] = useState<'athlete' | 'alerts' | 'account' | null>(initialSection);
  const toggleSection = (section: 'athlete' | 'alerts' | 'account') =>
    setActiveSection((current) => current === section ? null : section);
  const openPhoneAlerts = () => {
    setActiveSection('alerts');
    window.requestAnimationFrame(() => {
      document.getElementById('hype-manager-trigger-phone-alerts')?.focus();
    });
  };
  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    onSave();
  };

  return (
    <div className="supporter-profile-wallet w-full max-w-[808px] mx-auto px-5 py-8 sm:px-8 sm:py-12 animate-slide-up">
      <div className="supporter-profile-heading mb-8">
        <div>
          <p className="supporter-profile-eyebrow">Your account</p>
          <h1 className="font-display text-4xl sm:text-5xl uppercase tracking-wide">Supporter Profile</h1>
          <p className="mt-2 text-sm sm:text-base">Everything for the athlete you follow, all in one place.</p>
        </div>
        <div className="supporter-profile-heading-actions">
          <button
            type="button"
            className="supporter-profile-alerts-shortcut"
            onClick={openPhoneAlerts}
            aria-expanded={activeSection === 'alerts'}
            aria-controls="hype-manager-panel-phone-alerts"
            data-testid="button-profile-phone-alerts"
          >
            <Bell className="h-4 w-4" aria-hidden="true" />
            Phone Alerts
          </button>
          <BackNavigationLink href={backHref} label={backLabel} testId="btn-back" />
        </div>
      </div>

      <div className="supporter-profile-stack">
      <HypeManagerTaskCard id="athlete-profile" title="Athlete Profile" description="Athlete and team details" Icon={User} active={activeSection === 'athlete'} onSelect={() => toggleSection('athlete')}>
      <div className="supporter-profile-content bg-card border border-border p-5 sm:p-8 relative">
        <div className="absolute inset-0 bg-tech-grid opacity-30 pointer-events-none" />

        <form onSubmit={handleSubmit} className="relative space-y-8">
          {error && (
            <div className="bg-destructive/10 border border-destructive/30 text-destructive px-4 py-3 text-sm font-medium flex items-start gap-3 clip-angled-sm">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <p>{error}</p>
            </div>
          )}
          <div className="space-y-6">
            <h3 className="text-xs font-bold uppercase tracking-widest text-primary flex items-center gap-2 border-b border-border/50 pb-2">
              <User className="w-4 h-4" /> Your Details
            </h3>
            <div className="grid gap-6 sm:grid-cols-2">
              <div className="space-y-2">
                <label htmlFor="displayName" className="text-xs font-bold uppercase tracking-widest text-muted-foreground block">
                  Your Name
                </label>
                <input
                  id="displayName"
                  type="text"
                  value={profile.displayName}
                  onChange={(e) => onChange('displayName', e.target.value)}
                  className="w-full bg-background border border-border px-4 py-3 text-sm focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-all"
                  placeholder="e.g. Brian"
                />
                <p className="text-xs leading-relaxed text-muted-foreground">
                  The person managing this account. Your athlete’s name is entered separately below.
                </p>
              </div>
              <div className="space-y-2">
                <label htmlFor="sport" className="text-xs font-bold uppercase tracking-widest text-muted-foreground block">Athlete Sport</label>
                <select id="sport" value={profile.sport ?? ''} onChange={(e) => onChange('sport', e.target.value as Sport)} className="w-full bg-background border border-border px-4 py-3 text-sm focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-all">
                  <option value="">Choose a sport</option>
                  <option value="baseball">Baseball</option>
                  <option value="basketball">Basketball</option>
                  <option value="football">Football</option>
                  <option value="soccer">Soccer</option>
                  <option value="softball">Softball</option>
                  <option value="volleyball">Volleyball</option>
                </select>
              </div>
              <div className="space-y-2">
                <label htmlFor="relationship" className="text-xs font-bold uppercase tracking-widest text-muted-foreground block">
                  Relationship to Athlete
                </label>
                <input
                  id="relationship"
                  type="text"
                  value={profile.relationship}
                  onChange={(e) => onChange('relationship', e.target.value)}
                  className="w-full bg-background border border-border px-4 py-3 text-sm focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-all"
                  placeholder="e.g. Parent, Guardian, Family friend"
                />
              </div>
            </div>
          </div>

          <div className="space-y-6">
            <h3 className="text-xs font-bold uppercase tracking-widest text-primary flex items-center gap-2 border-b border-border/50 pb-2">
              <Trophy className="w-4 h-4" /> Athlete & Team
            </h3>

            <div className="space-y-2">
              <label htmlFor="athleteName" className="text-xs font-bold uppercase tracking-widest text-muted-foreground block">
                Athlete Name
              </label>
              <input
                id="athleteName"
                type="text"
                value={profile.athleteName}
                onChange={(e) => onChange('athleteName', e.target.value)}
                className="w-full bg-background border border-border px-4 py-3 text-sm focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-all font-bold"
                placeholder="e.g. Mason Carter"
              />
              <p className="text-xs leading-relaxed text-muted-foreground">
                This is the name shown on the athlete card and in sports content.
              </p>
            </div>

            <div className="space-y-2">
              <label htmlFor="seasonName" className="text-xs font-bold uppercase tracking-widest text-muted-foreground block">
                Season
              </label>
              <input
                id="seasonName"
                type="text"
                value={profile.seasonName ?? ''}
                onChange={(e) => onChange('seasonName', e.target.value)}
                className="w-full bg-background border border-border px-4 py-3 text-sm focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-all"
                placeholder="e.g. Fall 2026 or 2026–27"
              />
              <p className="text-xs leading-relaxed text-muted-foreground">
                Used to prepare new HYPE Card pages for this athlete.
              </p>
            </div>

            <div className="grid gap-6 sm:grid-cols-2">
              <div className="space-y-2">
                <label htmlFor="teamName" className="text-xs font-bold uppercase tracking-widest text-muted-foreground block">
                  Team Name
                </label>
                <input
                  id="teamName"
                  type="text"
                  value={profile.teamName}
                  onChange={(e) => onChange('teamName', e.target.value)}
                  className="w-full bg-background border border-border px-4 py-3 text-sm focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-all"
                  placeholder="e.g. Tigers"
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-2">
                  <label htmlFor="jerseyNumber" className="text-xs font-bold uppercase tracking-widest text-muted-foreground block">
                    Number
                  </label>
                  <input
                    id="jerseyNumber"
                    type="text"
                    value={profile.jerseyNumber}
                    onChange={(e) => onChange('jerseyNumber', e.target.value)}
                    className="w-full bg-background border border-border px-4 py-3 text-sm focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-all text-center"
                    placeholder="#12"
                  />
                </div>
                <div className="space-y-2">
                  <label htmlFor="position" className="text-xs font-bold uppercase tracking-widest text-muted-foreground block">
                    Position
                  </label>
                  <input
                    id="position"
                    type="text"
                    value={profile.position}
                    onChange={(e) => onChange('position', e.target.value)}
                    className="w-full bg-background border border-border px-4 py-3 text-sm focus:border-primary focus:ring-1 focus:ring-primary outline-none transition-all"
                    placeholder="e.g. PG"
                  />
                </div>
              </div>
            </div>
          </div>

          {athletePhotoControls && (
            <div className="border-t border-border/50 pt-6" data-testid="section-athlete-photo-controls">
              {athletePhotoControls}
            </div>
          )}

          <div className="pt-6 border-t border-border flex flex-col-reverse sm:flex-row items-center justify-end gap-4">
            <button
              type="button"
              onClick={onCancel}
              disabled={saving}
              className="w-full sm:w-auto px-6 py-3 text-sm font-bold uppercase tracking-widest text-muted-foreground hover:text-foreground transition-colors disabled:opacity-50"
              data-testid="btn-profile-cancel"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="w-full sm:w-auto bg-primary text-primary-foreground px-8 py-3 text-sm font-bold uppercase tracking-widest clip-angled-sm hover:brightness-110 transition-all flex items-center justify-center gap-2 disabled:opacity-50"
              data-testid="btn-profile-save"
            >
              {saving ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" /> Saving...
                </>
              ) : (
                'Save Profile'
              )}
            </button>
          </div>
        </form>
      </div>
      </HypeManagerTaskCard>
      <HypeManagerTaskCard id="phone-alerts" title="Phone Alerts" description="Stay ready for games and practices" Icon={Bell} active={activeSection === 'alerts'} onSelect={() => toggleSection('alerts')}>
        <div className="supporter-profile-content bg-card border border-border p-5 sm:p-8">
          <NotificationSettings userId={userId} />
        </div>
      </HypeManagerTaskCard>
      {accountInformation && (
        <HypeManagerTaskCard id="account-information" title="Account Information" description="Sign-in, plan and account access" Icon={ShieldCheck} active={activeSection === 'account'} onSelect={() => toggleSection('account')}>
          <div className="supporter-profile-content supporter-profile-account bg-card border border-border p-5 sm:p-8">
            {accountInformation}
          </div>
        </HypeManagerTaskCard>
      )}
      </div>
    </div>
  );
}


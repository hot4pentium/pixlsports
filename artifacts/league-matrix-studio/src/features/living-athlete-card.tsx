import './showcase-desktop-density.css';
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Bell, CalendarDays, ChartNoAxesCombined, Play, Radio, Send } from 'lucide-react';
import { useUser } from '@clerk/react';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetAthleteFanCardQueryKey,
  getListAthleteInviteHypesQueryKey,
  getListAthleteInvitesQueryKey,
  getListPublicAthleteInviteHypesQueryKey,
  useDeleteAthleteInviteHype,
  useGetAthleteFanCard,
  useListAthleteInviteHypes,
  useListAthleteInvites,
  useListPublicAthleteInviteHypes,
  useSendAthleteInviteHype,
  useSendAthleteLiveTap,
  useUpdateAthleteInvite,
  type PublicAthleteFanCard,
  type AthleteInviteHypeInput,
  type LiveTapCompletion,
} from '@workspace/api-client-react';
import {
  browserStorage,
  cheerScope,
  celebrationCandidate,
  errorStatus,
  claimCelebrationLocked,
  personalTally,
  totalCheers,
  readJournal,
  reconcilePendingCheers,
  sendJournaledCheer,
  type PersonalTally,
} from './cheer-journal';
import { CheerCelebrationDialog, FanCheersSummary } from './cheer-celebration';
import { athleteEventTimeDisplay, athleteLocalDate, hasEventToday, recentUpcomingAthleteEvents } from './athlete-event-links';
import { normalizeCardAppearance, resolveHypeCardAthleteName } from './hype-card-appearance';
import { getUserProfile } from './supporter-dashboard-model';
import { SharedHypeCardLoading } from './shared-hype-card-loading';
import { FanCardFollowDialog } from './fan-card-follow-dialog';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { NativeHypeCardFront } from './living-athlete-card-front';
import { LivingCardVideo } from './living-card-video';
import { LivingCardControls, LivingCardSecondarySides } from './living-card-controls';
import {
  armFlip,
  availableCardSides,
  beginFlip,
  flipDurationMs,
  initialFlipState,
  parseRequestedSide,
  primaryTabs,
  reconcileFlip,
  settleFlip,
  type CardSide,
  type FlipState,
} from './hype-card-flip-model';

type FanGame = NonNullable<PublicAthleteFanCard['stats']>['games'][number];
const liveTapAccessTokenPattern = /^[A-Za-z0-9_-]{40,100}$/;
const hypeReactions = [
  { emoji: '👏', label: 'Applause' },
  { emoji: '💪', label: 'Strong' },
  { emoji: '⭐', label: 'Star' },
  { emoji: '❤️', label: 'Heart' },
  { emoji: '🔥', label: 'Fire' },
] as const;
const basePath = import.meta.env.BASE_URL.replace(/\/$/, '');

function formatDate(value: string) {
  if (!value) return '';
  const date = new Date(`${value.slice(0, 10)}T12:00:00`);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
}

function gameOutcome(game: FanGame) {
  if (!game.scoreRecorded) return null;
  return game.score > game.opponentScore ? 'W' : game.score < game.opponentScore ? 'L' : 'T';
}

function Shell({ children, embedded = false }: { children: ReactNode; embedded?: boolean }) {
  return (
    <div className={`living-card-page lc-native-page${embedded ? ' living-card-page--embedded' : ''}`}>
      {children}
    </div>
  );
}

export function LivingAthleteCardPage({
  params,
  followControls,
  embedded = false,
}: {
  params: { inviteToken?: string };
  followControls?: ReactNode;
  embedded?: boolean;
}) {
  const inviteToken = params.inviteToken ?? '';
  const [flip, setFlip] = useState<FlipState>(() => initialFlipState());
  const side = flip.selected;
  const [playingVideo, setPlayingVideo] = useState<string | null>(null);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [todayTick, setTodayTick] = useState(() => Date.now());
  const [brokenPhoto, setBrokenPhoto] = useState(false);
  const [photoLoadResult, setPhotoLoadResult] = useState<{ url: string; loaded: boolean } | null>(null);
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [selectedGameKey, setSelectedGameKey] = useState('');
  const [trendStatId, setTrendStatId] = useState('score');
  const [localReplies, setLocalReplies] = useState<Array<{ reaction: string; message: string | null; createdAt: string }>>([]);
  const [reaction, setReaction] = useState<AthleteInviteHypeInput['reaction']>('👏');
  const [senderName, setSenderName] = useState('');
  const [message, setMessage] = useState('');
  const [publicConsent, setPublicConsent] = useState(false);
  const [hypeFeedback, setHypeFeedback] = useState('');
  const [responseFeedback, setResponseFeedback] = useState('');
  const [liveTapAccessToken, setLiveTapAccessToken] = useState<string | null>(null);
  const [liveTapFeedback, setLiveTapFeedback] = useState('');
  const [followDialogOpen, setFollowDialogOpen] = useState(false);
  const [hypeDialogOpen, setHypeDialogOpen] = useState(false);
  const [profileNameSyncError, setProfileNameSyncError] = useState(false);
  const [profileNameSyncRetry, setProfileNameSyncRetry] = useState(0);
  const profileNameSyncAttemptRef = useRef('');
  const { user, isLoaded: clerkLoaded, isSignedIn } = useUser();
  const profile = getUserProfile(user);
  const queryClient = useQueryClient();
  const ownedInvitesQuery = useListAthleteInvites({
    query: {
      enabled: !embedded && Boolean(isSignedIn),
      queryKey: getListAthleteInvitesQueryKey(),
      retry: false,
    },
  });
  const ownedInvites = ownedInvitesQuery.data;
  const updateInvite = useUpdateAthleteInvite();
  const sendHype = useSendAthleteInviteHype();
  const sendLiveTap = useSendAthleteLiveTap();
  const deleteHype = useDeleteAthleteInviteHype();
  const { data: invite, isLoading, isError, refetch } = useGetAthleteFanCard(inviteToken, {
    query: {
      enabled: !!inviteToken,
      queryKey: getGetAthleteFanCardQueryKey(inviteToken),
      retry: false,
      refetchOnWindowFocus: true,
      refetchInterval: (query) => query.state.data?.liveTaps.active ? 5_000 : 10_000,
    },
  });
  const ownerInvite = embedded ? null : ownedInvites?.find((item) => item.inviteToken === inviteToken) ?? null;
  const publicShoutouts = useListPublicAthleteInviteHypes(inviteToken, {
    query: {
      enabled: !!inviteToken && side === 'responses',
      queryKey: getListPublicAthleteInviteHypesQueryKey(inviteToken),
      refetchOnWindowFocus: true,
      refetchInterval: 30_000,
      retry: false,
    },
  });
  const ownerShoutouts = useListAthleteInviteHypes(inviteToken, {
    query: {
      enabled: !!inviteToken && side === 'responses' && Boolean(ownerInvite),
      queryKey: getListAthleteInviteHypesQueryKey(inviteToken),
      refetchOnWindowFocus: true,
      refetchInterval: 30_000,
      retry: false,
    },
  });
  const profileAthleteName = profile.athleteName.trim();
  const displayAthleteName = resolveHypeCardAthleteName(
    ownerInvite ? profileAthleteName : '',
    invite?.athleteName ?? '',
  );
  const profileNameSyncKey = ownerInvite && profileAthleteName && ownerInvite.athleteName.trim() !== profileAthleteName
    ? `${ownerInvite.inviteToken}:${profileAthleteName}`
    : '';

  const photoUrl = invite?.photoUrl ?? null;
  const currentPhotoLoadResult = photoUrl && photoLoadResult?.url === photoUrl ? photoLoadResult : null;
  useEffect(() => {
    if (invite && (!photoUrl || currentPhotoLoadResult)) setRevealedToken(inviteToken);
  }, [invite, photoUrl, currentPhotoLoadResult, inviteToken]);

  useEffect(() => {
    if (!ownerInvite || !profileNameSyncKey || updateInvite.isPending) return;
    if (profileNameSyncAttemptRef.current === profileNameSyncKey) return;
    profileNameSyncAttemptRef.current = profileNameSyncKey;
    setProfileNameSyncError(false);
    void updateInvite.mutateAsync({
      inviteToken: ownerInvite.inviteToken,
      data: {
        athleteName: profileAthleteName,
        teamName: ownerInvite.teamName,
        seasonName: ownerInvite.seasonName,
        seasonEndsAt: ownerInvite.seasonEndsAt,
        timezone: ownerInvite.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        sport: ownerInvite.sport,
        trackerProjectId: ownerInvite.trackerProjectId,
        scheduleProjectId: null,
        showHypeCard: ownerInvite.showHypeCard,
        showStats: ownerInvite.showStats,
        showSchedule: false,
        showEvents: ownerInvite.showEvents,
        hypesEnabled: ownerInvite.hypesEnabled,
        paused: ownerInvite.paused,
      },
    }).then(async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getListAthleteInvitesQueryKey() }),
        queryClient.invalidateQueries({ queryKey: getGetAthleteFanCardQueryKey(inviteToken) }),
      ]);
    }).catch(() => setProfileNameSyncError(true));
  }, [
    inviteToken,
    ownerInvite?.inviteToken,
    ownerInvite?.athleteName,
    ownerInvite?.teamName,
    ownerInvite?.seasonName,
    ownerInvite?.seasonEndsAt,
    ownerInvite?.timezone,
    ownerInvite?.sport,
    ownerInvite?.trackerProjectId,
    ownerInvite?.showHypeCard,
    ownerInvite?.showStats,
    ownerInvite?.showEvents,
    ownerInvite?.hypesEnabled,
    ownerInvite?.paused,
    profileAthleteName,
    profileNameSyncKey,
    profileNameSyncRetry,
    updateInvite.isPending,
    updateInvite.mutateAsync,
    queryClient,
  ]);

  useEffect(() => {
    setFlip(initialFlipState(parseRequestedSide(new URLSearchParams(window.location.search).get('side'))));
    setPlayingVideo(null);
    setHypeFeedback('');
    setSenderName('');
    setMessage('');
    setPublicConsent(false);
    setResponseFeedback('');
    setSelectedGameKey('');
    setTrendStatId('score');
    setLocalReplies([]);
    setFollowDialogOpen(false);
    setHypeDialogOpen(false);
    setLiveTapFeedback('');
  }, [inviteToken]);
  useEffect(() => {
    if (embedded) {
      setLiveTapAccessToken(null);
      return;
    }
    const storageKey = `pixlSports:liveTaps:${inviteToken}`;
    try {
      const suppliedToken = new URLSearchParams(window.location.hash.replace(/^#/, '')).get('live-taps');
      if (suppliedToken && liveTapAccessTokenPattern.test(suppliedToken)) {
        window.localStorage.setItem(storageKey, suppliedToken);
        window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`);
        setLiveTapAccessToken(suppliedToken);
        return;
      }
      const savedToken = window.localStorage.getItem(storageKey);
      setLiveTapAccessToken(savedToken && liveTapAccessTokenPattern.test(savedToken) ? savedToken : null);
    } catch {
      setLiveTapAccessToken(null);
    }
  }, [embedded, inviteToken]);
  useEffect(() => { setBrokenPhoto(false); }, [photoUrl]);
  useEffect(() => {
    if (embedded || !photoUrl) return;
    let active = true;
    let timeout: number | undefined;
    const image = new Image();
    const settle = (loaded: boolean) => {
      if (!active) return;
      if (timeout !== undefined) window.clearTimeout(timeout);
      setPhotoLoadResult({ url: photoUrl, loaded });
      setBrokenPhoto(!loaded);
    };
    const preparePhoto = () => {
      if (typeof image.decode === 'function') {
        void image.decode().then(() => settle(true), () => settle(image.naturalWidth > 0));
      } else settle(true);
    };
    image.onload = preparePhoto;
    image.onerror = () => settle(false);
    image.src = photoUrl;
    if (image.complete) {
      if (image.naturalWidth > 0) preparePhoto();
      else settle(false);
    }
    else timeout = window.setTimeout(() => settle(false), 8_000);
    return () => {
      active = false;
      if (timeout !== undefined) window.clearTimeout(timeout);
    };
  }, [embedded, photoUrl]);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener?.('change', update);
    return () => query.removeEventListener?.('change', update);
  }, []);
  // Section-to-section flips park the outgoing section first, then rotate on the next frame.
  useEffect(() => {
    if (!flip.busy) return;
    if (!flip.animate) {
      let second = 0;
      const first = window.requestAnimationFrame(() => {
        second = window.requestAnimationFrame(() => setFlip((current) => armFlip(current)));
      });
      return () => { window.cancelAnimationFrame(first); window.cancelAnimationFrame(second); };
    }
    const timer = window.setTimeout(() => setFlip((current) => settleFlip(current)), flipDurationMs);
    return () => window.clearTimeout(timer);
  }, [flip.busy, flip.animate]);
  const sidesKey = invite
    ? availableCardSides({ hasStats: Boolean(invite.stats), hasLiveScoreboard: Boolean(invite.liveScoreboard), showEvents: invite.showEvents }).join('|')
    : '';
  useEffect(() => {
    if (!sidesKey) return;
    setFlip((current) => reconcileFlip(current, sidesKey.split('|') as CardSide[]));
  }, [sidesKey]);
  useEffect(() => {
    if (side !== 'videos') setPlayingVideo(null);
  }, [side]);
  useEffect(() => {
    const updateToday = () => setTodayTick(Date.now());
    const timer = window.setInterval(updateToday, 30_000);
    document.addEventListener('visibilitychange', updateToday);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', updateToday); };
  }, []);
  useEffect(() => {
    if (embedded || !invite) return;
    const previous = document.title;
    document.title = `${displayAthleteName} · HYPE Card | Pixl Sports`;
    return () => { document.title = previous; };
  }, [displayAthleteName, embedded]);
  useEffect(() => {
    if (!invite?.stats) return;
    setTrendStatId((current) => (
      current === 'score' || Object.prototype.hasOwnProperty.call(invite.stats?.stats ?? {}, current)
        ? current
        : 'score'
    ));
  }, [invite?.stats]);

  const [celebration, setCelebration] = useState<{ completion: LiveTapCompletion; personal: PersonalTally } | null>(null);
  const [celebrationNotice, setCelebrationNotice] = useState('');
  const [journalVersion, setJournalVersion] = useState(0);
  const [recoveredScope, setRecoveredScope] = useState<string | null>(null);
  const suppressedCelebrationsRef = useRef(new Set<string>());
  const journalScope = embedded || !inviteToken
    ? null
    : ownerInvite && user?.id
      ? cheerScope(inviteToken, user.id)
      : isSignedIn && !ownedInvitesQuery.isSuccess
        ? null
        : cheerScope(inviteToken, null);
  const journalScopeRef = useRef(journalScope);
  journalScopeRef.current = journalScope;
  const canSendCheers = Boolean(ownerInvite || liveTapAccessToken);
  const sendLiveTapRef = useRef(sendLiveTap.mutateAsync);
  sendLiveTapRef.current = sendLiveTap.mutateAsync;
  useEffect(() => {
    setCelebration(null);
    setCelebrationNotice('');
    setRecoveredScope(null);
  }, [journalScope]);
  useEffect(() => {
    if (!journalScope) return;
    const scope = journalScope;
    if (!canSendCheers) {
      setRecoveredScope(scope);
      return;
    }
    const check = () => {
      void reconcilePendingCheers({
        storage: browserStorage(),
        scope,
        inviteToken,
        accessToken: ownerInvite ? null : liveTapAccessToken,
        authorized: true,
        online: navigator.onLine !== false,
        send: (variables) => sendLiveTapRef.current(variables),
      }).catch(() => ({ confirmed: 0, rejected: 0 })).then((outcome) => {
        if (journalScopeRef.current !== scope) return;
        setRecoveredScope(scope);
        setJournalVersion((value) => value + 1);
        if (outcome.confirmed || outcome.rejected) void queryClient.invalidateQueries({ queryKey: getGetAthleteFanCardQueryKey(inviteToken) });
      });
    };
    check();
    window.addEventListener('online', check);
    return () => window.removeEventListener('online', check);
  }, [journalScope, canSendCheers, inviteToken, liveTapAccessToken, Boolean(ownerInvite), queryClient]);
  const completedSessions = invite?.liveTaps.completedSessions;
  const completionKey = (completedSessions ?? []).map((item) => item.id).join('|');
  const otherDialogOpen = followDialogOpen || hypeDialogOpen;
  useEffect(() => {
    // Wait for same-scope recovery so a returning fan's lost replies count before the claim.
    if (!journalScope || recoveredScope !== journalScope || !completionKey || celebration || otherDialogOpen) return;
    const storage = browserStorage();
    const journal = readJournal(storage, journalScope);
    const next = celebrationCandidate(
      journal,
      completedSessions?.filter((item) => !suppressedCelebrationsRef.current.has(`${journalScope}|${item.id}`)),
      journalScope.startsWith('owner:'),
    );
    if (!next) return;
    const scope = journalScope;
    const key = `${scope}|${next.id}`;
    suppressedCelebrationsRef.current.add(key);
    void claimCelebrationLocked({ storage, scope }, next.id).then((claim) => {
      if (journalScopeRef.current !== scope) {
        if (claim.status !== 'claimed') suppressedCelebrationsRef.current.delete(key);
        return;
      }
      if (claim.status === 'claimed') {
        setCelebration({ completion: next, personal: personalTally(claim.journal, next.gameId) });
      } else if (claim.status !== 'already') {
        setCelebrationNotice(`Live Taps ended for ${next.eventTitle || 'the game'} with ${totalCheers(next.cheers)} cheers. ${claim.status === 'unavailable' ? 'This browser cannot safely coordinate open tabs' : 'This browser could not save the celebration'}, so it will not open here.`);
      }
    });
  }, [journalScope, recoveredScope, completionKey, journalVersion, celebration, otherDialogOpen]);

  const MainElement = embedded ? 'div' : 'main';
  if (isLoading) {
    if (!embedded) return <SharedHypeCardLoading />;
    return (
      <Shell embedded={embedded}>
        <MainElement className={`living-card-main${embedded ? ' living-card-main--embedded' : ''}`} aria-busy="true" aria-label="Loading athlete card" role="status">
          <div className="living-card-skeleton"><div /><aside><span /><span /><span /></aside></div>
          <span className="sr-only">Loading athlete card</span>
        </MainElement>
      </Shell>
    );
  }
  if (isError || !invite || !inviteToken) {
    return (
      <Shell embedded={embedded}>
        <MainElement className={`living-card-state${embedded ? ' living-card-state--embedded' : ''}`} role="alert" data-testid="state-living-card-unavailable">
          <span className="living-card-eyebrow">The card is off the field</span>
          <h1>This HYPE Card is paused or unavailable.</h1>
          <p>The link may have changed, or the owner may have paused the athlete's page. Check with the person who shared it, or try again.</p>
          {inviteToken && <button type="button" onClick={() => void refetch()} data-testid="button-retry-living-card">Try again</button>}
        </MainElement>
      </Shell>
    );
  }
  if (!embedded && revealedToken !== inviteToken && photoUrl && !currentPhotoLoadResult) {
    return <SharedHypeCardLoading />;
  }

  const linkedEvents = invite.events ?? [];
  const cardAppearance = normalizeCardAppearance(invite.cardAppearance);
  const currentDate = new Date(todayTick);
  const eventDate = athleteLocalDate(currentDate, invite.timezone)
    ?? `${currentDate.getFullYear()}-${String(currentDate.getMonth() + 1).padStart(2, '0')}-${String(currentDate.getDate()).padStart(2, '0')}`;
  const visibleEvents = recentUpcomingAthleteEvents(linkedEvents, eventDate);
  const eventToday = hasEventToday(linkedEvents, invite.timezone, currentDate);
  const sport = invite.sport.charAt(0).toUpperCase() + invite.sport.slice(1);
  const shoutouts = ownerInvite ? ownerShoutouts.data : publicShoutouts.data;
  const shoutoutsLoading = ownerInvite ? ownerShoutouts.isPending : publicShoutouts.isPending;
  const shoutoutsError = ownerInvite ? ownerShoutouts.isError : publicShoutouts.isError;
  const showSupportActions = !embedded && clerkLoaded && (
    !isSignedIn
    || (ownedInvitesQuery.isSuccess && !ownedInvitesQuery.isFetching && !ownerInvite)
  );
  const orderedGames = (invite.stats?.games ?? [])
    .map((game, index) => ({ game, index }))
    .sort((a, b) => a.game.date.localeCompare(b.game.date) || a.index - b.index);
  const trendOptions = invite.stats
    ? [
        { id: 'score', label: 'Team score' },
        ...Object.keys(invite.stats.stats)
          .filter((id) => id !== 'score')
          .map((id) => ({ id, label: id.replace(/[-_]/g, ' ') })),
      ]
    : [];
  const selectedTrend = trendOptions.find((item) => item.id === trendStatId) ?? trendOptions[0] ?? null;
  const recentTrendGames = orderedGames.slice(-3);
  const trendValues = selectedTrend
    ? recentTrendGames.map(({ game }) => selectedTrend.id === 'score'
      ? game.scoreRecorded ? game.score : null
      : game.stats[selectedTrend.id] ?? 0)
    : [];
  const trendMax = Math.max(1, ...trendValues.filter((value): value is number => value !== null));
  const gameOptions = [...orderedGames].reverse().map(({ game, index }) => ({
    game,
    key: `${game.date}|${game.opponent}|${game.score}|${game.opponentScore}|${index}`,
    index,
  }));
  const selectedGameOption = gameOptions.find(({ key }) => key === selectedGameKey) ?? gameOptions[0] ?? null;
  const selectedGameTeamStats = selectedGameOption
    ? Object.entries(selectedGameOption.game.stats).sort(([left], [right]) => left.localeCompare(right))
    : [];
  const selectedGameAthleteStats = selectedGameOption
    ? Object.entries(selectedGameOption.game.athleteStats).sort(([left], [right]) => left.localeCompare(right))
    : [];
  const recentReplies = [...localReplies, ...invite.replies]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 6);
  const availableSides = availableCardSides({
    hasStats: Boolean(invite.stats),
    hasLiveScoreboard: Boolean(invite.liveScoreboard),
    showEvents: invite.showEvents,
  });
  const cardMediaItems = invite.mediaItems ?? [];
  const mediaPhotos = cardMediaItems.filter((item) => item.mediaType === 'photo');
  const featuredVideo = cardMediaItems.find((item) => item.mediaType === 'video') ?? null;
  const legacyFeaturedVideo = featuredVideo ? null : invite.videos[0] ?? null;
  const tabs = primaryTabs(availableSides);
  const selectSide = (next: CardSide) => {
    setFlip((current) => beginFlip(current, next, availableSides, reducedMotion));
  };
  const sideLabel = (face: CardSide) => face === 'front' ? 'card front' : face === 'responses' ? 'viewer responses' : face === 'stats' ? 'finalized stats' : face === 'events' ? 'events' : face === 'videos' ? 'media' : 'Live Taps tally';
  const submitHype = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!publicConsent) return;
    setHypeFeedback('');
    try {
      await sendHype.mutateAsync({ inviteToken, data: {
        reaction,
        publiclyVisible: true,
        ...(senderName.trim() ? { senderName: senderName.trim() } : {}),
        ...(message.trim() ? { message: message.trim() } : {}),
      } });
      setSenderName('');
      setMessage('');
      setPublicConsent(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getListPublicAthleteInviteHypesQueryKey(inviteToken) }),
        queryClient.invalidateQueries({ queryKey: getListAthleteInviteHypesQueryKey(inviteToken) }),
      ]);
      setHypeFeedback(`Your ${reaction} Shoutout is now visible on the Responses side. Thanks for cheering ${displayAthleteName} on!`);
    } catch (error) {
      const status = error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0;
      setHypeFeedback(status === 429 ? 'You have sent several shoutouts. Please try again in an hour.'
        : status === 404 ? 'This card is no longer accepting shoutouts. Refresh to check its status.'
        : 'Your shoutout could not be sent. Please try again.');
    }
  };
  const submitLiveTap = async (cheerKey: string) => {
    if (!invite.liveTaps.active || (!ownerInvite && !liveTapAccessToken)) return;
    setLiveTapFeedback('');
    try {
      if (!invite.liveTaps.gameId) return;
      const sendScope = journalScope;
      const { result: updated } = await sendJournaledCheer({
        storage: browserStorage(),
        scope: sendScope,
        inviteToken,
        cheerKey,
        gameId: invite.liveTaps.gameId,
        gameRef: invite.liveTaps.gameRef,
        accessToken: ownerInvite ? null : liveTapAccessToken,
        send: (variables) => sendLiveTap.mutateAsync(variables),
      });
      if (journalScopeRef.current !== sendScope) return;
      setJournalVersion((value) => value + 1);
      queryClient.setQueryData<PublicAthleteFanCard>(
        getGetAthleteFanCardQueryKey(inviteToken),
        (current) => {
          if (!current || current.liveTaps.gameId !== updated.gameId) return current;
          return {
            ...current,
            liveTaps: {
              ...updated,
              cheers: updated.cheers.map((cheer) => ({
                ...cheer,
                count: Math.max(
                  cheer.count,
                  current.liveTaps.cheers.find((item) => item.key === cheer.key)?.count ?? 0,
                ),
              })),
            },
          };
        },
      );
      const cheer = updated.cheers.find((item) => item.key === cheerKey);
      setLiveTapFeedback(`${cheer?.label ?? 'Cheer'} counted for this game.`);
    } catch (error) {
      const status = errorStatus(error);
      setJournalVersion((value) => value + 1);
      if (status === 403 && liveTapAccessToken) {
        try {
          window.localStorage.removeItem(`pixlSports:liveTaps:${inviteToken}`);
        } catch {
          // Keep the visible authorization error useful when storage is unavailable.
        }
        setLiveTapAccessToken(null);
      }
      setLiveTapFeedback(status === 403
        ? 'This family QR code is invalid or has been revoked. Ask the card owner for a new code.'
        : status === 404
          ? 'This HYPE Card is unavailable for Live Taps.'
          : status === 409
            ? 'Live Taps are closed because Game Day Live is not active.'
            : status === 429
              ? 'This family QR code has sent several taps. Try again in a moment.'
              : status === 0 ? 'Connection lost. This cheer will be checked when you are back online and counts only if the card received it.' : 'Your cheer could not be counted. Please try again.');
    }
  };
  const removeShoutout = async (hypeId: string) => {
    if (!ownerInvite || !window.confirm('Remove this Shoutout from the card? This cannot be undone.')) return;
    setResponseFeedback('');
    try {
      await deleteHype.mutateAsync({ inviteToken, hypeId });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getListPublicAthleteInviteHypesQueryKey(inviteToken) }),
        queryClient.invalidateQueries({ queryKey: getListAthleteInviteHypesQueryKey(inviteToken) }),
      ]);
      setResponseFeedback('Shoutout removed.');
    } catch {
      setResponseFeedback('The Shoutout could not be removed. Please try again.');
    }
  };

  const renderSection = (face: CardSide | null) => (
              <>
                {face === 'videos' && (
                  <div className="living-card-face living-card-face-alt" key="media" data-testid="living-card-videos-side">
                    <span className="living-card-overline">Photos and one clip</span>
                    <h2 className="living-card-alt-title">Media</h2>
                    {mediaPhotos.length > 0 && (
                      <ul className="lc-card-media-photos" aria-label="HYPE Card photos">
                        {mediaPhotos.map((photo, index) => (
                          <li key={photo.id}>
                            <img src={photo.mediaUrl} alt={`${displayAthleteName} HYPE Card photo ${index + 1}`} loading="lazy" />
                          </li>
                        ))}
                      </ul>
                    )}
                    {featuredVideo ? (
                      <ul className="lc-native-video-list" aria-label="Featured HYPE Card video">
                        <li>
                          {playingVideo === featuredVideo.id ? (
                            <LivingCardVideo src={featuredVideo.mediaUrl} token={featuredVideo.id} active={side === 'videos'} />
                          ) : (
                            <button type="button" onClick={() => setPlayingVideo(featuredVideo.id)} data-testid={`button-living-card-media-video-${featuredVideo.id}`}>
                              <Play aria-hidden="true" />
                              <span><strong>Featured video</strong><small>One clip · up to 60 seconds</small></span>
                            </button>
                          )}
                        </li>
                      </ul>
                    ) : legacyFeaturedVideo ? (
                      <ul className="lc-native-video-list" aria-label="Featured HYPE Card video">
                        <li>
                          {playingVideo === legacyFeaturedVideo.shareToken ? (
                            <LivingCardVideo src={legacyFeaturedVideo.videoUrl} poster={legacyFeaturedVideo.posterUrl} token={legacyFeaturedVideo.shareToken} active={side === 'videos'} />
                          ) : (
                            <button type="button" onClick={() => setPlayingVideo(legacyFeaturedVideo.shareToken)} data-testid={`button-living-card-video-${legacyFeaturedVideo.shareToken}`}>
                              <Play aria-hidden="true" />
                              <span><strong>{legacyFeaturedVideo.title || 'Featured video'}</strong><small>{legacyFeaturedVideo.mediaName}</small></span>
                            </button>
                          )}
                        </li>
                      </ul>
                    ) : mediaPhotos.length === 0 ? (
                      <div className="lc-native-empty" data-testid="living-card-media-empty">
                        <h3>Photos and a video will appear here</h3>
                        <p>The owner can add photos and one replaceable clip to HYPE Card Media.</p>
                      </div>
                    ) : null}
                  </div>
                )}
                {face === 'stats' && (
                  <div className="living-card-face living-card-face-alt" key="stats">
                    <div className="living-card-alt-top"><span className="living-card-overline">Pixl / The record</span><span>{invite.seasonName}</span></div>
                    <h2 className="living-card-alt-title">Season stats.</h2>
                    <p className="living-card-alt-subtitle">{displayAthleteName} / {invite.teamName || sport} / Finalized games only</p>
                    {invite.liveScoreboard && (
                      <section className="living-card-scoreboard" aria-label="Game Day Live scoreboard" data-testid="fan-card-live-scoreboard">
                        <div className="living-card-scoreboard-heading"><Radio size={17} aria-hidden="true" /> Game Day Live <span>View only</span></div>
                        <div className="living-card-scoreboard-row">
                          <span>{invite.liveScoreboard.teamName || displayAthleteName}</span>
                          <strong aria-label={`${invite.liveScoreboard.score} to ${invite.liveScoreboard.opponentScore}`}>{invite.liveScoreboard.score}–{invite.liveScoreboard.opponentScore}</strong>
                          <span>{invite.liveScoreboard.opponent || 'Opponent'}</span>
                        </div>
                        <p>The owner started this temporary scoreboard. Finalized stats appear below after the game ends.</p>
                      </section>
                    )}
                    {invite.stats ? (
                      <>
                        <div className="living-card-stats-lead">
                          <div className="living-card-stat-feature"><strong data-testid="text-living-card-record">{invite.stats.record.wins}–{invite.stats.record.losses}–{invite.stats.record.ties}</strong><span>W – L – T · scored games</span></div>
                          <div className="living-card-stat-feature"><strong data-testid="text-living-card-games">{invite.stats.gamesPlayed}</strong><span>Finalized games</span></div>
                          <div className="living-card-stat-feature"><strong data-testid="text-living-card-score">{invite.stats.score}</strong><span>Team points / runs</span></div>
                        </div>
                        {Object.entries(invite.stats.stats).length > 0 && (
                          <div className="living-card-stat-grid">
                            {Object.entries(invite.stats.stats).map(([id, value]) => (
                              <div className="living-card-stat-cell" key={id}>
                                <span>{id.replace(/[-_]/g, ' ')}</span><strong data-testid={`text-living-card-stat-${id}`}>{value}</strong>
                              </div>
                            ))}
                          </div>
                        )}
                        {selectedTrend && (
                          <section className="living-card-trend" aria-labelledby="living-card-trend-title" data-testid="living-card-last-three-trend">
                            <div className="living-card-section-heading">
                              <div>
                                <h3 id="living-card-trend-title">Last three games</h3>
                                <p>Combined team trend · most recent at right</p>
                              </div>
                              <label>
                                <span className="sr-only">Choose a combined stat for the last-three-games trend</span>
                                <select
                                  value={selectedTrend.id}
                                  onChange={(event) => setTrendStatId(event.currentTarget.value)}
                                  data-testid="select-living-card-trend"
                                >
                                  {trendOptions.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
                                </select>
                              </label>
                            </div>
                            {recentTrendGames.length > 0 ? (
                              <ol className="living-card-trend-list">
                                {recentTrendGames.map(({ game, index }, trendIndex) => {
                                  const value = trendValues[trendIndex];
                                  const result = gameOutcome(game);
                                  return (
                                    <li key={`${game.date}-${game.opponent}-${index}`}>
                                      <span className="living-card-trend-opponent">
                                        <small>{game.opponent ? `vs ${game.opponent}` : `Game ${index + 1}`}</small>
                                        <small>{formatDate(game.date)}</small>
                                      </span>
                                      <span className="living-card-trend-track" aria-hidden="true">
                                        {value !== null && value !== undefined && (
                                          <span style={{ width: `${Math.max(5, (value / trendMax) * 100)}%` }} />
                                        )}
                                      </span>
                                      <strong>{value === null || value === undefined ? '—' : value}</strong>
                                      <span className={`living-card-result living-card-result-${result ?? 'pending'}`}>
                                        {result ?? 'No score'}
                                      </span>
                                    </li>
                                  );
                                })}
                              </ol>
                            ) : (
                              <p className="living-card-note">Finalized games will build this trend.</p>
                            )}
                          </section>
                        )}
                        {invite.stats.games.length > 0 && (
                          <div className="living-card-final-games">
                            <h3>Choose a finalized game</h3>
                            <div className="living-card-game-picker" role="group" aria-label="Choose a finalized game to inspect">
                              {gameOptions.map(({ game, key, index }) => {
                                const outcome = gameOutcome(game);
                                const selected = selectedGameOption?.key === key;
                                return (
                                  <button
                                    type="button"
                                    key={key}
                                    aria-pressed={selected}
                                    onClick={() => setSelectedGameKey(key)}
                                    data-testid={`button-living-card-game-${index}`}
                                  >
                                    <span>
                                      <strong>{game.opponent ? `vs ${game.opponent}` : `Game ${index + 1}`}</strong>
                                      <small>{formatDate(game.date)} · FINAL</small>
                                    </span>
                                    <span className={`living-card-result living-card-result-${outcome ?? 'pending'}`}>
                                      {outcome ?? '—'}
                                    </span>
                                    <strong className="living-card-game-score">
                                      {game.scoreRecorded ? `${game.score}–${game.opponentScore}` : 'Score not saved'}
                                    </strong>
                                  </button>
                                );
                              })}
                            </div>
                            {selectedGameOption && (
                              <section className="living-card-game-detail" aria-label="Selected game stats" data-testid="living-card-selected-game">
                                <div>
                                  <h4>{selectedGameOption.game.opponent ? `vs ${selectedGameOption.game.opponent}` : 'Game recap'}</h4>
                                  <p>FINAL · {formatDate(selectedGameOption.game.date)} · {selectedGameOption.game.scoreRecorded
                                    ? `${selectedGameOption.game.score}–${selectedGameOption.game.opponentScore}`
                                    : 'Final score not recorded'}</p>
                                </div>
                                <div className="living-card-game-stat-group">
                                  <h5>Combined team stats</h5>
                                  {selectedGameTeamStats.length > 0 ? (
                                    <dl>
                                      {selectedGameTeamStats.map(([id, value]) => (
                                        <div key={id}><dt>{id.replace(/[-_]/g, ' ')}</dt><dd>{value}</dd></div>
                                      ))}
                                    </dl>
                                  ) : <p>No combined stats were recorded.</p>}
                                </div>
                                <div className="living-card-game-stat-group living-card-athlete-game-stats">
                                  <h5>{displayAthleteName} · individual stats</h5>
                                  {selectedGameAthleteStats.length > 0 ? (
                                    <dl>
                                      {selectedGameAthleteStats.map(([id, value]) => (
                                        <div key={id}><dt>{id.replace(/[-_]/g, ' ')}</dt><dd>{value}</dd></div>
                                      ))}
                                    </dl>
                                  ) : <p>No stats were specifically credited to {displayAthleteName}.</p>}
                                </div>
                              </section>
                            )}
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="living-card-empty">
                        <ChartNoAxesCombined size={30} strokeWidth={1.5} aria-hidden="true" />
                        <h3>The record starts here.</h3>
                        <p>Finalized stats will appear when a completed game is published.</p>
                      </div>
                    )}
                  </div>
                )}

                {face === 'events' && (
                  <div className="living-card-face living-card-face-alt" key="events" data-testid="living-card-events-side">
                    <div className="living-card-alt-top"><span className="living-card-overline">Pixl / Game days</span><span>{invite.seasonName}</span></div>
                    <h2 className="living-card-alt-title">Events.</h2>
                    <p className="living-card-alt-subtitle">
                      {invite.showEvents
                        ? `Recent and upcoming Event Cards from ${displayAthleteName}’s season.`
                        : 'The card owner has turned off event sharing.'}
                    </p>
                    {invite.showEvents && visibleEvents.length > 0 ? (
                      <ol className="living-card-events-list" aria-label="Event Cards">
                        {visibleEvents.map((event) => {
                          const eventLabel = event.status === 'live'
                            ? 'Live'
                            : event.status === 'final'
                              ? 'Complete'
                              : event.date < eventDate ? 'Recent' : 'Upcoming';
                          return (
                            <li className="living-card-event" data-status={event.status} key={`${event.shareToken}-${event.eventId}`} data-testid={`card-living-event-${event.shareToken}`}>
                              <div className="living-card-event-top"><span>{event.type} / {formatDate(event.date) || 'Date to come'}</span><span>{eventLabel}</span></div>
                              <h3>{event.opponent ? `vs ${event.opponent}` : event.title}</h3>
                              {event.opponent && <p className="living-card-event-title">{event.title}</p>}
                              <dl>
                                <div><dt>Time</dt><dd>{athleteEventTimeDisplay(event.time) || 'To be announced'}</dd></div>
                                <div><dt>Location</dt><dd>{event.location || 'To be announced'}</dd></div>
                              </dl>
                            </li>
                          );
                        })}
                      </ol>
                    ) : invite.showEvents ? (
                      <div className="living-card-empty" data-testid="living-card-events-empty">
                        <CalendarDays size={30} strokeWidth={1.5} aria-hidden="true" />
                        <h3>Game days will land here.</h3>
                        <p>There are no eligible Event Cards to show yet. Check back as the season moves.</p>
                      </div>
                    ) : null}
                    {invite.showEvents && invite.stats && (
                      <section className="living-card-events-record" aria-label="Season win-loss-tie record" data-testid="living-card-events-record">
                        <div>
                          <span className="living-card-events-record__label">Season record</span>
                          <span className="living-card-events-record__detail">W – L – T</span>
                        </div>
                        <strong data-testid="text-living-card-events-record">
                          {invite.stats.record.wins}–{invite.stats.record.losses}–{invite.stats.record.ties}
                        </strong>
                      </section>
                    )}
                  </div>
                )}
                {face === 'live-taps' && (
                  <div className="living-card-face living-card-face-alt" key="live-taps" data-testid="living-card-live-taps-side">
                    <div className="living-card-alt-top"><span className="living-card-overline">Pixl / Family cheers</span><span>{invite.seasonName}</span></div>
                    <h2 className="living-card-alt-title">Live Taps.</h2>
                    <p className="living-card-alt-subtitle">
                      {invite.liveTaps.active
                        ? `Cheer for ${displayAthleteName} during Game Day Live.`
                        : 'Season-long cheers stay here after each game. New cheers open when the card owner starts Game Day Live.'}
                    </p>
                    <section className="living-card-live-taps" aria-labelledby="living-card-live-taps-title">
                      <div className="living-card-live-taps-heading">
                        <div>
                          <p className="living-card-overline">{invite.liveTaps.active ? 'Current game' : 'Season record'}</p>
                          <h3 id="living-card-live-taps-title">{invite.liveTaps.active ? 'Family cheer tally' : 'Cheers this season'}</h3>
                        </div>
                        <strong data-testid="text-live-tap-total">
                          {invite.liveTaps.active
                            ? invite.liveTaps.cheers.reduce((total, cheer) => total + cheer.count, 0)
                            : invite.liveTaps.seasonCheers.reduce((total, cheer) => total + cheer.count, 0)}
                        </strong>
                      </div>
                      {invite.liveTaps.active && (
                        <p className="living-card-live-tap-season-total" data-testid="text-live-tap-season-total">
                          Season record: {invite.liveTaps.seasonCheers.reduce((total, cheer) => total + cheer.count, 0)} cheers
                        </p>
                      )}
                      <ul className="living-card-live-tap-list" aria-label={invite.liveTaps.active ? 'Current game cheers with season totals' : 'Season-long sport-specific cheers'}>
                        {invite.liveTaps.cheers.map((cheer) => {
                          const seasonCount = invite.liveTaps.seasonCheers.find((item) => item.key === cheer.key)?.count ?? 0;
                          return (
                            <li key={cheer.key}>
                            <button
                              type="button"
                              onClick={() => void submitLiveTap(cheer.key)}
                              disabled={!invite.liveTaps.active || (!ownerInvite && !liveTapAccessToken) || sendLiveTap.isPending}
                              aria-label={`${cheer.label}, ${invite.liveTaps.active ? `${cheer.count} current game taps, ${seasonCount} season taps` : `${seasonCount} season taps`}`}
                              data-testid={`button-live-tap-${cheer.key}`}
                            >
                              <span aria-hidden="true">{cheer.emoji}</span>
                              <span>{cheer.label}</span>
                              <span className="living-card-live-tap-count">
                                <strong data-testid={`text-live-tap-count-${cheer.key}`}>{invite.liveTaps.active ? cheer.count : seasonCount}</strong>
                                {invite.liveTaps.active && <small>{seasonCount} season</small>}
                              </span>
                            </button>
                            </li>
                          );
                        })}
                      </ul>
                      {!invite.liveTaps.active ? (
                        <p className="living-card-live-tap-note" data-testid="live-taps-not-active">
                          Cheers are tallied separately from official stats and cannot be added until Game Day Live is active.
                        </p>
                      ) : !ownerInvite && !liveTapAccessToken ? (
                        <p className="living-card-live-tap-note" data-testid="live-taps-family-link-required">
                          To tap, scan the private family QR code from the card owner. The public HYPE Card link is view-only.
                        </p>
                      ) : (
                        <p className="living-card-live-tap-note">Every tap adds one cheer to this game. Cheers never change official stats.</p>
                      )}
                      {(invite.liveTaps.archivedSeasons ?? []).length > 0 && (
                        <details className="living-card-live-tap-archives" data-testid="live-tap-archives">
                          <summary>Past seasons ({invite.liveTaps.archivedSeasons?.length})</summary>
                          {invite.liveTaps.archivedSeasons?.map((season, index) => (
                            <div className="living-card-live-tap-archive" key={`${season.seasonName}-${index}`}>
                              <div className="living-card-live-tap-archive-heading">
                                <strong>{season.seasonName}</strong>
                                <span>{season.cheers.reduce((total, cheer) => total + cheer.count, 0)} cheers</span>
                              </div>
                              <ul aria-label={`${season.seasonName} cheers`}>
                                {season.cheers.filter((cheer) => cheer.count > 0).map((cheer) => (
                                  <li key={cheer.key}>
                                    <span aria-hidden="true">{cheer.emoji}</span>
                                    <span>{cheer.label}</span>
                                    <strong>{cheer.count}</strong>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          ))}
                        </details>
                      )}
                      <p
                        className="living-card-live-tap-feedback"
                        role={liveTapFeedback.includes('could not') || liveTapFeedback.includes('revoked') || liveTapFeedback.includes('limit') ? 'alert' : 'status'}
                        aria-live="polite"
                        data-testid="status-live-tap-feedback"
                      >
                        {liveTapFeedback}
                      </p>
                    </section>
                  </div>
                )}
                {face === 'responses' && (
                  <div className="living-card-face living-card-face-alt" key="responses" data-testid="living-card-responses-side">
                    <div className="living-card-alt-top"><span className="living-card-overline">Pixl / From the stands</span><span>{invite.seasonName}</span></div>
                    <h2 className="living-card-alt-title">Responses.</h2>
                    <p className="living-card-alt-subtitle">Cheers shared for {displayAthleteName}. Names stay private; older owner-only messages are not shown to other viewers.</p>
                    {shoutoutsLoading ? <p className="living-card-note" role="status">Loading responses…</p>
                      : shoutoutsError ? <div className="living-card-empty" role="alert"><h3>Responses are unavailable.</h3><button type="button" onClick={() => void (ownerInvite ? ownerShoutouts.refetch() : publicShoutouts.refetch())}>Try again</button></div>
                      : shoutouts && shoutouts.length > 0 ? (
                        <ol className="living-card-response-list" aria-label="Viewer responses">
                          {shoutouts.map((item) => (
                            <li key={item.id} data-testid="living-card-response">
                              <span className="living-card-response-emoji" aria-hidden="true">{item.reaction}</span>
                              <div className="living-card-response-content">
                                <small>{new Date(item.createdAt).toLocaleDateString()}{ownerInvite && 'publiclyVisible' in item && !item.publiclyVisible ? ' · Private · Owner only' : ''}</small>
                                {item.message ? <p>{item.message}</p> : <p className="living-card-response-cheer">Cheering {displayAthleteName} on!</p>}
                              </div>
                              {ownerInvite && <button type="button" className="living-card-response-remove" disabled={deleteHype.isPending} onClick={() => void removeShoutout(item.id)} aria-label={`Remove response from ${new Date(item.createdAt).toLocaleDateString()}`}>Remove</button>}
                            </li>
                          ))}
                        </ol>
                      ) : (
                        <div className="living-card-empty"><h3>Be the first to cheer.</h3><p>New public Shoutouts will appear here.</p></div>
                      )}
                    {ownerInvite && <p role={responseFeedback.includes('could not') ? 'alert' : 'status'} aria-live="polite" className="living-card-response-feedback">{responseFeedback}</p>}
                  </div>
                )}
              </>
  );
  return (
    <Shell embedded={embedded}>
      <MainElement className={`living-card-main${embedded ? ' living-card-main--embedded' : ''}`}>
        {!embedded && ownerInvite && profileNameSyncKey && updateInvite.isPending && (
          <p className="mb-4 border-l-2 border-sky-300 bg-sky-950/60 px-4 py-3 text-sm text-white" role="status" data-testid="status-profile-name-sync">
            Updating the shared HYPE Card name from your athlete profile…
          </p>
        )}
        {!embedded && ownerInvite && profileNameSyncError && (
          <div className="mb-4 border-l-2 border-amber-400 bg-amber-50 px-4 py-3 text-sm text-amber-950" role="alert" data-testid="error-profile-name-sync">
            <p>The card preview uses your profile name, but the shared card could not be updated for other viewers.</p>
            <button
              type="button"
              className="mt-2 min-h-10 font-bold underline underline-offset-2"
              onClick={() => {
                profileNameSyncAttemptRef.current = '';
                setProfileNameSyncError(false);
                setProfileNameSyncRetry((attempt) => attempt + 1);
              }}
            >
              Retry name update
            </button>
          </div>
        )}
        <div className="living-card-layout living-card-layout-solo">
          <section
            className="living-card-stage lc-native-stage"
            data-design={cardAppearance.design}
            style={{
              '--pixl-nav-accent': cardAppearance.borderColor,
              '--pixl-accent': cardAppearance.accentColor,
            } as CSSProperties}
            aria-label={`${displayAthleteName}'s HYPE Card`}
          >
            {!embedded && <h1 className="sr-only">{displayAthleteName}’s HYPE Card</h1>}
            <div className="lc-native-shell" data-testid="living-card-flip-container" data-selected-side={side}>
              <div
                className="lc-native-flip-face-area"
                id="living-card-display"
                role="region"
                aria-label={`${displayAthleteName} — ${sideLabel(side)}`}
              >
                <div
                  className="living-card-flip-inner lc-native-flip-inner"
                  data-rotated={flip.rotated ? 'true' : 'false'}
                  data-animate={flip.animate ? 'true' : 'false'}
                >
                  <div className="living-card-flip-face living-card-flip-front" aria-hidden={flip.rotated || undefined} inert={flip.rotated || undefined}>
                    {flip.frontFace === 'front' ? (
                      <NativeHypeCardFront
                        athleteName={displayAthleteName}
                        teamName={invite.teamName}
                        seasonName={invite.seasonName}
                        photoUrl={photoUrl && !brokenPhoto ? photoUrl : null}
                        appearance={cardAppearance}
                        onPhotoError={() => {
                          setBrokenPhoto(true);
                          if (photoUrl) setPhotoLoadResult({ url: photoUrl, loaded: false });
                        }}
                      />
                    ) : renderSection(flip.frontFace)}
                  </div>
                  <div className="living-card-flip-face living-card-flip-back" aria-hidden={!flip.rotated || undefined} inert={!flip.rotated || undefined}>
                    {flip.backFace && renderSection(flip.backFace)}
                  </div>
                </div>
              </div>
              <LivingCardControls
                side={side}
                tabs={tabs}
                eventToday={eventToday}
                eventCount={linkedEvents.length}
                liveScoreboardAvailable={Boolean(invite.liveScoreboard)}
                onSelectSide={selectSide}
              />
            </div>
            <LivingCardSecondarySides side={side} liveTapsActive={invite.liveTaps.active} onSelectSide={selectSide} />
            {!embedded && <FanCheersSummary liveTaps={invite.liveTaps} />}
            {celebrationNotice && <p className="fan-cheers-summary__notice" role="status" data-testid="status-cheer-celebration-unsaved">{celebrationNotice}</p>}
            <CheerCelebrationDialog completion={celebration?.completion ?? null} personal={celebration?.personal ?? null} onClose={() => setCelebration(null)} />

            {showSupportActions && <div className="living-card-support-actions" role="group" aria-label="Support this athlete">
               <Dialog open={followDialogOpen} onOpenChange={setFollowDialogOpen}>
                 <DialogTrigger asChild>
                   <button type="button" className="living-card-support-action living-card-support-action-follow" data-testid="button-open-fan-card-follow">
                     <Bell aria-hidden="true" />
                     <span>Follow this card</span>
                     <small>Alerts are optional</small>
                   </button>
                 </DialogTrigger>
                  <FanCardFollowDialog className="living-card-dialog living-card-follow-dialog" data-testid="dialog-follow-fan-card">
                   <DialogHeader className="living-card-dialog-header">
                     <span className="living-card-dialog-kicker">Keep the season close</span>
                     <DialogTitle>Follow {displayAthleteName}.</DialogTitle>
                     <DialogDescription>
                         Follow this card on this device. No account is needed. Turn on only the alerts you want.
                     </DialogDescription>
                   </DialogHeader>
                   <div className="living-card-follow-dialog-form">
                     {followControls}
                    </div>
                 </FanCardFollowDialog>
               </Dialog>

               <Dialog open={hypeDialogOpen} onOpenChange={setHypeDialogOpen}>
                 <DialogTrigger asChild>
                   <button type="button" className="living-card-support-action living-card-support-action-hype" data-testid="button-open-fan-card-hypes">
                     <Send aria-hidden="true" />
                      <span>Send a Shoutout</span>
                      <small>Share a public cheer</small>
                   </button>
                 </DialogTrigger>
                 <DialogContent className="living-card-dialog living-card-hype-dialog" data-testid="dialog-hypes-fan-card">
                   <DialogHeader className="living-card-dialog-header">
                     <span className="living-card-dialog-kicker">From the stands</span>
                      <DialogTitle>Send a Shoutout.</DialogTitle>
                     <DialogDescription>
                        Pick a cheer and add a short message for {displayAthleteName}. Your emoji and message will appear publicly on this card; your name is only visible to the owner.
                     </DialogDescription>
                   </DialogHeader>
                   <div className="living-card-dialog-body">
                     {invite.hypesEnabled ? (
                       <form onSubmit={(event) => void submitHype(event)} data-testid="form-fan-card-hype">
                          <fieldset className="living-card-hype-reactions">
                            <legend>Your cheer</legend>
                            {hypeReactions.map(({ emoji, label }) => (
                              <button key={emoji} type="button" onClick={() => setReaction(emoji)} aria-label={`React with ${label}`} aria-pressed={reaction === emoji}>
                                {emoji}
                              </button>
                            ))}
                          </fieldset>
                          <label htmlFor="fan-card-sender-name">Your name (optional)</label>
                          <input id="fan-card-sender-name" type="text" value={senderName} onChange={(event) => setSenderName(event.target.value)} maxLength={60} autoComplete="name" placeholder="How should we credit you?" data-testid="input-fan-card-sender-name" />
                          <p className="living-card-name-note">Leave blank to send anonymously. Your name is never shown to other viewers.</p>
                         <label htmlFor="fan-card-message">Short message (optional)</label>
                         <textarea id="fan-card-message" value={message} onChange={(event) => setMessage(event.target.value)} maxLength={240} rows={4} placeholder="A few words of encouragement" data-testid="input-fan-card-message" />
                          <label className="living-card-public-consent"><input type="checkbox" checked={publicConsent} onChange={(event) => setPublicConsent(event.target.checked)} required data-testid="checkbox-fan-card-public-consent" /><span>I understand my emoji and message will be visible to everyone viewing this card.</span></label>
                         <div className="living-card-dialog-form-footer">
                           <span>{message.length}/240</span>
                             <button type="submit" disabled={sendHype.isPending || !publicConsent} data-testid="button-submit-fan-card-hype">{sendHype.isPending ? 'Sending shoutout…' : 'Share Shoutout'}</button>
                         </div>
                       </form>
                     ) : (
                       <div className="living-card-dialog-disabled" data-testid="status-fan-card-hypes-disabled">
                         <Send aria-hidden="true" />
                          <h3>Shoutouts are turned off.</h3>
                         <p>The owner is not accepting messages on this card right now. You can still follow the season and view its public updates.</p>
                       </div>
                     )}
                     <p role="status" aria-live="polite" className="living-card-hype-feedback" data-testid="fan-card-hype-feedback">{hypeFeedback}</p>
                   </div>
                 </DialogContent>
               </Dialog>
              </div>}
          </section>

        </div>
        {!embedded && <footer className="living-card-footer"><span>Pixl Sports / Every game adds a chapter</span><span>{invite.seasonName} · {sport}</span></footer>}
      </MainElement>
    </Shell>
  );
}

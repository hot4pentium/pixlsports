import { lazy, Suspense, useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { trackerCompletionHandoffEvent } from './tracker-completion-handoff';
import { LayoutGroup, motion, useReducedMotion } from 'framer-motion';
import { Activity, ArrowLeft, ArrowRight, CalendarDays, ClipboardCheck, Clock3, ExternalLink, MapPin, Plus, Search, Share2, Swords, Trash2, X } from 'lucide-react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Dialog, DialogClose, DialogDescription, DialogOverlay, DialogPortal, DialogTitle } from '@/components/ui/dialog';
import { buildWorkspaceToolHref } from './workspace-context';
import { shareGameOnCardPublicLink, sharePublicCardLink } from './game-on-card-links';
import { athleteFanCardUrl } from './athlete-fan-card-url';
import { GAME_ON_COLLECTION_ID } from './game-on-navigation';
import { getRecentGameOnCards, getSuggestedGameOnAction } from './game-on-dashboard-model';
import { GameOnInlinePrepChecklist } from './game-on-inline-prep-checklist';
import { EventCardLiveTaps } from './event-card-live-taps';
import { EventCardRecordMoments } from './event-card-record-moments';
import { getEventCardToolGuidance } from './event-card-tool-guidance';
import { readStoredTrackerData, readStoredActiveGame } from './stat-tracker';
import { resolveGameOnTimeZone } from './game-on-timezone';
import type { Sport } from './stat-tracker';
import './game-on-dashboard-collection.css';

const HypeCardShareQr = lazy(() => import('./hype-card-share-qr').then(({ HypeCardShareQr: component }) => ({ default: component })));

export type DashboardGameOnCard = {
  id: string;
  eventId?: string;
  shareToken?: string;
  offlineDraftId?: string;
  layoutId?: string;
  type: 'game' | 'practice';
  athleteName: string;
  opponent: string;
  date: string;
  time: string;
  timezone?: string;
  location: string;
  status: 'Draft' | 'Published' | 'Starting Soon' | 'Live' | 'Sharing' | 'Complete';
  isPublished: boolean;
  isUnsavedDraft?: boolean;
  isOfflineDraft?: boolean;
  recordedGameId?: string;
  completedAt?: string;
};

export type GameOnCardDeleteResult = {
  calendarEventDeleted: boolean;
  calendarEventStatus: 'deleted' | 'not-linked' | 'unverified' | 'not-found' | 'ambiguous';
};
export type GameOnCardRenderOptions = {
  view: 'details' | 'calendar';
  onOpenPrep: (trigger: HTMLButtonElement) => void;
  onOpenTracker: (trigger: HTMLButtonElement) => void;
};

type GameOnDashboardCollectionProps = {
  hypeCardShareToken?: string;
  hypeCardManageHref?: string;
  cards: DashboardGameOnCard[];
  previewLimit?: number;
  viewAllHref?: string;
  onCreate: () => void;
  createLabel?: string;
  createDisabled?: boolean;
  onOpen: (id: string, trigger?: HTMLButtonElement) => void;
  onCancelDraft?: (draftId: string) => void;
  onDeleteCard?: (card: DashboardGameOnCard) => Promise<GameOnCardDeleteResult>;
  selectedId?: string;
  isActiveShell?: boolean;
  featuredCardId?: string;
  renderSelectedCard?: (card: DashboardGameOnCard, options: GameOnCardRenderOptions) => ReactNode;
  statTrackerUserId?: string | null;
  prepUserId?: string | null;
  statTrackerSport?: Sport | null;
  statTrackerAthleteName?: string;
  statTrackerTeamName?: string;
  onCompleteScheduledGame?: (eventId: string, completedAt: string) => Promise<void>;
};

function getCardStatus(card: DashboardGameOnCard): DashboardGameOnCard['status'] {
  return card.status === 'Published' && !card.isPublished ? 'Draft' : card.status;
}

function dateParts(value: string) {
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(value.trim());
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const date = new Date(year, month - 1, day);
    if (date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day) {
      return {
        month: new Intl.DateTimeFormat('en', { month: 'short' }).format(date),
        day: String(day),
        weekday: `${new Intl.DateTimeFormat('en', { weekday: 'short' }).format(date)} · ${year}`,
      };
    }
  }
  return { month: 'Date', day: '—', weekday: value || 'TBD' };
}

function normalizeSearchText(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function getCardSearchText(card: DashboardGameOnCard) {
  const date = dateParts(card.date);
  const dateMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(card.date.trim());
  const numericDate = dateMatch && date.month !== 'Date'
    ? `${Number(dateMatch[2])}/${Number(dateMatch[3])}/${dateMatch[1]} ${dateMatch[2].padStart(2, '0')}/${dateMatch[3].padStart(2, '0')}/${dateMatch[1]}`
    : '';

  return normalizeSearchText([
    card.opponent,
    card.location,
    card.date,
    date.month === 'Date' ? '' : date.month,
    date.day === '—' ? '' : date.day,
    date.weekday,
    numericDate,
  ].join(' '));
}

function displayTime(value: string) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return value || 'Time TBD';
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 23 || minute > 59) return value;
  return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? 'AM' : 'PM'}`;
}

function CollectionCard({ card, hypeCardShareToken, hypeCardManageHref, onOpen, onCancelDraft, selected, triggerSelected = false, isDialogCard = false, dialogId, visible, featuredCardId, renderSelectedCard, panel, onOpenPanel, onClosePanel, statTrackerUserId, prepUserId, statTrackerSport, statTrackerAthleteName, statTrackerTeamName, onCompleteScheduledGame, onAnnounceGameCompleted }: {
  hypeCardShareToken?: string;
  hypeCardManageHref?: string;
  card: DashboardGameOnCard;
  onOpen: (id: string, trigger: HTMLButtonElement) => void;
  onCancelDraft?: (draftId: string) => void;
  selected: boolean;
  triggerSelected?: boolean;
  isDialogCard?: boolean;
  dialogId?: string;
  visible: boolean;
  featuredCardId?: string;
  renderSelectedCard?: (card: DashboardGameOnCard, options: GameOnCardRenderOptions) => ReactNode;
  panel: 'calendar' | 'prep' | 'tracker' | 'share' | null;
  onOpenPanel: (id: string, panel: 'calendar' | 'prep' | 'tracker' | 'share', trigger: HTMLButtonElement) => void;
  onClosePanel: () => void;
  statTrackerUserId?: string | null;
  prepUserId?: string | null;
  statTrackerSport?: Sport | null;
  statTrackerAthleteName?: string;
  statTrackerTeamName?: string;
  onCompleteScheduledGame?: (eventId: string, completedAt: string) => Promise<void>;
  onAnnounceGameCompleted: (opponent: string) => void;
}) {
  const reduceMotion = useReducedMotion();
  const editorId = useId();
  const frontFaceRef = useRef<HTMLDivElement>(null);
  const backFaceRef = useRef<HTMLDivElement>(null);
  const previousPanel = useRef<typeof panel>(null);
  const [eventShareNotice, setEventShareNotice] = useState('');
  const [hypeCardShareNotice, setHypeCardShareNotice] = useState('');
  const [mobile, setMobile] = useState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches);
  const [now, setNow] = useState(Date.now);
  const [visited, setVisited] = useState({ prep: false, tracker: false, share: false });
  const mobileWorkspace = mobile && isDialogCard && selected && !card.isUnsavedDraft;
  useEffect(() => {
    const query = window.matchMedia('(max-width: 767px)');
    const update = () => setMobile(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    if (!isDialogCard || !selected) return;
    const update = () => setNow(Date.now());
    const timer = window.setInterval(update, 1000);
    window.addEventListener('storage', update);
    window.addEventListener('focus', update);
    return () => { window.clearInterval(timer); window.removeEventListener('storage', update); window.removeEventListener('focus', update); };
  }, [isDialogCard, selected]);
  let localFinal = false;
  if (isDialogCard && statTrackerUserId && typeof window !== 'undefined') {
    const matches = (game: { status: string; sourceEventId?: string }) => game.status === 'final' && game.sourceEventId === (card.eventId ?? card.id.replace(/^(?:share|draft):/, ''));
    localFinal = readStoredTrackerData(window.localStorage, statTrackerUserId).games.some(matches);
    const active = readStoredActiveGame(window.localStorage, statTrackerUserId);
    localFinal ||= Boolean(active && matches(active));
  }
  const guidance = getEventCardToolGuidance(card, now, localFinal);
  const [initialTool] = useState(guidance.recommended);
  const activePanel = panel ?? (mobileWorkspace ? initialTool : null);
  // Initial recommendation chooses the tool once; clock changes never navigate away.
  const initialized = useRef(false);
  const initialToolTrigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!mobileWorkspace || initialized.current) return;
    initialized.current = true;
    if (!panel && initialToolTrigger.current) onOpenPanel(card.id, guidance.recommended, initialToolTrigger.current);
  }, [mobileWorkspace, panel, card.id, guidance.recommended, onOpenPanel]);
  useEffect(() => {
    if (activePanel === 'prep' || activePanel === 'tracker' || activePanel === 'share') {
      setVisited((current) => current[activePanel] ? current : { ...current, [activePanel]: true });
    }
  }, [activePanel]);
  const trackerOpen = activePanel === 'tracker';
  const prepOpen = activePanel === 'prep';
  const calendarOpen = activePanel === 'calendar';
  const shareOpen = activePanel === 'share';
  const panelOpen = activePanel !== null;
  const trackerPanelId = `panel-inline-tracker-${card.id}-${editorId}`;
  const calendarPanelId = `panel-inline-calendar-${card.id}-${editorId}`;
  const prepPanelId = `panel-inline-prep-${card.id}-${editorId}`;
  const sharePanelId = `panel-inline-share-${card.id}-${editorId}`;
  const date = dateParts(card.date);
  const practice = card.type === 'practice';
  const suggestedAction = mobileWorkspace ? guidance.recommended : getSuggestedGameOnAction({
    type: card.type,
    status: getCardStatus(card),
    recordedGameId: card.recordedGameId,
    shareToken: card.shareToken,
  });
  const isFeatured = card.id === featuredCardId;
  const isUpNext = isFeatured && card.status !== 'Live' && card.status !== 'Sharing';
  const isActive = isFeatured && (card.status === 'Live' || card.status === 'Sharing');
  const isStartingSoon = isFeatured && card.status === 'Starting Soon';
  const title = practice ? (card.opponent || 'Practice') : (card.opponent ? `vs ${card.opponent}` : 'Game day');
  const calendarEventId = card.eventId;
  const eventId = card.eventId ?? card.id.replace(/^(?:share|draft):/, '');
  const eventContext = {
    id: eventId,
    type: card.type,
    date: card.date,
    time: card.time,
    location: card.location,
    opponent: card.opponent,
  };
  const handleGameEnded = calendarEventId && onCompleteScheduledGame
    ? async (completedAt: string) => {
      await onCompleteScheduledGame(calendarEventId, completedAt);
      onAnnounceGameCompleted(card.opponent);
    }
    : undefined;
  const statusLabel = getCardStatus(card);
  const [recommendationAnnouncement, setRecommendationAnnouncement] = useState('');
  const recommendationIdentity = card.eventId ?? card.id;
  const previousRecommendation = useRef({
    identity: recommendationIdentity,
    status: statusLabel,
    action: suggestedAction,
    title,
    announced: false,
  });
  useEffect(() => {
    const previous = previousRecommendation.current;
    previousRecommendation.current = {
      identity: recommendationIdentity,
      status: statusLabel,
      action: suggestedAction,
      title,
      announced: previous.identity === recommendationIdentity && previous.announced,
    };
    if (!isDialogCard || !selected || !visible || card.isUnsavedDraft || previous.identity !== recommendationIdentity) {
      setRecommendationAnnouncement('');
      previousRecommendation.current.announced = false;
      return;
    }
    const actionLabel = suggestedAction === 'prep' ? 'Prep'
      : suggestedAction === 'stats' ? 'View stats'
        : suggestedAction === 'share' ? 'Share'
          : suggestedAction === 'none' ? 'No suggested action' : 'Track Stats';
    if (previous.status === statusLabel && previous.action === suggestedAction) {
      if (previous.title !== title && previous.announced) {
        setRecommendationAnnouncement(`Event Card ${title} is now ${statusLabel}. Suggested next: ${actionLabel}.`);
      }
      return;
    }
    setRecommendationAnnouncement(`Event Card ${title} is now ${statusLabel}. Suggested next: ${actionLabel}.`);
    previousRecommendation.current.announced = true;
  }, [isDialogCard, selected, visible, card.isUnsavedDraft, recommendationIdentity, statusLabel, suggestedAction, title]);
  const statusKey = statusLabel.toLowerCase().replace(/\s+/g, '-');
  const publicHypeCardUrl = hypeCardShareToken ? athleteFanCardUrl(hypeCardShareToken) : null;
  const shareEventDetails = async () => {
    if (!card.shareToken) return;
    setEventShareNotice('');
    const result = await shareGameOnCardPublicLink(card.shareToken, `${card.athleteName}'s Event Card`);
    if (result === 'shared') setEventShareNotice('Event details shared.');
    else if (result === 'copied') setEventShareNotice('Event details link copied.');
    else if (result === 'failed') setEventShareNotice('Event details could not be shared. Try again.');
  };
  const shareHypeCard = async () => {
    if (!publicHypeCardUrl) return;
    setHypeCardShareNotice('');
    const result = await sharePublicCardLink(publicHypeCardUrl, `${card.athleteName}'s HYPE Card`);
    if (result === 'shared') setHypeCardShareNotice('HYPE Card shared.');
    else if (result === 'copied') setHypeCardShareNotice('HYPE Card link copied.');
    else if (result === 'failed') setHypeCardShareNotice('HYPE Card could not be shared. Try again.');
  };
  const hasEditor = selected && card.isUnsavedDraft && !panelOpen && Boolean(renderSelectedCard);
  const hasDetails = selected && !card.isUnsavedDraft && Boolean(renderSelectedCard);
  useLayoutEffect(() => {
    if (frontFaceRef.current) frontFaceRef.current.inert = panelOpen && !mobileWorkspace;
    if (backFaceRef.current) backFaceRef.current.inert = !panelOpen;
    if (activePanel && previousPanel.current !== activePanel) {
      const heading = activePanel === 'prep'
        ? backFaceRef.current?.querySelector<HTMLElement>('.game-on-prep__title')
        : activePanel === 'calendar'
          ? backFaceRef.current?.querySelector<HTMLElement>('.game-on-inline__section h3')
          : activePanel === 'share'
            ? backFaceRef.current?.querySelector<HTMLElement>('.game-on-collection__share-heading h3')
            : backFaceRef.current?.querySelector<HTMLElement>('.game-on-collection__tracker-mode-heading h3');
      if (heading?.getClientRects().length) heading.focus();
    }
    previousPanel.current = activePanel;
  }, [activePanel, panelOpen, mobileWorkspace]);

  return (
    <motion.article
      layout={!isDialogCard && !reduceMotion}
      layoutId={isDialogCard || reduceMotion ? undefined : `game-on-card-${card.layoutId ?? card.id}`}
      transition={{ layout: { type: 'spring', stiffness: 260, damping: 30 } }}
      className={`game-on-collection__card${mobileWorkspace ? ' game-on-collection__card--workspace' : ''}${isDialogCard ? ' game-on-collection__dialog-card' : ''}${card.status === 'Live' || card.status === 'Sharing' ? ' game-on-collection__card--live' : ''}${isUpNext ? ' game-on-collection__card--up-next' : ''}${isActive ? ' game-on-collection__card--active' : ''}${selected ? ' game-on-collection__card--selected game-on-collection__card--expanded' : ''}${calendarOpen ? ' game-on-collection__card--calendar-open' : ''}${trackerOpen ? ' game-on-collection__card--tracker-open' : ''}${prepOpen ? ' game-on-collection__card--prep-open' : ''}${shareOpen ? ' game-on-collection__card--share-open' : ''}`}
      hidden={!visible}
      data-active-tool={activePanel}
      data-mobile-workspace={mobileWorkspace ? 'true' : undefined}
      data-testid={`card-game-on-${card.id}`}
      data-layout-id={card.layoutId ?? card.id}
      data-up-next={isUpNext ? 'true' : 'false'}
      data-featured={isFeatured ? 'true' : 'false'}
      data-tracker-open={trackerOpen ? 'true' : 'false'}
      data-prep-open={prepOpen ? 'true' : 'false'}
      data-calendar-open={calendarOpen ? 'true' : 'false'}
      data-details-open={calendarOpen ? 'true' : 'false'}
      role="listitem"
    >
      {isDialogCard && (
        <p className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="status-game-on-recommendation">
          {recommendationAnnouncement}
        </p>
      )}
      <div className="game-on-collection__flip-inner">
        <div ref={frontFaceRef} className="game-on-collection__flip-front" aria-hidden={panelOpen && !mobileWorkspace}>
          <div className="game-on-collection__summary-wrap">
          <button
            type="button"
            className="game-on-collection__summary"
            onClick={(event) => { if (!mobileWorkspace) onOpen(card.id, event.currentTarget); }}
            disabled={mobileWorkspace}
            aria-label={`${isStartingSoon ? 'Starting soon: ' : isUpNext ? 'Up next: ' : isActive ? 'Active now: ' : ''}${selected ? 'Collapse' : 'Open'} ${card.athleteName ? `${card.athleteName}'s ` : ''}${practice ? 'practice' : 'game'} badge${card.opponent ? `, ${practice ? '' : 'versus '}${card.opponent}` : ''}, ${card.date || 'date to be determined'}, ${displayTime(card.time)}, ${card.location || 'Location TBD'}, ${statusLabel}`}
            aria-haspopup={isDialogCard ? undefined : 'dialog'}
            aria-expanded={renderSelectedCard ? (isDialogCard ? selected : triggerSelected) : undefined}
            aria-controls={isDialogCard ? (hasEditor ? editorId : undefined) : triggerSelected ? dialogId : undefined}
            data-testid={`button-open-game-on-card-${card.id}`}
          >
            <span className="game-on-collection__card-top">
              {isFeatured && !isDialogCard && (
                <span className={`game-on-collection__featured-label${isActive ? ' game-on-collection__featured-label--active' : ''}`}>
                  {isActive ? 'Happening now' : isStartingSoon ? 'Starting soon' : 'Up next'}
                </span>
              )}
              <span className="game-on-collection__kind">
                {practice ? <CalendarDays size={14} aria-hidden="true" /> : <Swords size={14} aria-hidden="true" />}
                {practice ? 'Practice' : 'Game'}
              </span>
              <span className={`game-on-collection__status game-on-collection__status--${statusKey}`} data-status={statusKey} data-testid={`status-game-on-card-${card.id}`}>
                <span className="game-on-collection__status-dot" aria-hidden="true" />
                {statusLabel}
              </span>
            </span>
            {card.isOfflineDraft && (
              <span className="block px-1 pb-1 text-left text-[9px] font-bold uppercase tracking-[.12em] text-amber-100/80">
                Saved on this device · not published
              </span>
            )}
            <span className="game-on-collection__card-main">
              <span className="game-on-collection__date" aria-label={card.date || 'Date TBD'}>
                <span className="game-on-collection__date-month">{date.month}</span>
                <span className="game-on-collection__date-day">{date.day}</span>
                <span className="game-on-collection__date-weekday">{date.weekday}</span>
              </span>
              <span className="game-on-collection__time" data-testid={`text-game-on-card-time-${card.id}`}>
                <Clock3 size={12} aria-hidden="true" />
                <span>{displayTime(card.time)}</span>
              </span>
              <span hidden={!selected} className="game-on-collection__card-content">
                <span className="game-on-collection__athlete" data-testid={`text-game-on-athlete-${card.id}`}>{card.athleteName || 'Your athlete'}</span>
                <span className="game-on-collection__opponent" data-testid={`text-game-on-opponent-${card.id}`}>{title}</span>
              </span>
            </span>
            <span hidden={!selected} className="game-on-collection__card-footer">
              <span className="game-on-collection__details">
                <span className="game-on-collection__detail"><Clock3 size={14} aria-hidden="true" /><span className="game-on-collection__detail-label">Time</span><span className="game-on-collection__detail-value">{displayTime(card.time)}</span></span>
                <span className="game-on-collection__detail"><MapPin size={14} aria-hidden="true" /><span className="game-on-collection__detail-label">Location</span><span className="game-on-collection__detail-value">{card.location || 'Location TBD'}</span></span>
              </span>
            </span>
          </button>
          {selected && !card.isUnsavedDraft && (
            <button
              type="button"
              className="game-on-collection__card-arrow"
              onClick={(event) => onOpenPanel(card.id, 'calendar', event.currentTarget)}
              aria-label="Edit event details"
              aria-expanded={calendarOpen}
              aria-controls={calendarOpen ? calendarPanelId : undefined}
              data-testid={`button-edit-event-arrow-${card.id}`}
            >
              <ArrowRight size={17} aria-hidden="true" />
            </button>
          )}
          </div>
          <div className={`game-on-collection__actions${practice ? ' game-on-collection__actions--practice' : ''}`} role="group" aria-label={`${practice ? 'Practice' : 'Game'} Event Card actions`} hidden={!selected}>
            {card.isUnsavedDraft && (
              <button
                type="button"
                onClick={() => onCancelDraft?.(card.id)}
                className="game-on-collection__cancel-draft"
                aria-label={card.isOfflineDraft ? 'Delete this local Event Card draft' : 'Cancel this unsaved Event Card'}
                data-testid={`button-cancel-game-on-draft-${card.id}`}
              >
                <X size={15} aria-hidden="true" /> {card.isOfflineDraft ? 'Delete local draft' : 'Cancel draft'}
              </button>
            )}
            {!card.isUnsavedDraft && (
              <>
                <button
                  type="button"
                  className={`game-on-collection__action--prep${suggestedAction === 'prep' ? ' game-on-collection__action--suggested' : ''}`}
                  onClick={(event) => onOpenPanel(card.id, 'prep', event.currentTarget)}
                  aria-label={suggestedAction === 'prep' ? 'Open Prep. Suggested next.' : 'Open Prep'}
                  aria-expanded={prepOpen}
                  aria-controls={prepOpen ? prepPanelId : undefined}
                  data-prep-href={buildWorkspaceToolHref('prep', eventContext)}
                  data-testid={`button-open-card-prep-${card.id}`}
                  data-suggested-next={suggestedAction === 'prep' ? 'true' : undefined}
                >
                  <ClipboardCheck size={15} aria-hidden="true" />
                  <span>Prep</span>
                  {suggestedAction === 'prep' && <span className="game-on-collection__suggested-badge" aria-hidden="true">NEXT</span>}
                </button>
                {!practice && (
                  card.recordedGameId
                    ? <Link
                        href={`/studio/season-stats?gameId=${encodeURIComponent(card.recordedGameId)}`}
                        className={`game-on-collection__action--tracker${suggestedAction === 'stats' ? ' game-on-collection__action--suggested' : ''}`}
                        aria-label={`View stats for ${card.opponent ? `the game versus ${card.opponent}` : 'this completed game'}${suggestedAction === 'stats' ? '. Suggested next.' : ''}`}
                        data-testid={`link-view-card-stats-${card.id}`}
                        data-suggested-next={suggestedAction === 'stats' ? 'true' : undefined}
                      >
                        <Activity size={15} aria-hidden="true" />
                        <span>View stats</span>
                        {suggestedAction === 'stats' && <span className="game-on-collection__suggested-badge" aria-hidden="true">NEXT</span>}
                      </Link>
                    : <button
                        type="button"
                        className={`game-on-collection__action--tracker${suggestedAction === 'tracker' ? ' game-on-collection__action--suggested' : ''}`}
                        onClick={(event) => onOpenPanel(card.id, 'tracker', event.currentTarget)}
                        aria-label={suggestedAction === 'tracker' ? 'Open Track Stats. Suggested next.' : 'Open Track Stats'}
                        aria-expanded={trackerOpen}
                        aria-controls={trackerPanelId}
                        data-testid={`button-open-stat-tracker-${card.id}`}
                        data-suggested-next={suggestedAction === 'tracker' ? 'true' : undefined}
                      >
                        <Activity size={15} aria-hidden="true" />
                        <span>Track Stats</span>
                        {suggestedAction === 'tracker' && <span className="game-on-collection__suggested-badge" aria-hidden="true">NEXT</span>}
                      </button>
                )}
                <button
                  type="button"
                  className={`game-on-collection__action--share${suggestedAction === 'share' ? ' game-on-collection__action--suggested' : ''}`}
                  onClick={(event) => onOpenPanel(card.id, 'share', event.currentTarget)}
                  aria-label="Open Share page"
                  aria-expanded={shareOpen}
                  aria-controls={shareOpen ? sharePanelId : undefined}
                  data-testid={`button-share-game-on-card-${card.id}`}
                  data-suggested-next={suggestedAction === 'share' ? 'true' : undefined}
                >
                  <Share2 size={15} aria-hidden="true" />
                  <span>Share</span>
                  {suggestedAction === 'share' && <span className="game-on-collection__suggested-badge" aria-hidden="true">NEXT</span>}
                </button>
              </>
            )}
          </div>
          {hasEditor && (
            <div className="game-on-collection__editor" id={editorId} data-testid={`panel-game-on-card-${card.id}`}>
              {renderSelectedCard?.(card, {
                view: 'details',
                onOpenPrep: (trigger) => onOpenPanel(card.id, 'prep', trigger),
                onOpenTracker: (trigger) => onOpenPanel(card.id, 'tracker', trigger),
              })}
            </div>
          )}
        </div>

        <div
          ref={backFaceRef}
          className={`game-on-collection__flip-back${prepOpen ? ' game-on-collection__flip-back--prep' : ''}`}
          id={trackerPanelId}
          aria-hidden={!panelOpen}
          data-testid={`panel-inline-tracker-${card.id}`}
        >
          {hasDetails && (
            <div id={calendarPanelId} data-testid={`panel-inline-calendar-${card.id}`} hidden={!calendarOpen}>
              <button type="button" className="game-on-collection__back-button" onClick={onClosePanel} data-testid={`button-close-calendar-editor-${card.id}`}>
                <ArrowLeft size={15} aria-hidden="true" /> Back to Event Card
              </button>
              {renderSelectedCard?.(card, {
                view: 'calendar',
                onOpenPrep: (trigger) => onOpenPanel(card.id, 'prep', trigger),
                onOpenTracker: (trigger) => onOpenPanel(card.id, 'tracker', trigger),
              })}
            </div>
          )}
          {(prepOpen || visited.prep) && (
            <div id={prepPanelId} data-testid={`panel-inline-prep-${card.id}`} hidden={!prepOpen}>
              <GameOnInlinePrepChecklist
                key={`${prepUserId ?? statTrackerUserId ?? 'anonymous'}:${eventId}`}
                event={eventContext}
                userId={prepUserId ?? statTrackerUserId}
                onClose={onClosePanel}
              />
            </div>
          )}
          {(trackerOpen || visited.tracker) && !practice && (
            <div hidden={!trackerOpen}>
              <button type="button" className="game-on-collection__back-button" onClick={onClosePanel} data-testid={`button-close-stat-tracker-${card.id}`}>
                <ArrowLeft size={15} aria-hidden="true" /> Back to badge
              </button>
              <div className="game-on-collection__tracker-mode-heading">
                <p className="game-on-collection__tracker-mode-eyebrow">Game day mode</p>
                <h3 tabIndex={-1} data-testid={`heading-event-card-game-day-mode-${eventId}`}>Choose how to follow this game</h3>
                <p>Track player stats, or use Live Taps for family cheers without recording stats.</p>
              </div>
              <p role="status" data-testid="status-event-tracking-availability">{guidance.availability}</p>
              {guidance.availability === 'Available within 10 minutes of start' && guidance.opensAt !== undefined && (
                <p>Opens {new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: resolveGameOnTimeZone(card.timezone) }).format(guidance.opensAt)} ({resolveGameOnTimeZone(card.timezone)}).</p>
              )}
              <section className="game-on-collection__tracker-stat-option" aria-labelledby={`tracker-stat-option-title-${eventId}`} data-testid="event-card-stat-tracker-option">
                <div>
                  <p className="game-on-collection__tracker-option-eyebrow">Track stats</p>
                  <h4 id={`tracker-stat-option-title-${eventId}`}>Full tracker</h4>
                  <p>Log game plays and stats for the season.</p>
                </div>
                {card.recordedGameId && (
                  <Link href={`/studio/season-stats?gameId=${encodeURIComponent(card.recordedGameId)}`} data-testid={`link-view-card-stats-${card.id}`}>View saved stats</Link>
                )}
                {guidance.allowed ? <Link
                  href={buildWorkspaceToolHref('stats', eventContext)}
                  className="game-on-collection__tracker-stat-link"
                  data-testid={`link-open-stat-tracker-${card.id}`}
                  onClick={(event) => { if (!getEventCardToolGuidance(card, Date.now(), localFinal).allowed) event.preventDefault(); }}
                >
                  Open full tracker
                </Link> : <button type="button" disabled className="game-on-collection__tracker-stat-link">Open full tracker</button>}
              </section>
              <EventCardLiveTaps
                key={`${statTrackerUserId ?? 'anonymous'}:${eventId}`}
                userId={statTrackerUserId}
                sport={statTrackerSport ?? null}
                athleteName={statTrackerAthleteName || card.athleteName}
                teamName={statTrackerTeamName ?? ''}
                eventId={eventId}
                date={card.date}
                time={card.time}
                location={card.location}
                opponent={card.opponent}
                canStart={guidance.allowed}
                checkCanStart={() => getEventCardToolGuidance(card, Date.now(), localFinal).allowed}
              />
              <EventCardRecordMoments active={trackerOpen} />
            </div>
          )}
          {(shareOpen || visited.share) && (
            <div hidden={!shareOpen}>
              <button type="button" className="game-on-collection__back-button" onClick={onClosePanel} data-testid={`button-close-game-on-share-${card.id}`}>
                <ArrowLeft size={15} aria-hidden="true" /> Back to Event Card
              </button>
              <div id={sharePanelId} className="game-on-collection__share-page" data-testid={`panel-game-on-share-${card.id}`}>
                <div className="game-on-collection__share-heading">
                  <p className="game-on-collection__tracker-mode-eyebrow">Share</p>
                  <h3 tabIndex={-1} data-testid={`heading-game-on-share-${card.id}`}>Share this game day</h3>
                  <p>Send event details or share the athlete’s HYPE Card with family and friends.</p>
                </div>
                <section className="game-on-collection__share-option" aria-labelledby={`event-details-share-title-${card.id}`}>
                  <div className="game-on-collection__share-event-summary">
                    <p className="game-on-collection__tracker-option-eyebrow">This Event Card</p>
                    <h4 id={`event-details-share-title-${card.id}`}>{card.athleteName || 'Your athlete'}{card.opponent ? ` vs ${card.opponent}` : ' · Game day'}</h4>
                    <p>{date.weekday}{card.time ? ` · ${displayTime(card.time)}` : ''}{card.location ? ` · ${card.location}` : ''}</p>
                  </div>
                  <button type="button" onClick={() => void shareEventDetails()} disabled={!card.shareToken}
                    data-testid={`button-share-event-details-${card.id}`}>
                    <Share2 size={16} aria-hidden="true" /> Share event details
                  </button>
                  {eventShareNotice && <p className="game-on-collection__share-status" role="status" aria-live="polite" data-testid={`status-share-event-details-${card.id}`}>{eventShareNotice}</p>}
                  {!card.shareToken && <p className="game-on-collection__share-status" role="status">Event sharing is unavailable until this card is published.</p>}
                </section>
                <section className="game-on-collection__share-option" aria-labelledby={`hype-card-share-title-${card.id}`}>
                  <div>
                    <p className="game-on-collection__tracker-option-eyebrow">Athlete Showcase</p>
                    <h4 id={`hype-card-share-title-${card.id}`}>Share HYPE Card</h4>
                    <p>Share the athlete’s published HYPE Card separately from this event.</p>
                  </div>
                  {publicHypeCardUrl ? (
                    <>
                      <button type="button" onClick={() => void shareHypeCard()} data-testid={`button-share-hype-card-${card.id}`}>
                        <Share2 size={16} aria-hidden="true" /> Share HYPE Card
                      </button>
                      {hypeCardShareNotice && <p className="game-on-collection__share-status" role="status" aria-live="polite" data-testid={`status-share-hype-card-${card.id}`}>{hypeCardShareNotice}</p>}
                      <Suspense fallback={<p className="game-on-collection__share-status" role="status">Preparing QR code…</p>}>
                        <HypeCardShareQr url={publicHypeCardUrl} athleteName={card.athleteName || 'Your athlete'} />
                      </Suspense>
                    </>
                  ) : (
                    <div className="game-on-collection__share-unavailable" role="status" data-testid={`status-hype-card-share-unavailable-${card.id}`}>
                      <p>HYPE Card sharing is unavailable while the public card is hidden or paused.</p>
                      <Link href={hypeCardManageHref ?? '/studio/athlete-page'} data-testid={`link-manage-hype-card-sharing-${card.id}`}>
                        HYPE Card settings <ExternalLink size={14} aria-hidden="true" />
                      </Link>
                    </div>
                  )}
                </section>
              </div>
            </div>
          )}
        </div>
      </div>
      {mobileWorkspace && (
        <nav className="game-on-collection__step-bar" aria-label="Event Card tools" data-testid="event-card-step-bar">
          <p>Next: {guidance.recommended === 'prep' ? 'Prep' : guidance.recommended === 'tracker' ? 'Track Stats' : 'Share'}</p>
          <div>
            {(['prep', 'tracker', 'share'] as const).map((tool) => (
              <button key={tool} type="button" ref={tool === guidance.recommended ? initialToolTrigger : undefined}
                data-tool={tool} data-recommended={tool === guidance.recommended ? 'true' : undefined}
                aria-pressed={activePanel === tool} disabled={tool === 'tracker' && practice}
                aria-controls={tool === 'prep' ? prepPanelId : tool === 'tracker' ? trackerPanelId : sharePanelId}
                aria-label={`${tool === 'prep' ? 'Prep' : tool === 'tracker' ? 'Track Stats' : 'Share'}${tool === guidance.recommended ? '. Recommended next step' : ''}`}
                onClick={(event) => onOpenPanel(card.id, tool, event.currentTarget)}
                data-testid={`button-event-step-${tool}-${card.id}`}>
                {tool === 'prep' ? <ClipboardCheck size={18} aria-hidden="true" /> : tool === 'tracker' ? <Activity size={18} aria-hidden="true" /> : <Share2 size={18} aria-hidden="true" />}
                <span>{tool === 'prep' ? 'Prep' : tool === 'tracker' ? 'Track Stats' : 'Share'}</span>
              </button>
            ))}
          </div>
        </nav>
      )}
    </motion.article>
  );
}

export function GameOnDashboardCollection({
  cards,
  previewLimit,
  viewAllHref,
  hypeCardShareToken,
  hypeCardManageHref,
  onCreate,
  createLabel,
  createDisabled = false,
  onOpen,
  onCancelDraft,
  onDeleteCard,
  selectedId,
  isActiveShell = true,
  featuredCardId,
  renderSelectedCard,
  statTrackerUserId,
  prepUserId,
  statTrackerSport,
  statTrackerAthleteName,
  statTrackerTeamName,
  onCompleteScheduledGame,
}: GameOnDashboardCollectionProps) {
  const [openPanel, setOpenPanel] = useState<{ cardId: string; panel: 'calendar' | 'prep' | 'tracker' | 'share' } | null>(null);
  const [completionAnnouncement, setCompletionAnnouncement] = useState('');
  const [deleteAnnouncement, setDeleteAnnouncement] = useState('');
  const [deleteConfirmationCardId, setDeleteConfirmationCardId] = useState<string | null>(null);
  const [deletingCardId, setDeletingCardId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [portalContainer, setPortalContainer] = useState<HTMLElement | null>(null);
  const collectionRef = useRef<HTMLElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const panelTriggerRef = useRef<HTMLButtonElement | null>(null);
  const selectedCardTriggerRef = useRef<HTMLButtonElement | null>(null);
  const selectedCardLayoutIdRef = useRef<string | null>(null);
  const restorePanelFocusRef = useRef(false);
  const labelId = useId();
  const layoutGroupId = useId();
  const dialogId = useId();
  const setCollectionRef = useCallback((element: HTMLElement | null) => {
    collectionRef.current = element;
    if (element) {
      setPortalContainer((element.closest('.supporter-dashboard-mobile-shell, .supporter-dashboard-desktop-shell') as HTMLElement | null) ?? document.body);
    }
  }, []);
  const searchTerms = normalizeSearchText(searchQuery).split(' ').filter(Boolean);
  const previewMode = previewLimit !== undefined;
  const displayCards = previewMode ? getRecentGameOnCards(cards, previewLimit) : cards;
  const matchesSearch = (card: DashboardGameOnCard) => {
    const cardSearchText = getCardSearchText(card);
    return searchTerms.every((term) => cardSearchText.includes(term));
  };
  const visibleCards = displayCards.filter(matchesSearch);
  const hasSearchQuery = searchTerms.length > 0;
  const selectedCard = cards.find((card) => card.id === selectedId);
  const dialogOpen = Boolean(isActiveShell && selectedCard);
  const cardCountLabel = (count: number) => `${count} ${count === 1 ? 'Event Card' : 'Event Cards'}`;
  const announceGameCompleted = (opponent: string) => {
    const gameLabel = opponent ? `Game vs ${opponent}` : 'Game';
    setCompletionAnnouncement(`${gameLabel} is complete.`);
  };
  const confirmDeleteCard = async () => {
    if (!selectedCard || !onDeleteCard) return;
    const card = selectedCard;
    setDeletingCardId(card.id);
    setDeleteError('');
    try {
      const result = await onDeleteCard(card);
      setDeleteConfirmationCardId(null);
      const cardLabel = 'Event Card and its public link deleted.';
      const calendarResult = result.calendarEventStatus === 'deleted'
        ? ' Its linked Calendar event was deleted too.'
        : result.calendarEventStatus === 'not-linked'
          ? ' No Calendar event was linked, so the Calendar was left unchanged.'
          : result.calendarEventStatus === 'ambiguous'
            ? ' The Calendar event was left in place because its match was not unique.'
            : result.calendarEventStatus === 'not-found'
              ? ' The Calendar was left unchanged because the linked event was no longer there.'
              : ' The Calendar was left unchanged because ownership or the event match could not be verified.';
      setDeleteAnnouncement(`${cardLabel}${calendarResult}`);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : 'Unable to delete this Event Card. Try again.');
    } finally {
      setDeletingCardId(null);
    }
  };

  useEffect(() => {
    setDeleteConfirmationCardId(null);
    setDeleteError('');
  }, [selectedCard?.id]);

  useLayoutEffect(() => {
    if (!openPanel && restorePanelFocusRef.current) {
      restorePanelFocusRef.current = false;
      panelTriggerRef.current?.focus();
    }
  }, [openPanel]);
  useLayoutEffect(() => {
    if (!dialogOpen || !selectedCard) return;
    selectedCardLayoutIdRef.current = selectedCard.layoutId ?? selectedCard.id;
    if (selectedCardTriggerRef.current?.isConnected) return;
    const trigger = Array.from(gridRef.current?.querySelectorAll<HTMLButtonElement>('[data-testid^="button-open-game-on-card-"]') ?? [])
      .find((button) => button.dataset.testid === `button-open-game-on-card-${selectedCard.id}`);
    selectedCardTriggerRef.current = trigger ?? null;
  }, [dialogOpen, selectedCard]);
  useLayoutEffect(() => {
    if (!openPanel || selectedId === openPanel.cardId) return;
    restorePanelFocusRef.current = false;
    panelTriggerRef.current = null;
    setOpenPanel(null);
  }, [openPanel, selectedId]);

  const openCardPanel = (id: string, panel: 'calendar' | 'prep' | 'tracker' | 'share', trigger: HTMLButtonElement) => {
    const frontAction = trigger.closest('.game-on-collection__flip-back')
      ?.closest('.game-on-collection__card')
      ?.querySelector<HTMLButtonElement>(panel === 'calendar'
        ? '.game-on-collection__card-arrow'
        : `.game-on-collection__action--${panel}`);
    panelTriggerRef.current = frontAction ?? trigger;
    setOpenPanel({ cardId: id, panel });
  };
  const openCollectionCard = (id: string, trigger: HTMLButtonElement) => {
    if (selectedId !== id || !dialogOpen) {
      selectedCardTriggerRef.current = trigger;
      selectedCardLayoutIdRef.current = trigger.closest<HTMLElement>('.game-on-collection__card')?.dataset.layoutId ?? null;
    }
    onOpen(id, trigger);
  };
  const restoreCardFocus = (event: Event) => {
    event.preventDefault();
    if (!isActiveShell) {
      selectedCardTriggerRef.current = null;
      selectedCardLayoutIdRef.current = null;
      return;
    }
    const gridTriggers = Array.from(gridRef.current?.querySelectorAll<HTMLButtonElement>('[data-testid^="button-open-game-on-card-"]') ?? []);
    const selectedTrigger = selectedCardTriggerRef.current?.isConnected && selectedCardTriggerRef.current.getClientRects().length > 0
      ? selectedCardTriggerRef.current
      : gridTriggers.find((button) => button.dataset.testid === `button-open-game-on-card-${selectedId}` && button.getClientRects().length > 0)
        ?? gridTriggers.find((button) => button.closest<HTMLElement>('.game-on-collection__card')?.dataset.layoutId === selectedCardLayoutIdRef.current && button.getClientRects().length > 0);
    const firstVisibleTrigger = gridTriggers.find((button) => button.getClientRects().length > 0);
    const collectionFallback = collectionRef.current?.querySelector<HTMLElement>(
      '[data-testid="button-clear-game-on-search-empty"], [data-testid="input-search-game-on-cards"], [data-testid="button-create-game-on-card"]',
    );
    const trigger = selectedTrigger ?? firstVisibleTrigger ?? collectionFallback;
    trigger?.focus();
    selectedCardTriggerRef.current = null;
    selectedCardLayoutIdRef.current = null;
  };
  const closeCardPanel = () => {
    restorePanelFocusRef.current = true;
    setOpenPanel(null);
  };
  useEffect(() => {
    const closeCompletedTracker = () => {
      setOpenPanel(null);
      if (dialogOpen && selectedCard && isActiveShell) onOpen(selectedCard.id);
    };
    window.addEventListener(trackerCompletionHandoffEvent, closeCompletedTracker);
    return () => window.removeEventListener(trackerCompletionHandoffEvent, closeCompletedTracker);
  }, [dialogOpen, selectedCard?.id, isActiveShell, onOpen]);

  return (
    <section ref={setCollectionRef} id={isActiveShell ? GAME_ON_COLLECTION_ID : undefined} className="game-on-collection" aria-labelledby={labelId} data-testid="game-on-dashboard-collection">
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="status-game-completion-announcement">
        {completionAnnouncement}
      </p>
      <p className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="status-game-on-delete-announcement">
        {deleteAnnouncement}
      </p>
      <div className="game-on-collection__inner">
        <div className="game-on-collection__header">
          <div className="game-on-collection__header-copy">
            <p className="game-on-collection__eyebrow"><span className="game-on-collection__eyebrow-line" aria-hidden="true" /> Your season, one card at a time</p>
            <h2 className="game-on-collection__title" id={labelId}>Event Cards</h2>
            <p className="game-on-collection__intro">
              {previewMode
                ? 'A quick look at your latest events. Open the full list to find every card.'
                : 'Review every game and practice, past and upcoming.'}
            </p>
          </div>
          <div className="game-on-collection__header-actions">
            <button
              type="button"
              className="game-on-collection__create"
              onClick={onCreate}
              disabled={createDisabled}
              title={createDisabled ? 'Finish or cancel your current draft before adding another.' : undefined}
              data-testid="button-create-game-on-card"
            >
              <Plus size={19} strokeWidth={2.5} aria-hidden="true" /> <span>{createLabel ?? 'Add an Event Card'}</span>
            </button>
          </div>
          {viewAllHref && (
            <Link href={viewAllHref} className="game-on-collection__view-all" data-testid="link-view-all-game-on-cards">
              View all Event Cards <ArrowRight size={15} aria-hidden="true" />
            </Link>
          )}
        </div>

        {cards.length === 0 && (
          <div className="game-on-collection__empty" data-testid="status-game-on-empty">
            <span className="game-on-collection__empty-mark" aria-hidden="true"><CalendarDays size={29} strokeWidth={1.7} /></span>
            <div>
              <h3 className="game-on-collection__empty-title">Your first card starts here.</h3>
              <p className="game-on-collection__empty-copy">Add a game or practice to keep the details close on game day.</p>
            </div>
          </div>
        )}
        {cards.length > 0 && (
          <div className="game-on-collection__toolbar">
            <div className="game-on-collection__toolbar-left">
              <span className="game-on-collection__rail-label">Your cards</span>
              <span
                className="game-on-collection__count"
                role="status"
                aria-live="polite"
                aria-atomic="true"
                data-testid="status-game-on-card-count"
              >
                Showing {visibleCards.length} of {cardCountLabel(cards.length)}
              </span>
            </div>
            <div className="game-on-collection__search" role="search" aria-label="Search Event Cards">
              <Search size={17} aria-hidden="true" />
              <input
                type="search"
                aria-label="Search Event Cards by opponent, location, or date"
                placeholder="Opponent, location, or date"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.currentTarget.value)}
                data-testid="input-search-game-on-cards"
              />
              {searchQuery && (
                <button
                  type="button"
                  aria-label="Clear card search"
                  onClick={() => setSearchQuery('')}
                  data-testid="button-clear-game-on-search"
                >
                  <X size={16} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        )}
        {hasSearchQuery && visibleCards.length === 0 && (
          <div className="game-on-collection__empty game-on-collection__empty--filtered" data-testid="status-game-on-filter-empty">
            <div>
              <h3 className="game-on-collection__empty-title">No cards match your search.</h3>
              <p className="game-on-collection__empty-copy">
                Try another opponent, location, or date, or clear your search to see the matching cards again.
              </p>
            </div>
            <button
              type="button"
              className="game-on-collection__reset-filter"
              onClick={() => setSearchQuery('')}
              data-testid="button-clear-game-on-search-empty"
            >
              Clear search
            </button>
          </div>
        )}
        <LayoutGroup id={layoutGroupId}>
          {cards.length > 0 && (
            <div
              ref={gridRef}
              className="game-on-collection__grid"
              role="list"
              aria-label="Event Cards"
              data-testid="grid-game-on-cards"
              hidden={visibleCards.length === 0}
            >
              {(previewMode ? displayCards : cards).map((card) => (
                <CollectionCard
                  key={card.layoutId ?? card.id}
                  hypeCardShareToken={hypeCardShareToken}
                  hypeCardManageHref={hypeCardManageHref}
                  card={card}
                  onOpen={(id, trigger) => { setOpenPanel(null); openCollectionCard(id, trigger); }}
                  onCancelDraft={onCancelDraft}
                  selected={false}
                  triggerSelected={dialogOpen && selectedId === card.id}
                  dialogId={`game-on-card-dialog-${dialogId}`}
                  visible={matchesSearch(card)}
                  featuredCardId={featuredCardId}
                  renderSelectedCard={renderSelectedCard}
                  panel={null}
                  onOpenPanel={() => {}}
                  onClosePanel={closeCardPanel}
                  statTrackerUserId={statTrackerUserId}
                  prepUserId={prepUserId}
                  statTrackerSport={statTrackerSport}
                  statTrackerAthleteName={statTrackerAthleteName}
                  statTrackerTeamName={statTrackerTeamName}
                  onCompleteScheduledGame={onCompleteScheduledGame}
                  onAnnounceGameCompleted={announceGameCompleted}
                />
              ))}
            </div>
          )}
        </LayoutGroup>
        <Dialog
          open={dialogOpen}
          onOpenChange={(open) => {
            if (!open && selectedCard && isActiveShell) {
              setOpenPanel(null);
              onOpen(selectedCard.id);
            }
          }}
        >
          {selectedCard && (
            <DialogPortal container={portalContainer ?? undefined}>
              <DialogOverlay className="game-on-collection__dialog-overlay" />
              <DialogPrimitive.Content
                id={`game-on-card-dialog-${dialogId}`}
                className="game-on-collection__dialog-content"
                aria-describedby={`game-on-card-dialog-description-${dialogId}`}
                data-testid={`dialog-game-on-card-${selectedCard.id}`}
                onCloseAutoFocus={restoreCardFocus}
              >
                <div className="game-on-collection__dialog-heading">
                  <DialogTitle className="game-on-collection__dialog-title">
                    {selectedCard.isUnsavedDraft
                      ? selectedCard.type === 'practice' ? 'New Practice' : 'New Event Card'
                      : selectedCard.type === 'practice'
                        ? `${selectedCard.athleteName || 'Your athlete'}’s practice`
                        : `Game${selectedCard.opponent ? ` vs ${selectedCard.opponent}` : ''}`}
                  </DialogTitle>
                  <DialogDescription id={`game-on-card-dialog-description-${dialogId}`} className="sr-only">
                    {selectedCard.isUnsavedDraft
                      ? 'Enter details for this Event Card. Only event details are shared when you publish it.'
                      : 'Review this Event Card and open Prep, Track Stats, or event details.'}
                  </DialogDescription>
                  <DialogClose className="game-on-collection__dialog-close" aria-label="Close Event Card">
                    <X size={18} aria-hidden="true" />
                  </DialogClose>
                </div>
                {selectedCard.isUnsavedDraft ? (
                  <div className="game-on-collection__dialog-draft-form" data-testid="game-on-card-draft-form-only">
                    {renderSelectedCard?.(selectedCard, {
                      view: 'details',
                      onOpenPrep: () => {},
                      onOpenTracker: () => {},
                    })}
                    {onCancelDraft && (
                      <button
                        type="button"
                        className="game-on-collection__dialog-cancel-draft"
                        onClick={() => onCancelDraft(selectedCard.id)}
                        aria-label={selectedCard.isOfflineDraft ? 'Delete this local Event Card draft' : 'Cancel this unsaved Event Card'}
                        data-testid={`button-cancel-game-on-draft-dialog-${selectedCard.id}`}
                      >
                        <X size={15} aria-hidden="true" /> {selectedCard.isOfflineDraft ? 'Delete local draft' : 'Cancel draft'}
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="game-on-collection__dialog-card-wrap">
                    <CollectionCard
                      key={`dialog-${selectedCard.layoutId ?? selectedCard.id}`}
                      hypeCardShareToken={hypeCardShareToken}
                      hypeCardManageHref={hypeCardManageHref}
                      card={selectedCard}
                      onOpen={(id, trigger) => { setOpenPanel(null); openCollectionCard(id, trigger); }}
                      onCancelDraft={onCancelDraft}
                      selected
                      isDialogCard
                      visible
                      featuredCardId={featuredCardId}
                      panel={openPanel?.cardId === selectedCard.id ? openPanel.panel : null}
                      onOpenPanel={openCardPanel}
                      onClosePanel={closeCardPanel}
                      statTrackerUserId={statTrackerUserId}
                      prepUserId={prepUserId}
                      statTrackerSport={statTrackerSport}
                      statTrackerAthleteName={statTrackerAthleteName}
                      statTrackerTeamName={statTrackerTeamName}
                      onCompleteScheduledGame={onCompleteScheduledGame}
                      onAnnounceGameCompleted={announceGameCompleted}
                      renderSelectedCard={renderSelectedCard}
                    />
                  </div>
                )}
                {onDeleteCard && selectedCard.shareToken && !selectedCard.isUnsavedDraft && (
                  <div className="mt-4 border-t border-border/70 pt-4">
                    {deleteConfirmationCardId === selectedCard.id ? (
                      <div role="group" aria-labelledby={`delete-game-on-title-${dialogId}`} data-testid={`confirm-delete-game-on-card-${selectedCard.id}`}>
                        <h3 id={`delete-game-on-title-${dialogId}`} className="text-sm font-bold uppercase tracking-wide text-destructive">
                          Delete this Event Card?
                        </h3>
                        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                          This deletes the Event Card and its public link. The Calendar event is removed only if its saved link uniquely matches an event in a Calendar you own; otherwise the Calendar is left unchanged. This can’t be undone.
                        </p>
                        {deleteError && <p className="mt-3 text-sm font-medium text-destructive" role="alert">{deleteError}</p>}
                        <div className="mt-4 flex flex-wrap justify-end gap-2">
                          <button
                            type="button"
                            className="min-h-10 border border-border px-4 py-2 text-xs font-bold uppercase tracking-wider disabled:opacity-50"
                            onClick={() => { setDeleteConfirmationCardId(null); setDeleteError(''); }}
                            disabled={deletingCardId === selectedCard.id}
                            data-testid={`button-cancel-delete-game-on-card-${selectedCard.id}`}
                          >
                            Keep card
                          </button>
                          <button
                            type="button"
                            className="inline-flex min-h-10 items-center gap-2 bg-destructive px-4 py-2 text-xs font-bold uppercase tracking-wider text-destructive-foreground disabled:cursor-wait disabled:opacity-50"
                            onClick={() => void confirmDeleteCard()}
                            disabled={deletingCardId === selectedCard.id}
                            data-testid={`button-confirm-delete-game-on-card-${selectedCard.id}`}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                            {deletingCardId === selectedCard.id ? 'Deleting…' : 'Delete Event Card'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="inline-flex min-h-10 items-center gap-2 border border-destructive/40 px-4 py-2 text-xs font-bold uppercase tracking-wider text-destructive transition-colors hover:border-destructive hover:bg-destructive/5"
                        onClick={() => { setDeleteError(''); setDeleteConfirmationCardId(selectedCard.id); }}
                        data-testid={`button-delete-game-on-card-${selectedCard.id}`}
                      >
                        <Trash2 size={14} aria-hidden="true" /> Delete card
                      </button>
                    )}
                  </div>
                )}
              </DialogPrimitive.Content>
            </DialogPortal>
          )}
        </Dialog>
        {visibleCards.length > 0 && (
          <div className="game-on-collection__bottom">
            <p className="game-on-collection__hint">Tap a card to open its badge and choose a tool.</p>
          </div>
        )}
      </div>
    </section>
  );
}

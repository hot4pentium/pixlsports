import type { PrimaryCardSide } from './hype-card-flip-model';

export function getOwnerHypeCardSides({
  isPublicActive,
  isPublicPreview = false,
  inviteAllowsStats,
  cardHasStats,
  inviteAllowsEvents,
  cardAllowsEvents,
}: {
  isPublicActive: boolean;
  isPublicPreview?: boolean;
  inviteAllowsStats: boolean;
  cardHasStats: boolean;
  inviteAllowsEvents: boolean;
  cardAllowsEvents: boolean;
}): PrimaryCardSide[] {
  if (!isPublicActive && !isPublicPreview) return ['front'];
  return [
    'front',
    'videos',
    ...(inviteAllowsStats && cardHasStats ? ['stats' as const] : []),
    ...(inviteAllowsEvents && cardAllowsEvents ? ['events' as const] : []),
  ];
}

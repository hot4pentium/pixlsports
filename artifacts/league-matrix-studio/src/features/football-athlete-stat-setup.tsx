import type { StatDefinition } from './stat-tracker';

type FootballAthleteStatSetupProps = {
  athleteName: string;
  stats: StatDefinition[];
  selectedStatIds: string[];
  onChange: (statIds: string[]) => void;
  testIdPrefix: string;
};

export function FootballAthleteStatSetup({
  athleteName,
  stats,
  selectedStatIds,
  onChange,
  testIdPrefix,
}: FootballAthleteStatSetupProps) {
  const selected = new Set(selectedStatIds);
  const allSelected = stats.length > 0 && stats.every((item) => selected.has(item.id));
  const toggleStat = (statId: string) => {
    onChange(selected.has(statId)
      ? selectedStatIds.filter((id) => id !== statId)
      : [...selectedStatIds, statId]);
  };

  return (
    <section className="grid gap-3" data-testid={`${testIdPrefix}-football-athlete-stat-setup`}>
      <div>
        <h3 className="text-sm font-bold uppercase tracking-wider">
          Which stats should count for {athleteName || 'your athlete'}?
        </h3>
        <p className="mt-1 text-xs leading-relaxed opacity-75">
          Choose the stats you want to track for your player. Every stat still has a team tap.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => onChange(stats.map((item) => item.id))}
          disabled={allSelected}
          data-testid={`${testIdPrefix}-select-all-athlete-stats`}
          className="min-h-10 border border-current/25 px-3 py-2 text-[10px] font-bold uppercase tracking-wider disabled:opacity-50"
        >
          Select all
        </button>
        <button
          type="button"
          onClick={() => onChange([])}
          disabled={selectedStatIds.length === 0}
          data-testid={`${testIdPrefix}-clear-athlete-stats`}
          className="min-h-10 border border-current/25 px-3 py-2 text-[10px] font-bold uppercase tracking-wider disabled:opacity-50"
        >
          Clear
        </button>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {stats.map((item) => (
          <label
            key={item.id}
            className="flex min-h-12 cursor-pointer items-center gap-3 border border-current/20 bg-background/50 px-3 py-2 text-xs font-bold"
          >
            <input
              type="checkbox"
              checked={selected.has(item.id)}
              onChange={() => toggleStat(item.id)}
              data-testid={`${testIdPrefix}-assign-athlete-stat-${item.id}`}
              className="h-5 w-5 shrink-0 accent-primary"
            />
            <span>{item.label}</span>
            <span className="ml-auto text-[10px] font-black uppercase tracking-wider opacity-65">{item.shortLabel}</span>
          </label>
        ))}
      </div>
    </section>
  );
}

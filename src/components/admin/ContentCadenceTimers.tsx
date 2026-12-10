import { cn } from '@/lib/utils';

type CadenceStatus = 'on-track' | 'due-soon' | 'overdue' | 'unknown';

const STATUS_STYLES: Record<CadenceStatus, string> = {
  'on-track': 'border-green-500/40 bg-green-500/10 text-green-300',
  'due-soon': 'border-yellow-500/40 bg-yellow-500/10 text-yellow-300',
  overdue: 'border-red-500/40 bg-red-500/10 text-red-300',
  unknown: 'border-greyscale-blue-400/40 bg-greyscale-blue-900/20 text-greyscale-blue-300',
};

const STATUS_LABEL: Record<CadenceStatus, string> = {
  'on-track': 'On track',
  'due-soon': 'Due soon',
  overdue: 'Overdue',
  unknown: 'No data yet',
};

function daysSince(dateStr: string | null): number | null {
  if (!dateStr) return null;
  const ms = Date.now() - new Date(dateStr).getTime();
  return Math.max(0, Math.floor(ms / (1000 * 60 * 60 * 24)));
}

function statusFor(days: number | null, targetDays: number): CadenceStatus {
  if (days == null) return 'unknown';
  const remaining = targetDays - days;
  if (remaining < 0) return 'overdue';
  if (remaining <= 7) return 'due-soon';
  return 'on-track';
}

function Tile({ label, lastDate, targetDays }: { label: string; lastDate: string | null; targetDays: number }) {
  const days = daysSince(lastDate);
  const status = statusFor(days, targetDays);

  return (
    <div className={cn('flex items-center gap-3 rounded-md border px-4 py-2', STATUS_STYLES[status])}>
      <div className="flex flex-col leading-tight">
        <span className="font-brockmann text-[11px] uppercase tracking-wide opacity-80">{label}</span>
        <span className="font-brockmann text-lg font-semibold">
          {days == null ? '—' : `${days} day${days === 1 ? '' : 's'}`}
        </span>
      </div>
      <span className="font-brockmann text-xs font-semibold uppercase tracking-wide">{STATUS_LABEL[status]}</span>
    </div>
  );
}

/** Target cadence: theme pages every 8 weeks, blog posts every 4 weeks (see content strategy notes). */
export function ContentCadenceTimers({
  lastThemeDate,
  lastBlogDate,
}: {
  lastThemeDate: string | null;
  lastBlogDate: string | null;
}) {
  return (
    <div className="flex flex-wrap gap-3" aria-label="Content publishing cadence">
      <Tile label="Since last theme" lastDate={lastThemeDate} targetDays={56} />
      <Tile label="Since last blog post" lastDate={lastBlogDate} targetDays={28} />
    </div>
  );
}

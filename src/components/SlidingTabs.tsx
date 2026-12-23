import { cn } from '@/lib/utils';

interface SlidingTabsProps<T extends string> {
  tabs: readonly (readonly [T, string])[];
  value: T;
  onChange: (key: T) => void;
  /** Names the group for screen readers ("League sections"). */
  ariaLabel: string;
  /** Each tab gets the id `${idPrefix}-${key}`. */
  idPrefix: string;
  className?: string;
}

/** On a tablet or desktop each segment is at least this wide, so two short labels do not look cramped. */
const MIN_SEGMENT_PX = 127;

/**
 * The segmented control from the phone app (Figma "View Change Buttons"): a dark track with a thin purple outline,
 * and one purple block that slides under the selected segment (220ms, gentle ease in-out). Same look as
 * `mobile/components/SlidingTabs.tsx`. Full width on a phone, as wide as its labels from tablet up.
 */
export function SlidingTabs<T extends string>({ tabs, value, onChange, ariaLabel, idPrefix, className }: SlidingTabsProps<T>) {
  const count = Math.max(1, tabs.length);
  const index = Math.max(0, tabs.findIndex(([key]) => key === value));

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn('relative grid w-full min-w-0 rounded-[9.5px] bg-[#0E0E0F] p-[2px] md:w-fit md:min-w-[var(--tabs-min)]', className)}
      style={
        {
          gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))`,
          '--tabs-min': `${count * MIN_SEGMENT_PX + 4}px`,
        } as React.CSSProperties
      }
    >
      {/* The purple block: one segment wide (the track minus its 2px padding on each side), moved by whole segments. */}
      <div
        aria-hidden
        className="pointer-events-none absolute bottom-[2px] left-[2px] top-[2px] rounded-[8px] bg-[#7142FF] transition-transform duration-[220ms] ease-in-out motion-reduce:transition-none"
        style={{ width: `calc((100% - 4px) / ${count})`, transform: `translateX(${index * 100}%)` }}
      />
      {tabs.map(([key, label]) => (
        <button
          key={key}
          id={`${idPrefix}-${key}`}
          type="button"
          role="tab"
          aria-selected={value === key}
          onClick={() => onChange(key)}
          className="relative z-10 min-w-0 rounded-[8px] border-0 bg-transparent px-6 py-3 text-center font-brockmann text-sm font-semibold leading-5 tracking-[0.28px] text-[#FCFFFF] shadow-none outline-none transition-colors focus-visible:ring-2 focus-visible:ring-[#907AFF] focus-visible:ring-offset-2 focus-visible:ring-offset-[#0E0E0F]"
        >
          {label}
        </button>
      ))}
      {/* The outline is its own overlay so no segment can cut its corners. */}
      <div aria-hidden className="pointer-events-none absolute inset-0 rounded-[9.5px] border border-solid border-[#5106C9]" />
    </div>
  );
}

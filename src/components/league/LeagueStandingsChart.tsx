import React, { useMemo } from 'react';
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, Legend, ReferenceLine,
} from 'recharts';
import type { LeagueDraftEntry, LeagueStanding } from '@/hooks/useLeagues';
import { getCleanActorName } from '@/lib/utils';
import { formatLeagueNumber, runningLeagueNumbers, type LeagueDraftResult } from '@/lib/leagueScore';

interface Props {
  standings: LeagueStanding[];
  completedDrafts: LeagueDraftEntry[];
  results: LeagueDraftResult[];
  specDraftData: Map<string, { name: string; photo_url: string | null }>;
}

const DRAFT_TYPE_LABELS: Record<string, string> = {
  classic: 'Classic',
  year: 'By Year',
  people: 'By Filmmaker',
  'spec-draft': 'Special Draft',
  filmography: 'By Filmography',
};

/** Base line colors by standings order (player 1–6). */
const BASE_PLAYER_COLORS = [
  '#7142FF', // purple
  '#42FFCD',
  '#42C6FF',
  '#41DA86',
  '#C841DA',
  '#425BFF',
] as const;

function tintHex(hex: string, amount: number): string {
  const n = hex.replace('#', '');
  const r = parseInt(n.slice(0, 2), 16);
  const g = parseInt(n.slice(2, 4), 16);
  const b = parseInt(n.slice(4, 6), 16);
  const mix = (channel: number) => Math.round(channel + (255 - channel) * amount);
  const clamp = (v: number) => Math.max(0, Math.min(255, v));
  return `#${clamp(mix(r)).toString(16).padStart(2, '0')}${clamp(mix(g)).toString(16).padStart(2, '0')}${clamp(mix(b)).toString(16).padStart(2, '0')}`;
}

/** Player 7+ reuse the same hue order with progressively lighter tints. */
function playerColor(index: number): string {
  const base = BASE_PLAYER_COLORS[index % BASE_PLAYER_COLORS.length];
  const cycle = Math.floor(index / BASE_PLAYER_COLORS.length);
  if (cycle === 0) return base;
  const tintAmount = Math.min(0.6, cycle * 0.18);
  return tintHex(base, tintAmount);
}

type ChartRow = {
  draftKey: string;
  themeLabel: string;
  dateLabel: string;
  sortTime: number;
  /** Each player's plus/minus in this one draft */
  draftNumber: Record<string, number>;
  [userId: string]: string | number | null | Record<string, number>;
};

type PlayerSeries = {
  userId: string;
  name: string;
  color: string;
};

function draftThemeLabel(
  entry: LeagueDraftEntry,
  specDraftData: Map<string, { name: string; photo_url: string | null }>,
): string {
  const d = entry.draft;
  const theme = d?.theme ?? entry.draft_type ?? '';
  if (theme === 'spec-draft') {
    const specId = d?.option ?? entry.theme ?? '';
    return specDraftData.get(specId)?.name ?? d?.option ?? 'Special draft';
  }
  if (theme === 'filmography' || theme === 'people') {
    const name = getCleanActorName(d?.option ?? entry.theme ?? '');
    return name || entry.theme?.trim() || 'Draft';
  }
  if (theme === 'year') {
    return d?.option?.trim() || entry.theme?.trim() || 'Draft';
  }
  if (d?.option?.trim()) return d.option.trim();
  if (entry.theme?.trim()) return entry.theme.trim();
  return DRAFT_TYPE_LABELS[theme] ?? 'Draft';
}

function draftCompletedAt(entry: LeagueDraftEntry): number {
  const iso = entry.draft?.updated_at ?? entry.draft?.created_at ?? entry.added_at;
  return new Date(iso).getTime();
}

function formatDraftDate(entry: LeagueDraftEntry): string {
  const iso = entry.draft?.updated_at ?? entry.draft?.created_at ?? entry.added_at;
  return new Date(iso).toLocaleDateString(undefined, {
    month: 'numeric',
    day: 'numeric',
    year: 'numeric',
  });
}

const CustomXAxisTick = ({ x, y, payload, rows }: {
  x?: number;
  y?: number;
  payload?: { value: string };
  rows: ChartRow[];
}) => {
  if (x == null || y == null || !payload?.value || payload.value === '__start__') return null;
  const row = rows.find(r => r.draftKey === payload.value);
  if (!row?.themeLabel) return null;

  return (
    <g transform={`translate(${x},${y})`}>
      <text
        textAnchor="middle"
        fill="#FCFFFF"
        fontSize={11}
        fontFamily="Brockmann, sans-serif"
        dy={14}
      >
        {row.themeLabel.length > 16 ? `${row.themeLabel.slice(0, 15)}…` : row.themeLabel}
      </text>
      <text
        textAnchor="middle"
        fill="#BDC3C2"
        fontSize={10}
        fontFamily="Brockmann, sans-serif"
        dy={28}
      >
        {row.dateLabel}
      </text>
    </g>
  );
};

/** The axis runs the same distance above and below zero (zero is par), on a round number. */
function niceYAxisMax(largest: number): number {
  const padded = largest * 1.15;
  if (padded <= 2) return 2;
  if (padded <= 5) return 5;
  if (padded <= 10) return 10;
  if (padded <= 20) return 20;
  return Math.ceil(padded / 10) * 10;
}

const CustomYAxisTick = ({ x, y, payload }: {
  x?: number;
  y?: number;
  payload?: { value: number };
}) => {
  if (x == null || y == null || payload?.value == null) return null;
  const value = payload.value;
  return (
    <text
      x={x}
      y={y}
      dy={4}
      textAnchor="end"
      fill="#9e9ca3"
      fontSize={11}
      fontFamily="Brockmann, sans-serif"
    >
      {value > 0 ? `+${value}` : value < 0 ? `−${Math.abs(value)}` : '0'}
    </text>
  );
};

const ChartTooltip = ({
  active,
  payload,
  label,
  rows,
  players,
}: {
  active?: boolean;
  payload?: Array<{ dataKey: string; value: number; color: string }>;
  label?: string;
  rows: ChartRow[];
  players: PlayerSeries[];
}) => {
  if (!active || !payload?.length || !label || label === '__start__') return null;
  const row = rows.find(r => r.draftKey === label);
  if (!row?.themeLabel) return null;

  return (
    <div className="rounded-md border border-[#49474B] bg-[#1D1D1F] px-3 py-2 shadow-md text-sm font-brockmann max-w-xs">
      <p className="m-0 font-semibold text-greyscale-blue-100">{row.themeLabel}</p>
      <p className="m-0 mb-2 text-xs text-greyscale-blue-400">{row.dateLabel}</p>
      <ul className="m-0 list-none space-y-1 p-0">
        {players.filter(player => row[player.userId] != null).map(player => {
          const inDraft = row.draftNumber[player.userId];
          return (
            <li key={player.userId} className="flex items-center justify-between gap-4 text-greyscale-blue-200">
              <span className="flex items-center gap-2 min-w-0">
                <span
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: player.color }}
                  aria-hidden
                />
                <span className="truncate">{player.name}</span>
              </span>
              <span className="shrink-0 tabular-nums text-greyscale-blue-100">
                {formatLeagueNumber(Number(row[player.userId]))}
                <span className="pl-2 text-greyscale-blue-400">
                  {inDraft != null ? `${formatLeagueNumber(inDraft)} here` : 'sat out'}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
};

const LeagueStandingsChart: React.FC<Props> = ({
  standings,
  completedDrafts,
  results,
  specDraftData,
}) => {
  const { chartRows, players, yAxisMax } = useMemo(() => {
    const playerSeries: PlayerSeries[] = standings.map((s, index) => ({
      userId: s.user_id,
      name: s.display_name ?? 'Unknown',
      color: playerColor(index),
    }));

    const sortedDrafts = [...completedDrafts]
      .filter(d => d.draft_id && d.draft?.is_complete)
      .sort((a, b) => draftCompletedAt(a) - draftCompletedAt(b));
    const entryByDraft = new Map(sortedDrafts.map(d => [d.draft_id as string, d]));

    // Each point is a player's standing after that draft: the average of their numbers so far, as the standings work it out.
    const rows: ChartRow[] = runningLeagueNumbers(sortedDrafts.map(d => d.draft_id as string), results).map(step => {
      const entry = entryByDraft.get(step.draftId)!;
      const row: ChartRow = {
        draftKey: entry.id,
        themeLabel: draftThemeLabel(entry, specDraftData),
        dateLabel: formatDraftDate(entry),
        sortTime: draftCompletedAt(entry),
        draftNumber: step.draftNumber,
      };
      for (const player of playerSeries) {
        row[player.userId] = step.running[player.userId] ?? null;
      }
      return row;
    });

    const largest = rows.reduce((max, row) => playerSeries.reduce(
      (inner, player) => Math.max(inner, Math.abs(Number(row[player.userId] ?? 0))),
      max,
    ), 0);

    // A member with no scored draft has no line, so they are left out of the legend too (colours stay by standings place).
    const drawn = playerSeries.filter(player => rows.some(row => row[player.userId] != null));
    return { chartRows: rows, players: drawn, yAxisMax: niceYAxisMax(largest) };
  }, [standings, completedDrafts, results, specDraftData]);

  if (!standings.length || chartRows.length === 0) return null;

  const xAxisTicks = chartRows
    .filter(row => row.themeLabel)
    .map(row => row.draftKey);

  const yAxisTicks = [-yAxisMax, -yAxisMax / 2, 0, yAxisMax / 2, yAxisMax];

  return (
    <div className="w-full overflow-visible border-t border-white/10 pt-6">
      <p className="m-0 mb-2 text-[11px] font-medium text-[#9e9ca3] font-brockmann">Standing after each draft</p>
      <ResponsiveContainer width="100%" height={300}>
        <LineChart
          data={chartRows}
          margin={{ top: 8, right: 32, bottom: 8, left: 4 }}
        >
          <CartesianGrid stroke="rgba(255,255,255,0.06)" />
          <ReferenceLine y={0} stroke="rgba(255,255,255,0.35)" />
          <XAxis
            dataKey="draftKey"
            ticks={xAxisTicks}
            tick={(props) => <CustomXAxisTick {...props} rows={chartRows} />}
            axisLine={false}
            tickLine={false}
            interval={0}
            height={64}
            padding={{ left: 28, right: 28 }}
          />
          <YAxis
            domain={[-yAxisMax, yAxisMax]}
            ticks={yAxisTicks}
            tick={<CustomYAxisTick />}
            axisLine={false}
            tickLine={false}
            width={40}
          />
        <Tooltip
          content={(
            <ChartTooltip
              rows={chartRows}
              players={players}
            />
          )}
          cursor={{ stroke: 'rgba(255,255,255,0.12)', strokeWidth: 1 }}
        />
        <Legend
          verticalAlign="top"
          align="right"
          iconType="circle"
          iconSize={8}
          wrapperStyle={{
            paddingBottom: 12,
            fontFamily: 'Brockmann, sans-serif',
            fontSize: 12,
            color: '#BDC3C2',
          }}
        />
        {players.map(player => (
          <Line
            key={player.userId}
            type="monotone"
            dataKey={player.userId}
            name={player.name}
            stroke={player.color}
            strokeWidth={2}
            dot={{ r: 4, fill: player.color, stroke: 'rgba(0,0,0,0.25)', strokeWidth: 1 }}
            activeDot={{ r: 6, strokeWidth: 2 }}
            connectNulls
            isAnimationActive={false}
          />
        ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
};

export default LeagueStandingsChart;

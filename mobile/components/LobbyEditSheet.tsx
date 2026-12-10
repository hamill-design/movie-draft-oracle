import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { format } from "date-fns";
import { fetchCategoryOptions, type CategoryOption, type SetupTheme } from "../lib/draftSetup";
import { TABLE_CLOCK_OPTIONS } from "../lib/publicPlay";
import { colors } from "../lib/theme";
import { CategoryChecklist, sortCategories, useCategoryCounts } from "./CategoryChecklist";
import { dayOptions, timeOptions } from "./OpenGameSettingsPanel";
import { SelectSheet } from "./SelectSheet";
import { Text } from "./ui";

// The host's "Edit" sheet in the lobby (website: src/components/draft-board/LobbySettingsDialog.tsx).
// A setting is only offered when it can be changed for this kind of draft.

export interface LobbySettings {
  /** null = not offered (private drafts have no fixed number of seats). */
  seats: number | null;
  /** Seconds per pick; null = no clock. */
  clock: number | null;
  /** null = not offered (private drafts are never rated). */
  rated: boolean | null;
  categories: string[];
}

export interface LobbySettingsChange {
  seats?: number;
  clock?: number | null;
  rated?: boolean;
  categories?: string[];
  /** New start time, or null to clear it. Only present when the host changed it. */
  scheduledStartAt?: string | null;
}

interface Props {
  visible: boolean;
  onClose: () => void;
  settings: LobbySettings;
  /** The fewest seats allowed: the people already at the table. */
  seatMin?: number;
  allowClock: boolean;
  /** Public games always have a clock. */
  allowNoClock: boolean;
  theme: string;
  option: string;
  /** People at the table: how many movies each category needs. */
  playerCount: number;
  allowSchedule?: boolean;
  scheduledStartAt?: string | null;
  /** Throw (with a message) to keep the sheet open and show it. */
  onSave: (change: LobbySettingsChange) => Promise<void>;
}

function Section({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <View style={{ gap: 6 }}>
      <Text className="font-brockmann-medium" style={{ fontSize: 14, lineHeight: 20 }}>
        {label}
      </Text>
      {children}
      {!!hint && (
        <Text className="text-greyscale-blue-300" style={{ fontSize: 12, lineHeight: 16 }}>
          {hint}
        </Text>
      )}
    </View>
  );
}

const splitStart = (iso: string | null | undefined) => {
  if (!iso) return { day: "", time: "19:00" };
  const at = new Date(iso);
  return { day: format(at, "yyyy-MM-dd"), time: format(at, "HH:mm") };
};

/** Mounted only while open, so it always starts from what the draft has now. */
function SheetBody({ onClose, settings, seatMin = 2, allowClock, allowNoClock, theme, option, playerCount, allowSchedule, scheduledStartAt, onSave }: Props) {
  const insets = useSafeAreaInsets();
  const initialStart = useMemo(() => splitStart(scheduledStartAt), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [initial] = useState(settings);
  const [seats, setSeats] = useState(settings.seats);
  const [clock, setClock] = useState(settings.clock);
  const [rated, setRated] = useState(settings.rated);
  const [selected, setSelected] = useState(() => new Set(settings.categories));
  const [day, setDay] = useState(initialStart.day);
  const [time, setTime] = useState(initialStart.time);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // A special draft keeps its own categories.
  const editCategories = theme !== "spec-draft";
  const [options, setOptions] = useState<CategoryOption[]>([]);
  const [loadFailed, setLoadFailed] = useState(false);
  useEffect(() => {
    if (!editCategories) return;
    let cancelled = false;
    fetchCategoryOptions(theme as SetupTheme, option)
      .then((found) => {
        if (cancelled) return;
        const known = new Set(found.map((c) => c.name));
        const extra = initial.categories.filter((n) => !known.has(n)).map((name) => ({ name, count: null, alwaysOk: true }));
        setOptions([...found, ...extra]);
      })
      .catch(() => !cancelled && setLoadFailed(true));
    return () => {
      cancelled = true;
    };
  }, [editCategories, theme, option, initial]);

  const sorted = useMemo(() => sortCategories(options, theme as SetupTheme), [options, theme]);
  const counts = useCategoryCounts(options.length ? (theme as SetupTheme) : null, option, options, seats ?? playerCount);
  const toggle = (c: CategoryOption) =>
    setSelected((cur) => {
      const next = new Set(cur);
      if (!next.delete(c.name)) next.add(c.name);
      return next;
    });

  const clockOptions = [
    ...(allowNoClock ? [{ value: "", label: "No clock" }] : []),
    ...TABLE_CLOCK_OPTIONS.map((o) => ({ value: String(o.seconds), label: o.label, tag: o.speed })),
  ];
  const times = day ? timeOptions(day) : [];
  // A time set on the website needn't be on the half hour.
  const timeChoices = day === initialStart.day && day && !times.some((t) => t.value === initialStart.time)
    ? [{ value: initialStart.time, label: format(new Date(scheduledStartAt!), "h:mm a") }, ...times]
    : times;
  const days = dayOptions();
  const dayChoices = initialStart.day && !days.some((d) => d.value === initialStart.day)
    ? [...days, { value: initialStart.day, label: format(new Date(scheduledStartAt!), "EEE, MMM d") }]
    : days;
  const chooseDay = (next: string) => {
    setDay(next);
    const valid = next ? timeOptions(next) : [];
    if (next && !valid.some((t) => t.value === time)) setTime(valid[0]?.value ?? time);
  };

  const save = async () => {
    const change: LobbySettingsChange = {};
    if (seats != null && seats !== initial.seats) change.seats = seats;
    if (allowClock && clock !== initial.clock) change.clock = clock;
    if (rated != null && rated !== initial.rated) change.rated = rated;
    if (editCategories && options.length) {
      if (selected.size === 0) return setProblem("Pick at least one category.");
      const changed = selected.size !== initial.categories.length || initial.categories.some((c) => !selected.has(c));
      if (changed) {
        // The draft's order is kept, new ones follow, and Wild Card always goes last.
        const ordered = [
          ...initial.categories.filter((c) => selected.has(c)),
          ...sorted.map((c) => c.name).filter((n) => selected.has(n) && !initial.categories.includes(n)),
        ];
        change.categories = [...ordered.filter((c) => c !== "Wild Card"), ...ordered.filter((c) => c === "Wild Card")];
      }
    }
    if (allowSchedule && (day !== initialStart.day || (day && time !== initialStart.time))) {
      if (day) {
        const [y, m, d] = day.split("-").map(Number);
        const [hh, mm] = time.split(":").map(Number);
        const at = new Date(y, m - 1, d, hh, mm);
        if (at.getTime() <= Date.now()) return setProblem("Pick a start time in the future.");
        change.scheduledStartAt = at.toISOString();
      } else change.scheduledStartAt = null;
    }
    if (Object.keys(change).length === 0) return onClose();
    setSaving(true);
    setProblem(null);
    try {
      await onSave(change);
      onClose();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : "Please try again.");
      setSaving(false);
    }
  };

  const seatOptions = Array.from({ length: Math.max(0, 6 - seatMin + 1) }, (_, i) => ({ value: String(seatMin + i), label: `${seatMin + i} players` }));

  return (
    <View style={{ flex: 1, justifyContent: "flex-end", backgroundColor: "rgba(0,0,0,0.6)" }}>
      <Pressable style={{ flex: 1, minHeight: insets.top + 24 }} onPress={onClose} accessibilityLabel="Close" />
      <View style={{ maxHeight: "88%", backgroundColor: colors.sectionContainer, borderTopLeftRadius: 12, borderTopRightRadius: 12, paddingBottom: insets.bottom + 12 }}>
        <View style={{ gap: 2, paddingHorizontal: 24, paddingTop: 20, paddingBottom: 12 }}>
          <Text className="font-brockmann-semibold" style={{ fontSize: 18, lineHeight: 24 }}>
            Draft settings
          </Text>
          <Text className="text-greyscale-blue-300" style={{ fontSize: 12, lineHeight: 16 }}>
            Everyone sees the changes. They can be made until the draft starts.
          </Text>
        </View>

        <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 20, paddingHorizontal: 24, paddingBottom: 16 }}>
          {seats != null && (
            <Section label="Seats" hint="Seats nobody takes are filled with bots when you start.">
              <SelectSheet title="Seats" value={String(seats)} options={seatOptions} onChange={(v) => setSeats(Number(v))} />
            </Section>
          )}

          {allowClock && (
            <Section label="Pick clock">
              <SelectSheet title="Pick clock" value={clock == null ? "" : String(clock)} options={clockOptions} onChange={(v) => setClock(v ? Number(v) : null)} />
            </Section>
          )}

          {rated != null && (
            <Section label="Game" hint="Rated games count toward the leaderboard when 2 or more people play.">
              <View className="flex-row" style={{ gap: 8 }}>
                {[
                  { value: false, text: "Casual" },
                  { value: true, text: "Rated" },
                ].map((o) => (
                  <Pressable
                    key={o.text}
                    onPress={() => setRated(o.value)}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: rated === o.value }}
                    className="flex-1 items-center justify-center active:opacity-80"
                    style={{
                      height: 40,
                      borderRadius: 2,
                      borderWidth: 1,
                      borderColor: rated === o.value ? colors.brand : colors.itemStroke,
                      backgroundColor: rated === o.value ? colors.brand : "transparent",
                    }}
                  >
                    <Text className="font-brockmann-semibold" style={{ fontSize: 14, lineHeight: 20 }}>
                      {o.text}
                    </Text>
                  </Pressable>
                ))}
              </View>
            </Section>
          )}

          {allowSchedule && (
            <Section label="Start time" hint="Players are told when it changes. You still press Start yourself.">
              <SelectSheet title="Start day" value={day} options={dayChoices} onChange={chooseDay} />
              {!!day && <SelectSheet title="Start time" value={time} options={timeChoices} onChange={setTime} />}
            </Section>
          )}

          {editCategories && (
            <Section label="Categories">
              {loadFailed ? (
                <Text className="text-greyscale-blue-300" style={{ fontSize: 12, lineHeight: 16 }}>
                  Couldn't load the categories. Close this and try again.
                </Text>
              ) : options.length === 0 ? (
                <ActivityIndicator color={colors.brand} />
              ) : (
                <CategoryChecklist
                  categories={sorted}
                  selected={selected}
                  onToggle={toggle}
                  playerCount={seats ?? playerCount}
                  showCounts={theme !== "year"}
                  countFor={counts.countFor}
                  isEstimate={counts.isEstimate}
                  disabledReason={counts.disabledReason}
                />
              )}
            </Section>
          )}
        </ScrollView>

        {!!problem && (
          <Text style={{ color: "#FF6C6C", fontSize: 12, lineHeight: 16, paddingHorizontal: 24, paddingBottom: 8 }}>{problem}</Text>
        )}
        <View className="flex-row justify-end" style={{ gap: 8, paddingHorizontal: 24, paddingTop: 8 }}>
          <Pressable
            onPress={onClose}
            accessibilityRole="button"
            className="items-center justify-center active:opacity-70"
            style={{ borderRadius: 2, borderWidth: 1, borderColor: colors.buttonStroke, paddingHorizontal: 18, paddingVertical: 8 }}
          >
            <Text className="font-brockmann-semibold" style={{ fontSize: 14, lineHeight: 20 }}>
              Cancel
            </Text>
          </Pressable>
          <Pressable
            onPress={() => void save()}
            disabled={saving}
            accessibilityRole="button"
            className="items-center justify-center active:opacity-80"
            style={{ borderRadius: 2, backgroundColor: colors.brand, paddingHorizontal: 24, paddingVertical: 8, opacity: saving ? 0.6 : 1 }}
          >
            <Text className="font-brockmann-semibold" style={{ fontSize: 14, lineHeight: 20 }}>
              {saving ? "Saving..." : "Save"}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

export function LobbyEditSheet(props: Props) {
  return (
    <Modal visible={props.visible} transparent animationType="slide" onRequestClose={props.onClose}>
      {props.visible && <SheetBody {...props} />}
    </Modal>
  );
}

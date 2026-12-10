import { useState } from "react";
import { Pressable, Switch, TextInput, View } from "react-native";
import { addDays, format } from "date-fns";
import type { OpenGameSettings, OpenGameSetup } from "../hooks/useOpenGameSetup";
import { setPublicName, TABLE_CLOCK_OPTIONS } from "../lib/publicPlay";
import { colors } from "../lib/theme";
import { SelectSheet, type SelectOption } from "./SelectSheet";
import { Text, singleLineInputStyle } from "./ui";

// Seats, pick clock, rated and start time for a public game (website: src/components/play/OpenGameChoice.tsx).

const SEAT_OPTIONS = [2, 3, 4, 5, 6].map((n) => ({ value: String(n), label: `${n} players` }));
const CLOCK_OPTIONS = TABLE_CLOCK_OPTIONS.map((o) => ({ value: String(o.seconds), label: o.label, tag: o.speed }));

/** Half-hour start times on a day; today only offers times at least 5 minutes from now. */
export function timeOptions(day: string): SelectOption[] {
  const [y, m, d] = day.split("-").map(Number);
  const earliest = Date.now() + 5 * 60000;
  const out: SelectOption[] = [];
  for (let i = 0; i < 48; i++) {
    const at = new Date(y, m - 1, d, Math.floor(i / 2), (i % 2) * 30);
    if (at.getTime() >= earliest) out.push({ value: format(at, "HH:mm"), label: format(at, "h:mm a") });
  }
  return out;
}

/** "When I press Start", then the next 30 days (the server's limit). */
export function dayOptions(): SelectOption[] {
  const today = new Date();
  const days: SelectOption[] = [];
  for (let i = 0; i < 30; i++) {
    const at = addDays(today, i);
    const value = format(at, "yyyy-MM-dd");
    if (i === 0 && timeOptions(value).length === 0) continue;
    days.push({ value, label: i === 0 ? "Today" : i === 1 ? "Tomorrow" : format(at, "EEE, MMM d") });
  }
  return [{ value: "", label: "When I press Start" }, ...days];
}

function Field({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  return (
    <View style={{ gap: 6 }}>
      <Text className="font-brockmann-medium" style={{ fontSize: 14, lineHeight: 20 }}>
        {label}
      </Text>
      {children}
      <Text className="text-greyscale-blue-300" style={{ fontSize: 12, lineHeight: 16 }}>
        {hint}
      </Text>
    </View>
  );
}

/** Only shown when the name in their settings can't be used as a public player name. */
function PublicNameField({ reason, onSaved }: { reason: string | null; onSaved: () => void }) {
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canSave = !saving && name.trim().length >= 3;

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setError(null);
    try {
      await setPublicName(name);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save that name.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Field
      label="Choose your player name"
      hint="Other players see this name. It is never your email. 3 to 20 characters: letters, numbers, spaces, dots, dashes or underscores."
    >
      {!!reason && <Text style={{ color: colors.gold, fontSize: 12, lineHeight: 16 }}>{reason}</Text>}
      <View className="flex-row items-stretch" style={{ gap: 8 }}>
        <View className="flex-1" style={{ paddingHorizontal: 16, paddingVertical: 12, borderWidth: 1, borderColor: colors.textGrey, borderRadius: 2 }}>
          <TextInput
            value={name}
            onChangeText={setName}
            onSubmitEditing={save}
            maxLength={20}
            autoCorrect={false}
            placeholder="e.g. Film Fan 99"
            placeholderTextColor={colors.textGrey}
            style={singleLineInputStyle({ fontFamily: "Brockmann-Medium", fontSize: 12, lineHeight: 20, color: colors.textPrimary, padding: 0 })}
          />
        </View>
        <Pressable
          onPress={save}
          disabled={!canSave}
          className="items-center justify-center active:opacity-80"
          style={{ backgroundColor: colors.brand, borderRadius: 2, paddingHorizontal: 8, opacity: canSave ? 1 : 0.5 }}
        >
          <Text className="font-brockmann-medium" style={{ fontSize: 12, lineHeight: 20 }}>
            {saving ? "Saving..." : "Save name"}
          </Text>
        </Pressable>
      </View>
      {!!error && <Text style={{ color: "#FF6C6C", fontSize: 12, lineHeight: 16 }}>{error}</Text>}
    </Field>
  );
}

export function OpenGameSettingsPanel({ setup }: { setup: OpenGameSetup }) {
  const { settings, setSettings } = setup;
  const set = (patch: Partial<OpenGameSettings>) => setSettings((s) => ({ ...s, ...patch }));
  const times = settings.startDay ? timeOptions(settings.startDay) : [];

  // Keep the time valid when the day changes (today's earlier times are gone).
  const chooseDay = (startDay: string) => {
    const valid = startDay ? timeOptions(startDay) : [];
    const keep = !startDay || valid.some((t) => t.value === settings.startTime);
    set({ startDay, startTime: keep ? settings.startTime : (valid[0]?.value ?? settings.startTime) });
  };

  return (
    <View style={{ gap: 20, padding: 16, borderRadius: 6, backgroundColor: colors.uiPrimary, borderWidth: 1, borderColor: colors.itemStroke }}>
      {setup.hasName === false && <PublicNameField reason={setup.nameReason} onSaved={setup.onNameSaved} />}

      <Field label="Seats" hint="Empty seats can be filled with bots when you start.">
        <SelectSheet title="Seats" value={String(settings.seats)} options={SEAT_OPTIONS} onChange={(v) => set({ seats: Number(v) })} />
      </Field>

      <Field label="Time per pick" hint="If someone runs out of time the game picks for them. Locked once the game opens.">
        <SelectSheet title="Time per pick" value={String(settings.clock)} options={CLOCK_OPTIONS} onChange={(v) => set({ clock: Number(v) })} />
      </Field>

      <View className="flex-row items-center" style={{ gap: 16 }}>
        <View className="flex-1" style={{ gap: 2 }}>
          <Text className="font-brockmann-medium" style={{ fontSize: 14, lineHeight: 20 }}>
            Rated game
          </Text>
          <Text className="text-greyscale-blue-300" style={{ fontSize: 12, lineHeight: 16 }}>
            Counts toward the leaderboard when 2 or more real players take part.
          </Text>
        </View>
        <Switch
          accessibilityLabel="Rated game"
          value={settings.rated}
          onValueChange={(rated) => set({ rated })}
          trackColor={{ false: colors.itemStroke, true: colors.brand }}
          thumbColor={colors.textPrimary}
        />
      </View>

      <Field label="Start time (optional)" hint="Players are reminded before it starts. You still press Start yourself.">
        <SelectSheet title="Start day" value={settings.startDay} options={dayOptions()} onChange={chooseDay} />
        {!!settings.startDay && <SelectSheet title="Start time" value={settings.startTime} options={times} onChange={(startTime) => set({ startTime })} />}
      </Field>
    </View>
  );
}

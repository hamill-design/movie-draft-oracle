import { useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { Check, MoreVertical, Pencil } from "lucide-react-native";
import { isParticipantOnline, type DraftParticipant, type DraftRoom } from "../hooks/useDraftRoom";
import { categoryLabel } from "../lib/draftBoard";
import { describeClockShort } from "../lib/publicPlay";
import { supabase } from "../lib/supabase";
import { colors } from "../lib/theme";
import { FigmaCopy, FigmaOnlineDot, FigmaParticipants, FigmaPlus } from "./figmaIcons";
import { ParticipantAvatar } from "./ParticipantAvatar";
import { DraftImage } from "./PublicDraftCard";
import { LobbyEditSheet, type LobbySettingsChange } from "./LobbyEditSheet";
import { SlidingTabs } from "./SlidingTabs";
import { Text } from "./ui";

// The waiting room before a draft starts (Figma "draft/lobby"): title, join code, start block, then
// Draft Details / Participants tabs. LobbyView draws it for both private drafts (below) and public games
// (PublicLobby.tsx).

const MAX_SEATS = 6; // the website's MAX_PRIVATE_SEATS

type Tab = "details" | "participants";

export interface LobbyPlayer {
  key: string;
  name: string;
  subtitle?: string | null;
  avatarUrl?: string | null;
  online: boolean;
  isHost: boolean;
  /** "Ready" / "Not ready" on a live public game. */
  ready?: string;
  /** Opens remove / report / block for another player. */
  onMore?: () => void;
}

export interface LobbyAction {
  label: string;
  onPress: () => void;
  busy?: boolean;
}

/** The draft's pick clock: seconds (null = none), and whether the server has one to offer. */
function usePickClock(draftId: string, participantId: string | undefined) {
  const [clock, setClock] = useState<{ seconds: number | null; available: boolean }>({ seconds: null, available: false });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!participantId) return;
    let cancelled = false;
    supabase.rpc("get_draft_clock", { p_draft_id: draftId, p_participant_id: participantId }).then(({ data, error }) => {
      if (cancelled || error) return;
      const found = data as { referee_enabled?: boolean; pick_clock_seconds?: number | null } | null;
      setClock({ seconds: found?.referee_enabled ? (found.pick_clock_seconds ?? null) : null, available: !!found });
    });
    return () => {
      cancelled = true;
    };
  }, [draftId, participantId, version]);
  return { ...clock, refresh: () => setVersion((v) => v + 1) };
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <View className="flex-row items-center justify-between" style={{ gap: 12 }}>
      <Text className="text-greyscale-blue-300" style={{ fontSize: 12, lineHeight: 20 }}>
        {label}
      </Text>
      <Text numberOfLines={1} className="shrink text-right font-brockmann-medium" style={{ fontSize: 12, lineHeight: 20 }}>
        {value}
      </Text>
    </View>
  );
}

function Chip({ label, light }: { label: string; light: boolean }) {
  return (
    <View
      style={{
        paddingHorizontal: 12,
        paddingVertical: 4,
        borderRadius: 999,
        borderWidth: 0.5,
        borderColor: light ? colors.purple800 : colors.itemStroke,
        backgroundColor: light ? "#F8F7FF" : "transparent",
      }}
    >
      <Text className="font-brockmann-semibold" style={{ fontSize: 10, lineHeight: 14, color: light ? colors.ink : colors.textGrey }}>
        {label}
      </Text>
    </View>
  );
}

function PlayerCard({ p }: { p: LobbyPlayer }) {
  return (
    <View
      className="flex-row items-start"
      style={{ gap: 12, padding: 12, borderRadius: 2, borderWidth: 0.5, borderColor: colors.itemStroke, backgroundColor: colors.uiPrimary }}
    >
      <View>
        <ParticipantAvatar name={p.name} avatarUrl={p.avatarUrl} size={48} />
        {p.online && (
          <View style={{ position: "absolute", right: 0, bottom: 0 }}>
            <FigmaOnlineDot />
          </View>
        )}
      </View>
      <View className="flex-1 justify-center self-stretch" style={{ gap: 4, paddingBottom: 2 }}>
        <Text numberOfLines={1} className="font-brockmann-semibold" style={{ fontSize: 14, lineHeight: 20, letterSpacing: 0.28 }}>
          {p.name}
        </Text>
        {!!p.subtitle && (
          <Text numberOfLines={1} className="text-greyscale-blue-300" style={{ fontSize: 10, lineHeight: 14, letterSpacing: 0.3 }}>
            {p.subtitle}
          </Text>
        )}
      </View>
      {!!p.ready && <Chip label={p.ready} light={false} />}
      {p.isHost && <Chip label="Host" light />}
      {p.onMore && (
        <Pressable onPress={p.onMore} hitSlop={8} accessibilityLabel={`Options for ${p.name}`} style={{ paddingHorizontal: 4 }}>
          <MoreVertical size={16} color={colors.textGrey} />
        </Pressable>
      )}
    </View>
  );
}

function OpenSeat({ onPress }: { onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" className="flex-row items-center active:opacity-70" style={{ gap: 12, padding: 12 }}>
      <View
        className="items-center justify-center"
        style={{ width: 48, height: 48, borderRadius: 24, borderWidth: 2, borderStyle: "dashed", borderColor: colors.textGrey }}
      >
        <FigmaPlus />
      </View>
      <Text className="font-brockmann-semibold text-greyscale-blue-300" style={{ fontSize: 14, lineHeight: 20, letterSpacing: 0.28 }}>
        Invite Player
      </Text>
    </Pressable>
  );
}

export function LobbyView({
  draft,
  title,
  inviteCode,
  copied,
  onCopy,
  heading,
  body,
  start,
  extra,
  startError,
  rows,
  categories,
  footnote,
  onEdit,
  players,
  seats,
  openSeats,
  onOpenSeat,
  bottom,
}: {
  draft: DraftRoom;
  title: string;
  inviteCode: string | null;
  copied: boolean;
  onCopy: () => void;
  heading: string;
  body: string;
  /** The gold button (Start Draft, Ready, I'm here). */
  start?: LobbyAction | null;
  /** A quieter button under it (Not Ready). */
  extra?: LobbyAction | null;
  startError?: string | null;
  rows: { label: string; value: string }[];
  /** Everything the players will draft, listed under the rows. */
  categories: string[];
  footnote?: ReactNode;
  /** The host's Edit button on Draft Details. */
  onEdit?: () => void;
  players: LobbyPlayer[];
  seats: number;
  openSeats: number;
  onOpenSeat: () => void;
  /** Cancel Draft / Leave Game, at the very bottom. */
  bottom?: LobbyAction | null;
}) {
  const [tab, setTab] = useState<Tab>("details");
  const outline = (a: LobbyAction) => (
    <Pressable
      onPress={a.onPress}
      disabled={a.busy}
      accessibilityRole="button"
      className="items-center justify-center self-center active:opacity-70"
      style={{ borderRadius: 2, borderWidth: 1, borderColor: colors.buttonStroke, paddingHorizontal: 18, paddingVertical: 8, opacity: a.busy ? 0.6 : 1 }}
    >
      <Text className="font-brockmann-semibold" style={{ fontSize: 14, lineHeight: 20, letterSpacing: 0.28 }}>
        {a.label}
      </Text>
    </Pressable>
  );

  return (
    <View style={{ gap: 24 }}>
      {/* Draft title */}
      <View className="flex-row items-center" style={{ gap: 16, padding: 8 }}>
        <DraftImage game={draft} size={64} radius={12} />
        <View className="flex-1 justify-center" style={{ gap: 4 }}>
          <Text className="font-brockmann-bold" style={{ fontSize: 20, lineHeight: 26, letterSpacing: 0.8, color: "#A496FF" }}>
            DRAFT LOBBY
          </Text>
          <Text className="font-chaney uppercase" style={{ fontSize: 28, lineHeight: 30 }}>
            {title}
          </Text>
        </View>
      </View>

      {/* Join code */}
      {!!inviteCode && (
        <View className="flex-row flex-wrap items-center justify-between" style={{ padding: 8, rowGap: 16 }}>
          <Text className="font-brockmann-semibold" style={{ minWidth: 120, fontSize: 18, lineHeight: 24 }}>
            Join Code
          </Text>
          <View className="flex-row items-center" style={{ gap: 8 }}>
            <View style={{ paddingHorizontal: 14, paddingVertical: 4, borderRadius: 999, borderWidth: 1, borderColor: colors.textPrimary, backgroundColor: colors.uiPrimary }}>
              <Text selectable style={{ fontSize: 18, lineHeight: 28, letterSpacing: 1.08 }}>
                {inviteCode}
              </Text>
            </View>
            <Pressable onPress={onCopy} accessibilityLabel="Copy join code" hitSlop={8} className="items-center justify-center active:opacity-70" style={{ padding: 8, borderRadius: 2 }}>
              {copied ? <Check size={16} color={colors.textPrimary} /> : <FigmaCopy />}
            </Pressable>
          </View>
        </View>
      )}

      {/* Start block */}
      <View className="items-center" style={{ gap: 12, padding: 8 }}>
        <View className="self-stretch" style={{ gap: 8 }}>
          <Text className="text-center font-brockmann-medium" style={{ fontSize: 20, lineHeight: 24 }}>
            {heading}
          </Text>
          <Text className="text-center text-greyscale-blue-300" style={{ fontSize: 12, lineHeight: 20 }}>
            {body}
          </Text>
        </View>
        {start && (
          <Pressable
            onPress={start.onPress}
            disabled={start.busy}
            accessibilityRole="button"
            className="items-center justify-center active:opacity-80"
            style={{ borderRadius: 2, backgroundColor: colors.gold, paddingHorizontal: 18, paddingVertical: 8, opacity: start.busy ? 0.7 : 1 }}
          >
            {start.busy ? (
              <ActivityIndicator color={colors.goldText} />
            ) : (
              <Text className="font-brockmann-semibold" style={{ color: colors.goldText, fontSize: 14, lineHeight: 20, letterSpacing: 0.28 }}>
                {start.label}
              </Text>
            )}
          </Pressable>
        )}
        {extra && outline(extra)}
        {!!startError && <Text className="text-center text-sm text-[#FF6C6C]">{startError}</Text>}
      </View>

      <View style={{ gap: 16 }}>
        <SlidingTabs
          tabs={[
            ["details", "Draft Details"],
            ["participants", "Participants"],
          ] as const}
          value={tab}
          onChange={setTab}
          fontSize={14}
          lineHeight={20}
          letterSpacing={0.28}
        />

        {tab === "details" ? (
          <View style={{ gap: 12, padding: 8 }}>
            {onEdit && (
              <View className="flex-row items-center justify-between" style={{ gap: 12 }}>
                <Text className="font-brockmann-semibold" style={{ fontSize: 18, lineHeight: 24 }}>
                  Settings
                </Text>
                <Pressable
                  onPress={onEdit}
                  accessibilityRole="button"
                  accessibilityLabel="Edit settings"
                  hitSlop={8}
                  className="flex-row items-center active:opacity-70"
                  style={{ gap: 8, borderRadius: 2, borderWidth: 1, borderColor: colors.buttonStroke, paddingHorizontal: 14, paddingVertical: 4 }}
                >
                  <Pencil size={14} color={colors.textPrimary} />
                  <Text className="font-brockmann-semibold" style={{ fontSize: 12, lineHeight: 20 }}>
                    Edit
                  </Text>
                </Pressable>
              </View>
            )}
            {rows.map((r) => (
              <DetailRow key={r.label} label={r.label} value={r.value} />
            ))}
            {footnote}
            {categories.length > 0 && (
              <View style={{ gap: 12, paddingTop: 12 }}>
                <Text className="font-brockmann-semibold" style={{ fontSize: 16, lineHeight: 22 }}>
                  Categories <Text className="text-greyscale-blue-300" style={{ fontSize: 16, lineHeight: 22 }}>({categories.length})</Text>
                </Text>
                <View className="flex-row flex-wrap" style={{ gap: 8 }}>
                  {categories.map((c) => (
                    <View key={c} style={{ borderRadius: 4, backgroundColor: colors.uiPrimary, paddingHorizontal: 12, paddingVertical: 6 }}>
                      <Text style={{ fontSize: 14, lineHeight: 20 }}>{categoryLabel(c)}</Text>
                    </View>
                  ))}
                </View>
              </View>
            )}
          </View>
        ) : (
          <View style={{ gap: 16, padding: 8 }}>
            <View className="flex-row items-center" style={{ gap: 8, height: 28 }}>
              <FigmaParticipants />
              <Text className="font-brockmann-semibold" style={{ fontSize: 18, lineHeight: 24 }}>
                {players.length}/{seats} players
              </Text>
            </View>
            <View style={{ gap: 8 }}>
              {players.map((p) => (
                <PlayerCard key={p.key} p={p} />
              ))}
              {Array.from({ length: openSeats }, (_, i) => (
                <OpenSeat key={i} onPress={onOpenSeat} />
              ))}
            </View>
          </View>
        )}
      </View>

      {bottom && outline(bottom)}
    </View>
  );
}

/** A private draft's waiting room. */
export function DraftLobby({
  draft,
  title,
  participants,
  userId,
  isHost,
  joinedCount,
  now,
  starting,
  startError,
  copied,
  onStart,
  onCopy,
  onInvite,
  onCancel,
  onChanged,
}: {
  draft: DraftRoom;
  title: string;
  participants: DraftParticipant[];
  userId: string | undefined;
  isHost: boolean;
  joinedCount: number;
  now: number;
  starting: boolean;
  startError: string | null;
  copied: boolean;
  onStart: () => void;
  onCopy: () => void;
  onInvite: () => void;
  onCancel: () => void;
  /** The host changed a setting. */
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const pickClock = usePickClock(draft.id, userId);
  const present = participants.filter((p) => p.status !== "left");
  const enough = participants.length >= 2;
  // A special draft keeps its categories, so without a clock there is nothing to change.
  const canEdit = isHost && !!userId && (pickClock.available || draft.theme !== "spec-draft");

  const save = async (change: LobbySettingsChange) => {
    if (change.clock !== undefined) {
      const { error } = await supabase.rpc("set_draft_referee", {
        p_draft_id: draft.id,
        p_participant_id: userId!,
        p_enabled: true,
        p_pick_clock_seconds: change.clock,
      });
      if (error) throw new Error(error.message);
      pickClock.refresh();
    }
    if (change.categories) {
      const { error } = await supabase.rpc("set_draft_categories", {
        p_draft_id: draft.id,
        p_participant_id: userId!,
        p_categories: change.categories,
      });
      if (error) throw new Error(error.message);
      onChanged();
    }
  };

  return (
    <>
      <LobbyView
        draft={draft}
        title={title}
        inviteCode={draft.invite_code ? String(draft.invite_code) : null}
        copied={copied}
        onCopy={onCopy}
        heading={!enough ? "Waiting For Players" : isHost ? "Everybody Ready?" : "Waiting on the Host"}
        body={
          !enough
            ? "Need at least 2 players to start the draft. Share the join code!"
            : isHost
              ? `${joinedCount} ${joinedCount === 1 ? "player has" : "players have"} joined. Click below to randomize turn order and start the draft!`
              : "The host will begin the draft when ready."
        }
        start={enough && isHost ? { label: "Start Draft", onPress: onStart, busy: starting } : null}
        startError={startError}
        rows={[
          { label: "Pick Clock:", value: pickClock.seconds ? describeClockShort(pickClock.seconds) : "No clock" },
          { label: "Game", value: "Private" },
        ]}
        categories={draft.categories}
        players={present.map((p) => ({
          key: p.id,
          name: p.participant_name,
          subtitle: p.status === "invited" ? "Invited" : p.is_ai ? "AI player" : p.email,
          avatarUrl: p.avatar_url,
          online: isParticipantOnline(p, now),
          isHost: p.is_host,
        }))}
        seats={MAX_SEATS}
        openSeats={isHost ? Math.max(0, MAX_SEATS - present.length) : 0}
        onOpenSeat={onInvite}
        bottom={isHost ? { label: "Cancel Draft", onPress: onCancel } : null}
        onEdit={canEdit ? () => setEditing(true) : undefined}
      />
      <LobbyEditSheet
        visible={editing && canEdit}
        onClose={() => setEditing(false)}
        settings={{ seats: null, clock: pickClock.seconds, rated: null, categories: draft.categories }}
        allowClock={pickClock.available}
        allowNoClock
        theme={draft.theme}
        option={draft.option}
        playerCount={Math.max(2, present.length)}
        onSave={save}
      />
    </>
  );
}

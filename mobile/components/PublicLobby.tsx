import { useState } from "react";
import { ActivityIndicator, Modal, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { DraftRoom } from "../hooks/useDraftRoom";
import { useTableLobby } from "../hooks/useTableLobby";
import { CANCEL_REASON_TEXT, describeClockShort, REPORT_REASONS, tableApi, type TableParticipant } from "../lib/publicPlay";
import { colors } from "../lib/theme";
import { LobbyView } from "./DraftLobby";
import { LobbyEditSheet, type LobbySettingsChange } from "./LobbyEditSheet";
import { Button, Text } from "./ui";
import { showAlert } from "../lib/alert";

// The waiting room for a public game, following the website's PublicTableLobby: the host starts it (never a
// timer; empty seats fill with bots), on a live draft only players who press Ready are kept, and someone who
// wanders off or is removed loses their seat.

function Message({ title, body, onLeave }: { title: string; body: string; onLeave: () => void }) {
  return (
    <View className="items-center" style={{ gap: 12, padding: 24 }}>
      <Text className="text-center font-brockmann-medium" style={{ fontSize: 20, lineHeight: 26 }}>
        {title}
      </Text>
      <Text className="text-center text-sm leading-5 text-greyscale-blue-300">{body}</Text>
      <Button label="Find another game" variant="outline" inline onPress={onLeave} />
    </View>
  );
}

/** Remove / report / block another player (a bottom sheet; Android alerts only hold three buttons). */
function PlayerSheet({
  player,
  canKick,
  onClose,
  onKick,
  onBlock,
  onReport,
}: {
  player: TableParticipant | null;
  canKick: boolean;
  onClose: () => void;
  onKick: (p: TableParticipant) => void;
  onBlock: (p: TableParticipant) => void;
  onReport: (p: TableParticipant, reason: (typeof REPORT_REASONS)[number]["value"]) => void;
}) {
  const insets = useSafeAreaInsets();
  const [reporting, setReporting] = useState(false);
  const close = () => {
    setReporting(false);
    onClose();
  };
  const item = (label: string, onPress: () => void) => (
    <Pressable key={label} onPress={onPress} accessibilityRole="button" className="active:opacity-70" style={{ paddingVertical: 14, paddingHorizontal: 20 }}>
      <Text className="font-brockmann-medium text-base">{label}</Text>
    </Pressable>
  );
  return (
    <Modal visible={!!player} transparent animationType="slide" onRequestClose={close}>
      <Pressable style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.6)" }} onPress={close} />
      {player && (
        <View style={{ backgroundColor: colors.uiPrimary, paddingTop: 12, paddingBottom: insets.bottom + 12, borderTopLeftRadius: 12, borderTopRightRadius: 12 }}>
          <Text className="font-brockmann-semibold text-sm text-greyscale-blue-300" style={{ paddingHorizontal: 20, paddingVertical: 8 }}>
            {reporting ? `Why are you reporting ${player.name}?` : player.name}
          </Text>
          {reporting
            ? REPORT_REASONS.map((r) => item(r.label, () => (close(), onReport(player, r.value))))
            : [
                canKick ? item("Remove from lobby", () => (close(), onKick(player))) : null,
                item("Report", () => setReporting(true)),
                item("Block", () => (close(), onBlock(player))),
              ]}
          {item("Close", close)}
        </View>
      )}
    </Modal>
  );
}

export function PublicLobby({
  draft,
  title,
  copied,
  onCopy,
  onShare,
  onStarted,
  onExit,
  onChanged,
}: {
  draft: DraftRoom;
  title: string;
  copied: boolean;
  onCopy: () => void;
  onShare: () => void;
  onStarted: () => void;
  /** Back to the home screen (after leaving or cancelling). */
  onExit: () => void;
  /** The host changed a setting. */
  onChanged: () => void;
}) {
  const { info, error, busy, run, load, removed, serverNow, checkSecondsLeft } = useTableLobby(draft.id, onStarted);
  const [selected, setSelected] = useState<TableParticipant | null>(null);
  const [editing, setEditing] = useState(false);

  if (!info) {
    return error ? (
      <Message title="Couldn't load this game" body={error} onLeave={onExit} />
    ) : (
      <View style={{ paddingVertical: 80 }}>
        <ActivityIndicator color={colors.accent} size="large" />
      </View>
    );
  }
  if (info.status === "cancelled") {
    return <Message title="This table was cancelled" body={CANCEL_REASON_TEXT[info.cancel_reason ?? ""] ?? "The table is no longer running."} onLeave={onExit} />;
  }
  if (removed && !info.i_joined) {
    return (
      <Message
        title="You're no longer in this lobby"
        body="You were away for a while, the host removed you, or the draft started without you because you weren't ready."
        onLeave={onExit}
      />
    );
  }

  // A held seat (an invited friend who hasn't taken it yet) is a seat, but not a player.
  const humans = info.participants.filter((p) => !p.is_ai && p.status !== "invited");
  const me = info.participants.find((p) => p.is_me);
  const seated = info.i_joined && !!me;
  const emptySeats = Math.max(info.table_size - info.participants.length, 0);
  const botCount = Math.max(info.table_size - humans.length, 0);
  const inCheck = checkSecondsLeft != null && checkSecondsLeft > 0;
  const needsReady = info.speed === "live" && info.status === "forming" && !inCheck;
  const others = humans.filter((p) => !p.is_me);
  const notReady = needsReady ? others.filter((p) => !p.ready) : [];

  const startNow = () => void run("start", () => tableApi.start(draft.id), "Couldn't start the draft");
  const start = () => {
    if (notReady.length === 0) return startNow();
    showAlert(
      `Start without ${notReady.length} ${notReady.length === 1 ? "player" : "players"}?`,
      `${notReady.map((p) => p.name).join(", ")} ${notReady.length === 1 ? "hasn't" : "haven't"} readied up and will be left out. ${notReady.length === 1 ? "Their seat goes to a bot." : "Their seats go to bots."}`,
      [
        { text: "Wait", style: "cancel" },
        { text: "Start Draft", onPress: startNow },
      ],
    );
  };

  let heading = "Waiting on the Host";
  let body = "The host will begin the draft when ready.";
  if (inCheck) {
    heading = `Ready check: ${checkSecondsLeft}s`;
    body = me?.ready
      ? `You're ready. Waiting for the others (${humans.filter((p) => p.ready).length} of ${humans.length}).`
      : "The host is about to start. Confirm you're here.";
  } else if (info.i_am_host && humans.length === 1) {
    heading = "Waiting For Players";
    body = `You're the only real player so far. Bots take the empty seats when you start.${info.rated ? " With just you and bots, the game won't count toward the leaderboard." : ""}`;
  } else if (info.i_am_host) {
    heading = "Ready To Start?";
    body =
      botCount === 0
        ? "The table is full. Start when you are ready."
        : botCount === 1
          ? `${humans.length} players at the table. A bot takes the last seat when you start.`
          : `${humans.length} players at the table. Bots take the other ${botCount} seats when you start.`;
    if (needsReady && others.length > 0) body += ` ${others.filter((p) => p.ready).length} of ${others.length} ready.`;
  } else if (needsReady && seated) {
    heading = me?.ready ? "You're Ready" : "Ready Up";
    body = me?.ready ? "Waiting on the host to start the draft." : "Press Ready to play. Players who aren't ready when the host starts are left out.";
  }

  const setReady = (ready: boolean) => void run("ready", () => tableApi.setReady(draft.id, ready), "Couldn't update that");
  const canReady = !info.i_am_host && seated && needsReady;
  const gold = inCheck
    ? seated && !me?.ready
      ? { label: "I'm here", busy: busy === "ready", onPress: () => void run("ready", () => tableApi.confirmReady(draft.id), "Couldn't confirm") }
      : null
    : info.i_am_host
      ? { label: "Start Draft", busy: busy === "start", onPress: start }
      : canReady && !me?.ready
        ? { label: "Ready", busy: busy === "ready", onPress: () => setReady(true) }
        : null;

  const confirm = (titleText: string, message: string, label: string, onYes: () => void) =>
    showAlert(titleText, message, [
      { text: "Stay", style: "cancel" },
      { text: label, style: "destructive", onPress: onYes },
    ]);
  const leaveOrCancel = info.i_am_host
    ? {
        label: "Cancel Draft",
        busy: busy === "cancel",
        onPress: () =>
          confirm("Cancel this table?", "Everyone at the table is told it was cancelled. This can't be undone.", "Cancel Draft", async () => {
            if (await run("cancel", () => tableApi.cancel(draft.id), "Couldn't cancel the table")) onExit();
          }),
      }
    : seated
      ? {
          label: "Leave Game",
          busy: busy === "leave",
          onPress: () =>
            confirm("Leave this game?", "Your seat is given up.", "Leave Game", async () => {
              try {
                await tableApi.leave(draft.id);
                onExit();
              } catch (e) {
                showAlert("Couldn't leave", e instanceof Error ? e.message : "Please try again.");
              }
            }),
        }
      : null;

  const canEdit = info.i_am_host && info.status === "forming" && !inCheck;
  const saveSettings = async ({ scheduledStartAt, clock, ...change }: LobbySettingsChange) => {
    const settings = { ...change, clock: clock ?? undefined };
    if (Object.values(settings).some((v) => v !== undefined)) await tableApi.setSettings(draft.id, settings);
    if (scheduledStartAt !== undefined) await tableApi.setSchedule(draft.id, scheduledStartAt);
    await load();
    onChanged();
  };

  const now = new Date(serverNow);
  const scheduled = info.scheduled_start_at ? new Date(info.scheduled_start_at) : null;
  const rows = [
    { label: "Pick Clock:", value: `${info.speed === "live" ? "Live" : "Slow"} · ${describeClockShort(info.pick_clock_seconds)}` },
    { label: "Game", value: info.rated ? "Rated" : "Casual" },
  ];
  if (!info.is_quick) {
    const when = scheduled?.toLocaleString([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    rows.push({ label: "Starts", value: when ? (scheduled! <= now ? `Was due ${when}` : when) : "When the host is ready" });
  }

  return (
    <>
      <LobbyView
        draft={draft}
        title={title}
        inviteCode={seated && emptySeats > 0 && !inCheck && draft.invite_code ? String(draft.invite_code) : null}
        copied={copied}
        onCopy={onCopy}
        heading={heading}
        body={body}
        start={gold}
        extra={canReady && me?.ready ? { label: "Not Ready", busy: busy === "ready", onPress: () => setReady(false) } : null}
        rows={rows}
        categories={info.categories}
        players={info.participants.map((p, i) => ({
          key: p.participant_id ?? `${p.user_id ?? "bot"}-${i}`,
          // A held seat shows the address to the host who typed it, and just "Friend" to everyone else.
          name: p.status === "invited" ? (p.email ?? "Friend") : p.name,
          subtitle: p.status === "invited" ? "Invited" : p.is_ai ? "Bot" : null,
          avatarUrl: p.avatar_url,
          online: !!p.online,
          isHost: p.is_host,
          ready:
            (needsReady || inCheck) && !p.is_host && !p.is_ai && p.status !== "invited"
              ? p.ready
                ? "Ready"
                : inCheck
                  ? "Waiting…"
                  : "Not ready"
              : undefined,
          onMore: !p.is_me && !p.is_ai && p.user_id ? () => setSelected(p) : undefined,
        }))}
        seats={info.table_size}
        openSeats={seated && info.status === "forming" && !inCheck ? emptySeats : 0}
        onOpenSeat={onShare}
        bottom={leaveOrCancel}
        onEdit={canEdit ? () => setEditing(true) : undefined}
      />
      <LobbyEditSheet
        visible={editing && canEdit}
        onClose={() => setEditing(false)}
        settings={{ seats: info.table_size, clock: info.pick_clock_seconds, rated: info.rated, categories: info.categories }}
        seatMin={Math.max(info.participants.length, 2)}
        allowClock
        allowNoClock={false}
        theme={info.theme}
        option={info.option}
        playerCount={info.participants.length}
        allowSchedule={!info.is_quick}
        scheduledStartAt={info.scheduled_start_at}
        onSave={saveSettings}
      />
      <PlayerSheet
        player={selected}
        canKick={info.i_am_host && info.status === "forming" && !inCheck}
        onClose={() => setSelected(null)}
        onKick={(p) =>
          confirm(`Remove ${p.name}?`, "They can't sit down at this table again.", "Remove", () =>
            void run("kick", () => tableApi.kick(draft.id, p.user_id as string), "Couldn't remove them"),
          )
        }
        onBlock={async (p) => {
          if (await run("block", () => tableApi.block(p.user_id as string), "Couldn't block")) {
            showAlert(`${p.name} blocked`, "You won't be seated at the same table again.");
            void load();
          }
        }}
        onReport={async (p, reason) => {
          if (await run("report", () => tableApi.report(p.user_id as string, draft.id, reason), "Couldn't send the report")) {
            showAlert("Report sent", "Thanks. We'll take a look.");
          }
        }}
      />
    </>
  );
}

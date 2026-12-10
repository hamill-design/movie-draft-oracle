import { useNavSpace } from "../../lib/navSpace";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, Share, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Clock, Film, Trophy } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "../../contexts/AuthContext";
import { supabase } from "../../lib/supabase";
import { useDraftRoom } from "../../hooks/useDraftRoom";
import { useSpecCategories } from "../../hooks/useSpecCategories";
import type { PickerMovie } from "../../hooks/useMovieSearch";
import { buildBoard } from "../../lib/draftBoard";
import { colors } from "../../lib/theme";
import { DraftBoardTable, PlayerRail, PlayerSlots, RosterList } from "../../components/DraftBoard";
import { MoviePickerModal } from "../../components/MoviePickerModal";
import { DraftLobby } from "../../components/DraftLobby";
import { PublicLobby } from "../../components/PublicLobby";
import { useDraftClock } from "../../hooks/useDraftClock";
import { tableApi, type MyDraftState } from "../../lib/publicPlay";
import { VotingPanel } from "../../components/VotingPanel";
import { Button, GlowCard, PageHero, PillTabs, SectionHeader, Text } from "../../components/ui";
import { showAlert } from "../../lib/alert";

const cleanActor = (s: string) => (s.includes("|") ? s.split("|")[0] : s);

type LiveTab = "pick" | "board" | "rosters";
const LIVE_TABS = [
  { key: "pick", label: "Pick" },
  { key: "board", label: "Board" },
  { key: "rosters", label: "Rosters" },
] as const;

function StatRow({ label, value }: { label: string; value: string }) {
  return (
    <View className="flex-row items-center justify-between gap-3">
      <Text className="text-sm leading-5 text-greyscale-blue-300">{label}</Text>
      <Text numberOfLines={1} className="flex-1 text-right font-brockmann-medium text-sm leading-5">
        {value}
      </Text>
    </View>
  );
}

// Lobby + live draft, laid out like the website's draft page: title, (start block), board, Draft Status card,
// then voting and "View Final Scores" once complete.
export default function DraftRoom() {
  const navSpace = useNavSpace();
  const { draftId } = useLocalSearchParams<{ draftId: string }>();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user } = useAuth();
  const room = useDraftRoom(draftId);
  const [liveTab, setLiveTab] = useState<LiveTab>("pick");
  const [selectedRow, setSelectedRow] = useState<number | null>(null);
  const [pickCategory, setPickCategory] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);

  const { draft, participants, picks, isHost, hasStarted, joinedCount, starting } = room;
  const specCategories = useSpecCategories(draft?.theme, draft?.option);
  const board = useMemo(
    () => (draft ? buildBoard(draft, participants, picks, user?.id) : null),
    [draft, participants, picks, user?.id],
  );

  // Public games have their own waiting room and a Leave button once started.
  const [isPublic, setIsPublic] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout>;
    // A failed lookup is asked again: guessing "private" would give a public game the wrong lobby.
    const ask = () =>
      supabase.rpc("draft_is_public", { p_draft_id: draftId }).then(({ data, error: e }) => {
        if (cancelled) return;
        if (e) retry = setTimeout(ask, 3000);
        else setIsPublic(data === true);
      });
    ask();
    return () => {
      cancelled = true;
      clearTimeout(retry);
    };
  }, [draftId]);
  // Whether this player is still in a started public game (Leave Draft is only for them).
  const [mine, setMine] = useState<MyDraftState | null>(null);
  const started = !!draft?.turn_order?.length;
  useEffect(() => {
    if (!isPublic || !started) return;
    tableApi
      .myDraftState(draftId)
      .then(setMine)
      .catch(() => {});
  }, [draftId, isPublic, started]);
  const clock = useDraftClock({
    draftId,
    participantId: user?.id,
    pickNumber: draft?.current_pick_number,
    turnParticipantId: draft?.current_turn_participant_id || draft?.current_turn_user_id,
    isComplete: draft?.is_complete,
  });

  // When the turn moves on, follow the player on the clock again.
  const currentRow = board?.currentRowIndex ?? -1;
  useEffect(() => setSelectedRow(null), [currentRow]);

  if (room.loading) {
    return (
      <View className="flex-1">
        <View className="flex-1 items-center justify-center gap-3">
          <ActivityIndicator color={colors.accent} size="large" />
          <Text className="text-sm text-greyscale-blue-300">Loading your draft...</Text>
        </View>
      </View>
    );
  }

  if (room.error || !draft || !board) {
    return (
      <View className="flex-1">
        <View className="flex-1 items-center justify-center p-4">
          <GlowCard style={{ width: "100%", maxWidth: 420, alignItems: "center" }}>
            <Text className="text-center font-brockmann-bold text-2xl leading-8" style={{ letterSpacing: 0.96 }}>
              Draft Not Found
            </Text>
            <Text className="text-center text-sm leading-5 text-greyscale-blue-300">{room.error ?? "This draft does not exist or you do not have permission to view it."}</Text>
            <Button label="Back to Home" variant="outline" inline onPress={() => router.replace("/leagues")} />
          </GlowCard>
        </View>
      </View>
    );
  }

  const isComplete = draft.is_complete;
  const live = hasStarted && !isComplete;
  const currentId = draft.current_turn_participant_id || draft.current_turn_user_id;
  const myTurn = live && !!currentId && String(currentId) === user?.id;
  const currentPlayer = board.rows[board.currentRowIndex]?.participant;
  const takenMovieIds = new Set(picks.map((p) => Number(p.movie_id)));
  const viewRow = selectedRow ?? (board.currentRowIndex >= 0 ? board.currentRowIndex : Math.max(board.myRowIndex, 0));

  // Hero title like the website: "{OPTION} MOVIES" (special drafts: just the name).
  const isSpec = draft.theme === "spec-draft";
  const heroTitle = isSpec ? draft.title?.trim() || "Special Draft" : cleanActor(draft.option || draft.title || "");
  const heroSize = heroTitle.length <= 10 ? 40 : heroTitle.length <= 18 ? 34 : 28;

  const copyCode = async () => {
    if (!draft.invite_code) return;
    await Clipboard.setStringAsync(String(draft.invite_code));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const shareCode = () =>
    Share.share({ message: `Join my Movie Drafter draft! Use the code ${draft.invite_code} at moviedrafter.com` });

  const start = async () => {
    setStartError(null);
    const err = await room.startDraft();
    if (err) {
      setStartError(err);
      showAlert("Could not start the draft", err);
    }
  };

  // Deleted the way the website's profile deletes a draft (public games are cancelled in PublicLobby).
  const deleteLobby = async () => {
    try {
      await supabase.from("draft_picks").delete().eq("draft_id", draft.id);
      await supabase.from("draft_participants").delete().eq("draft_id", draft.id);
      const { error } = await supabase.from("drafts").delete().eq("id", draft.id);
      if (error) throw error;
      router.dismissTo("/home");
    } catch (e) {
      showAlert("Could not cancel the draft", (e as { message?: string })?.message ?? "Please try again.");
    }
  };

  const leaveStarted = () =>
    showAlert("Leave this draft?", "The draft carries on without you and your remaining picks are made for you. If you are the only real player in it, the draft is deleted.", [
      { text: "Stay", style: "cancel" },
      {
        text: "Leave Draft",
        style: "destructive",
        onPress: async () => {
          try {
            await tableApi.leaveStarted(draft.id);
            router.dismissTo("/home");
          } catch (e) {
            showAlert("Could not leave", e instanceof Error ? e.message : "Please try again.");
          }
        },
      },
    ]);

  const cancelLobby = () =>
    showAlert("Cancel this draft?", "It's removed for everyone. This can't be undone.", [
      { text: "Keep Draft", style: "cancel" },
      { text: "Cancel Draft", style: "destructive", onPress: deleteLobby },
    ]);

  const submitPick = async (movie: PickerMovie, category: string): Promise<string | null> => {
    const err = await room.makePick({
      id: movie.id,
      title: movie.title,
      year: movie.releaseDate ? new Date(movie.releaseDate).getFullYear() : movie.year,
      genre: movie.genre_names?.[0] || movie.genre || "Unknown",
      category,
      posterPath: movie.poster_path ?? movie.posterPath ?? undefined,
    });
    if (!err) setPickCategory(null);
    return err;
  };


  return (
    <View className="flex-1" onTouchStart={() => void clock.comeBack()}>
      <ScrollView contentContainerStyle={{ padding: !hasStarted && !isComplete ? 8 : 16, paddingTop: 16, paddingBottom: 48 + navSpace, gap: 24 }}>
        {!hasStarted && !isComplete ? (
          isPublic === null ? (
            <View style={{ paddingVertical: 80 }}>
              <ActivityIndicator color={colors.accent} size="large" />
            </View>
          ) : isPublic ? (
            <PublicLobby
              draft={draft}
              title={isSpec ? heroTitle : `${heroTitle} MOVIES`}
              copied={copied}
              onCopy={copyCode}
              onShare={shareCode}
              onStarted={room.refetch}
              onExit={() => router.dismissTo("/home")}
              onChanged={room.refetch}
            />
          ) : (
          <DraftLobby
            onChanged={room.refetch}
            draft={draft}
            title={isSpec ? heroTitle : `${heroTitle} MOVIES`}
            participants={participants}
            userId={user?.id}
            isHost={isHost}
            joinedCount={joinedCount}
            now={room.now}
            starting={starting}
            startError={startError}
            copied={copied}
            onStart={start}
            onCopy={copyCode}
            onInvite={shareCode}
            onCancel={cancelLobby}
          />
          )
        ) : (
          <>
        <PageHero title={heroTitle} suffix={isSpec ? undefined : "MOVIES"} size={heroSize} />

        {/* Live board — one player at a time, plus the full board and rosters */}
        {live && (
          <View style={{ gap: 16 }}>
            <PillTabs tabs={LIVE_TABS} value={liveTab} onChange={setLiveTab} />

            {liveTab === "pick" && (
              <View style={{ gap: 16 }}>
                <PlayerRail board={board} selected={viewRow} onSelect={setSelectedRow} now={room.now} />
                <GlowCard gap={16} padding={16}>
                  <Text className="font-brockmann-medium text-base">
                    {board.rows[viewRow]?.participant.participant_name}
                    {viewRow === board.myRowIndex ? " (you)" : ""}
                  </Text>
                  <PlayerSlots
                    board={board}
                    rowIndex={viewRow}
                    canPick={myTurn}
                    activeCategory={pickCategory}
                    onPickCategory={setPickCategory}
                    onCancel={() => setPickCategory(null)}
                  />
                </GlowCard>
                {currentPlayer?.is_ai && (
                  <View className="items-center gap-2 py-2">
                    <Text className="font-brockmann-medium text-lg leading-6">{currentPlayer.participant_name} is thinking...</Text>
                    <ActivityIndicator color={colors.accent} />
                    {!clock.enabled && (
                      <Text className="text-center text-xs text-greyscale-blue-400">AI players make their picks from the host's web browser for now.</Text>
                    )}
                  </View>
                )}
              </View>
            )}
            {liveTab === "board" && <DraftBoardTable board={board} />}
            {liveTab === "rosters" && <RosterList board={board} />}
          </View>
        )}

        {/* Draft Status */}
        <GlowCard>
          <SectionHeader icon={<Clock size={24} color={colors.accent} />} title="Draft Status" />
          {isComplete ? (
            <View className="items-center gap-3">
              <Text className="text-center font-brockmann-semibold text-base leading-6">Draft Complete</Text>
              <Text className="text-center text-sm leading-5 text-greyscale-blue-300">All picks have been made!</Text>
            </View>
          ) : (
            <>
              <View className="gap-3">
                <StatRow label="Pick Number:" value={String(draft.current_pick_number)} />
                <StatRow label="Current Turn:" value={currentPlayer?.participant_name || "Unknown"} />
                {live && clock.secondsLeft != null && !currentPlayer?.is_ai && (
                  <StatRow
                    label="Time Left:"
                    value={clock.secondsLeft >= 3600 ? `${Math.round(clock.secondsLeft / 3600)} hr` : `${Math.floor(clock.secondsLeft / 60)}:${String(clock.secondsLeft % 60).padStart(2, "0")}`}
                  />
                )}
              </View>
              {hasStarted && !myTurn && (
                <View
                  className="items-center gap-3 rounded-card bg-card"
                  style={{ paddingTop: 22, paddingBottom: 24, paddingHorizontal: 24, borderWidth: 1, borderColor: colors.itemStroke }}
                >
                  <Clock size={20} color={colors.textGrey} />
                  <View className="items-center gap-1 self-stretch">
                    <Text numberOfLines={1} className="self-stretch text-center font-brockmann-semibold text-base leading-6" style={{ letterSpacing: 0.32 }}>
                      Waiting for {currentPlayer?.participant_name}
                    </Text>
                    <Text className="text-center text-sm leading-5 text-greyscale-blue-300">It's their turn to make a pick</Text>
                  </View>
                </View>
              )}
              {myTurn && (
                <View
                  className="items-center gap-3 rounded-card"
                  style={{ padding: 24, backgroundColor: colors.purple800, borderWidth: 3, borderColor: colors.purple500 }}
                >
                  <Film size={24} color={colors.gold} />
                  <View className="items-center gap-1">
                    <Text className="text-center font-brockmann-semibold text-base leading-6" style={{ letterSpacing: 0.32 }}>
                      It's Your Turn!
                    </Text>
                    <Text className="text-center text-sm leading-5">Make your next pick to your movie roster</Text>
                  </View>
                </View>
              )}
            </>
          )}
        </GlowCard>

        {isComplete && (
          <>
            <VotingPanel draftId={draft.id} />
            <Pressable
              onPress={() => router.replace(`/final-scores/${draft.id}`)}
              className="flex-row items-center justify-center gap-2 self-center rounded-control active:opacity-80"
              style={{ backgroundColor: colors.purple500, paddingHorizontal: 24, paddingVertical: 12 }}
            >
              <Trophy size={18} color={colors.gold} />
              <Text className="font-brockmann-medium text-sm">View Final Scores</Text>
            </Pressable>
          </>
        )}
        {live && mine?.i_joined && !mine.i_left && (
          <Pressable
            onPress={leaveStarted}
            accessibilityRole="button"
            className="items-center justify-center self-center active:opacity-70"
            style={{ borderRadius: 2, borderWidth: 1, borderColor: colors.buttonStroke, paddingHorizontal: 18, paddingVertical: 8 }}
          >
            <Text className="font-brockmann-semibold" style={{ fontSize: 14, lineHeight: 20, letterSpacing: 0.28 }}>
              Leave Draft
            </Text>
          </Pressable>
        )}
          </>
        )}
      </ScrollView>

      <MoviePickerModal
        visible={pickCategory !== null}
        category={pickCategory}
        theme={draft.theme}
        option={draft.option}
        categories={draft.categories}
        specCategories={specCategories}
        takenMovieIds={takenMovieIds}
        onClose={() => setPickCategory(null)}
        onConfirm={submitPick}
      />
    </View>
  );
}

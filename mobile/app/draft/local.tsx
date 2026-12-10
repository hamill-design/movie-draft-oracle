import { useNavSpace } from "../../lib/navSpace";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Pressable, ScrollView, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { Film, Trophy } from "lucide-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "../../contexts/AuthContext";
import { useSpecCategories } from "../../hooks/useSpecCategories";
import type { DraftPickRow } from "../../hooks/useDraftRoom";
import type { PickerMovie } from "../../hooks/useMovieSearch";
import { buildBoard } from "../../lib/draftBoard";
import {
  appendLocalPick,
  chooseAIMovie,
  createLocalDraftRow,
  loadAIPool,
  markLocalDraftComplete,
  shuffle,
  snakeSequence,
  syncAllLocalPicks,
  toRoom,
  type AIMovie,
  type LocalDraftConfig,
  type LocalPlayer,
} from "../../lib/localDraft";
import { colors } from "../../lib/theme";
import { DraftBoardTable, PlayerRail, PlayerSlots, RosterList } from "../../components/DraftBoard";
import { MoviePickerModal } from "../../components/MoviePickerModal";
import { Button, GlowCard, PageHero, PillTabs, Text } from "../../components/ui";

const AI_THINK_MS = 1500;
const cleanActor = (s: string) => (s.includes("|") ? s.split("|")[0] : s);

type LiveTab = "pick" | "board" | "rosters";
const LIVE_TABS = [
  { key: "pick", label: "Pick" },
  { key: "board", label: "Board" },
  { key: "rosters", label: "Rosters" },
] as const;

const parse = <T,>(raw: string | undefined, fallback: T): T => {
  try {
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
};

// Local, pass-the-phone draft: everyone shares this device, AI players pick for themselves,
// and every pick is saved to the signed-in account like the website's local draft.
export default function LocalDraft() {
  const navSpace = useNavSpace();
  const params = useLocalSearchParams<{
    theme: string;
    option: string;
    optionLabel: string;
    categories: string;
    players: string;
  }>();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { user } = useAuth();

  // Fixed for the life of the screen: the setup choices, the shuffled turn order, each AI's own category order.
  const setup = useRef(
    (() => {
      const rawPlayers = parse<{ name: string; isAI: boolean }[]>(params.players, []);
      const players: LocalPlayer[] = rawPlayers.map((p, i) => ({ id: `p${i + 1}`, name: p.name, isAI: !!p.isAI }));
      const categories = parse<string[]>(params.categories, []);
      const config: LocalDraftConfig = {
        theme: params.theme ?? "year",
        option: params.option ?? "",
        optionLabel: params.optionLabel ?? params.option ?? "",
        categories,
        players,
      };
      const order = shuffle(players.map((p) => p.id));
      const aiCategoryOrder = new Map<string, string[]>();
      players.filter((p) => p.isAI).forEach((p) => aiCategoryOrder.set(p.id, shuffle(categories)));
      return { config, order, sequence: snakeSequence(order, categories.length), aiCategoryOrder };
    })(),
  ).current;
  const { config, order, sequence, aiCategoryOrder } = setup;
  const totalPicks = config.players.length * config.categories.length;

  const [picks, setPicks] = useState<DraftPickRow[]>([]);
  const picksRef = useRef<DraftPickRow[]>([]);
  const [liveTab, setLiveTab] = useState<LiveTab>("pick");
  const [selectedRow, setSelectedRow] = useState<number | null>(null);
  const [pickCategory, setPickCategory] = useState<string | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiRetry, setAiRetry] = useState(0);
  const [saveState, setSaveState] = useState<"saving" | "saved" | "failed">("saving");
  const [draftId, setDraftId] = useState<string | null>(null);

  const specCategories = useSpecCategories(config.theme, config.option);
  const specRef = useRef(specCategories);
  specRef.current = specCategories;

  // ---- Saving: one pick at a time, in order, so the draft is safe if the app closes mid-draft. ----
  const draftIdRef = useRef<string | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const dirty = useRef(false);

  const finishSave = useCallback(
    async (all: DraftPickRow[]) => {
      if (!user) return;
      try {
        if (!draftIdRef.current) draftIdRef.current = await createLocalDraftRow(user.id, config);
        if (dirty.current) await syncAllLocalPicks(draftIdRef.current, all);
        await markLocalDraftComplete(draftIdRef.current);
        dirty.current = false;
        setDraftId(draftIdRef.current);
        setSaveState("saved");
      } catch (e) {
        console.warn("Saving the local draft failed:", e);
        dirty.current = true;
        setSaveState("failed");
      }
    },
    [user, config],
  );

  const enqueueSave = useCallback(
    (pick: DraftPickRow, isLast: boolean) => {
      if (!user) return;
      queue.current = queue.current.then(async () => {
        if (!dirty.current) {
          try {
            if (!draftIdRef.current) draftIdRef.current = await createLocalDraftRow(user.id, config);
            await appendLocalPick(draftIdRef.current, pick);
          } catch (e) {
            console.warn("Saving a local pick failed:", e);
            dirty.current = true; // fall back to saving everything at the end
          }
        }
        if (isLast) await finishSave(picksRef.current);
      });
    },
    [user, config, finishSave],
  );

  const addPick = useCallback(
    (playerId: string, movie: { id: number; title: string; year: number; genre: string; posterPath?: string | null }, category: string) => {
      const index = config.players.findIndex((p) => p.id === playerId);
      const player = config.players[index];
      const pick: DraftPickRow & { movie_genre: string } = {
        player_id: index + 1,
        player_name: player.name,
        movie_id: movie.id,
        movie_title: movie.title,
        movie_year: movie.year,
        poster_path: movie.posterPath ?? null,
        category,
        pick_order: picksRef.current.length + 1,
        movie_genre: movie.genre || "Unknown",
      };
      const next = [...picksRef.current, pick];
      picksRef.current = next;
      setPicks(next);
      enqueueSave(pick, next.length >= totalPicks);
    },
    [config.players, enqueueSave, totalPicks],
  );

  // ---- Board data for the shared components ----
  const complete = picks.length >= totalPicks;
  const { draft, participants } = useMemo(
    () => toRoom(config, draftId, order, picks, complete, sequence),
    [config, draftId, order, picks, complete, sequence],
  );
  const board = useMemo(() => buildBoard(draft, participants, picks, undefined), [draft, participants, picks]);

  const currentPlayerId = complete ? null : sequence[picks.length];
  const currentPlayer = config.players.find((p) => p.id === currentPlayerId) ?? null;
  const humanTurn = !!currentPlayer && !currentPlayer.isAI;
  // The person holding the phone is whoever is on the clock, so their slots are the open ones.
  const slotsBoard = useMemo(() => ({ ...board, myRowIndex: humanTurn ? board.currentRowIndex : -1 }), [board, humanTurn]);
  const railBoard = useMemo(() => ({ ...board, myRowIndex: -1 }), [board]);

  useEffect(() => {
    setSelectedRow(null);
    setPickCategory(null);
  }, [board.currentRowIndex]);

  // ---- AI turns ----
  const poolRef = useRef<Promise<AIMovie[]> | null>(null);
  const hasAI = config.players.some((p) => p.isAI);
  useEffect(() => {
    if (hasAI && !poolRef.current) {
      poolRef.current = loadAIPool(config.theme, config.option);
      poolRef.current.catch(() => {});
    }
  }, [hasAI, config.theme, config.option]);

  useEffect(() => {
    if (!currentPlayer?.isAI || complete) return;
    let cancelled = false;
    setAiError(null);
    const timer = setTimeout(async () => {
      try {
        const pool = await (poolRef.current ?? (poolRef.current = loadAIPool(config.theme, config.option)));
        if (cancelled) return;
        // The AI works through its own shuffled category order.
        const mine = picksRef.current.filter((p) => p.player_name === currentPlayer.name);
        const filled = new Set(mine.map((p) => p.category));
        const category = (aiCategoryOrder.get(currentPlayer.id) ?? config.categories).find((c) => !filled.has(c)) ?? config.categories[0];
        const movie = chooseAIMovie({
          pool,
          theme: config.theme,
          option: config.option,
          category,
          allCategories: config.categories,
          takenIds: new Set(picksRef.current.map((p) => Number(p.movie_id))),
          specCategories: specRef.current,
        });
        if (cancelled) return;
        if (!movie) {
          setAiError(`${currentPlayer.name} could not find a movie to pick.`);
          return;
        }
        addPick(currentPlayer.id, { id: movie.id, title: movie.title, year: movie.year, genre: movie.genre, posterPath: movie.poster_path ?? movie.posterPath }, category);
      } catch (e) {
        if (!cancelled) setAiError(`${currentPlayer.name} could not load movies. Check your connection.`);
      }
    }, AI_THINK_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [currentPlayer, complete, aiRetry, config, aiCategoryOrder, addPick]);

  // ---- Human pick ----
  const submitPick = async (movie: PickerMovie, category: string): Promise<string | null> => {
    if (!currentPlayer || currentPlayer.isAI) return "It is not a human player's turn.";
    if (picksRef.current.some((p) => Number(p.movie_id) === Number(movie.id))) {
      return "That movie was already picked in this draft. Choose another.";
    }
    if (picksRef.current.some((p) => p.player_name === currentPlayer.name && p.category === category)) {
      return "You already have a pick in that category.";
    }
    addPick(
      currentPlayer.id,
      {
        id: movie.id,
        title: movie.title,
        year: movie.releaseDate ? new Date(movie.releaseDate).getFullYear() : movie.year,
        genre: movie.genre_names?.[0] || movie.genre || "Unknown",
        posterPath: movie.poster_path ?? movie.posterPath ?? null,
      },
      category,
    );
    setPickCategory(null);
    return null;
  };

  const takenMovieIds = new Set(picks.map((p) => Number(p.movie_id)));
  const viewRow = selectedRow ?? Math.max(board.currentRowIndex, 0);

  const heroTitle = config.theme === "spec-draft" ? config.optionLabel?.trim() || "Special Draft" : cleanActor(config.option || config.optionLabel);
  const heroSize = heroTitle.length <= 10 ? 40 : heroTitle.length <= 18 ? 34 : 28;

  if (config.players.length < 2 || config.categories.length === 0) {
    return (
      <View className="flex-1">
        <View className="flex-1 items-center justify-center p-4">
          <GlowCard style={{ width: "100%", maxWidth: 420, alignItems: "center" }}>
            <Text className="text-center font-brockmann-bold text-2xl leading-8">Draft Not Ready</Text>
            <Text className="text-center text-sm leading-5 text-greyscale-blue-300">A local draft needs at least 2 players and 1 category.</Text>
            <Button label="Back to Setup" variant="outline" inline onPress={() => router.replace("/home")} />
          </GlowCard>
        </View>
      </View>
    );
  }

  return (
    <View className="flex-1">
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 48 + navSpace, gap: 24 }}>
        <PageHero title={heroTitle} suffix={config.theme === "spec-draft" ? undefined : "MOVIES"} size={heroSize} />

        {!complete && (
          <View style={{ gap: 16 }}>
            <PillTabs tabs={LIVE_TABS} value={liveTab} onChange={setLiveTab} />

            {liveTab === "pick" && (
              <View style={{ gap: 16 }}>
                <PlayerRail board={railBoard} selected={viewRow} onSelect={setSelectedRow} now={Date.now()} />

                {/* Whose turn it is */}
                {humanTurn ? (
                  <View
                    className="items-center gap-3 rounded-card"
                    style={{ padding: 24, backgroundColor: colors.purple800, borderWidth: 3, borderColor: colors.purple500 }}
                  >
                    <Film size={24} color={colors.gold} />
                    <View className="items-center gap-1">
                      <Text className="text-center font-brockmann-semibold text-base leading-6" style={{ letterSpacing: 0.32 }}>
                        {currentPlayer?.name}, it's your turn!
                      </Text>
                      <Text className="text-center text-sm leading-5">Pass the phone to {currentPlayer?.name} and pick a movie</Text>
                    </View>
                  </View>
                ) : (
                  <View className="items-center gap-2 py-2">
                    <Text className="font-brockmann-medium text-lg leading-6">{currentPlayer?.name} is thinking...</Text>
                    {aiError ? (
                      <>
                        <Text className="text-center text-sm text-[#FF6C6C]">{aiError}</Text>
                        <Button label="Try again" variant="outline" inline small onPress={() => setAiRetry((n) => n + 1)} />
                      </>
                    ) : (
                      <ActivityIndicator color={colors.accent} />
                    )}
                  </View>
                )}

                <GlowCard gap={16} padding={16}>
                  <Text className="font-brockmann-medium text-base">{board.rows[viewRow]?.participant.participant_name}</Text>
                  <PlayerSlots
                    board={slotsBoard}
                    rowIndex={viewRow}
                    canPick={humanTurn}
                    activeCategory={pickCategory}
                    onPickCategory={setPickCategory}
                    onCancel={() => setPickCategory(null)}
                  />
                </GlowCard>

                <Text className="text-center text-xs text-greyscale-blue-400">
                  Pick {picks.length + 1} of {totalPicks}
                </Text>
              </View>
            )}
            {liveTab === "board" && <DraftBoardTable board={board} />}
            {liveTab === "rosters" && <RosterList board={board} />}
          </View>
        )}

        {complete && (
          <View style={{ gap: 16 }}>
            <GlowCard>
              <View className="items-center gap-3">
                <Text className="text-center font-brockmann-semibold text-base leading-6">Draft Complete</Text>
                <Text className="text-center text-sm leading-5 text-greyscale-blue-300">All picks have been made!</Text>
              </View>
            </GlowCard>
            {saveState === "failed" ? (
              <View className="items-center gap-3">
                <Text className="text-center text-sm text-[#FF6C6C]">The draft could not be saved. Check your connection and try again.</Text>
                <Button label="Try saving again" variant="outline" inline onPress={() => { setSaveState("saving"); queue.current = queue.current.then(() => finishSave(picksRef.current)); }} />
              </View>
            ) : (
              <Pressable
                disabled={saveState !== "saved" || !draftId}
                onPress={() => router.replace(`/final-scores/${draftId}`)}
                className="flex-row items-center justify-center gap-2 self-center rounded-control active:opacity-80"
                style={{ backgroundColor: colors.purple500, paddingHorizontal: 24, paddingVertical: 12, opacity: saveState === "saved" ? 1 : 0.6 }}
              >
                {saveState === "saved" ? <Trophy size={18} color={colors.gold} /> : <ActivityIndicator color={colors.textPrimary} />}
                <Text className="font-brockmann-medium text-sm">{saveState === "saved" ? "View Final Scores" : "Saving..."}</Text>
              </Pressable>
            )}
            <View style={{ gap: 16 }}>
              <DraftBoardTable board={board} />
            </View>
          </View>
        )}
      </ScrollView>

      <MoviePickerModal
        visible={pickCategory !== null}
        category={pickCategory}
        theme={config.theme}
        option={config.option}
        categories={config.categories}
        specCategories={specCategories}
        takenMovieIds={takenMovieIds}
        onClose={() => setPickCategory(null)}
        onConfirm={submitPick}
      />
    </View>
  );
}

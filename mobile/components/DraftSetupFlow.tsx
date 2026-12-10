import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ActivityIndicator, Animated, Easing, LayoutAnimation, PanResponder, Pressable, TextInput, View } from "react-native";
import { Image } from "expo-image";
import { useRouter } from "expo-router";
import { Film, Globe, Trophy } from "lucide-react-native";
import { useAuth } from "../contexts/AuthContext";
import { supabase } from "../lib/supabase";
import { useLeague, useLeagueMembers } from "../hooks/useLeagues";
import { startDate, useOpenGameSetup } from "../hooks/useOpenGameSetup";
import {
  SETUP_YEARS,
  createMultiplayerDraft,
  fetchCategoryOptions,
  fetchSpecDrafts,
  searchPeople,
  type CategoryOption,
  type PersonResult,
  type SetupTheme,
  type SpecDraftOption,
} from "../lib/draftSetup";
import { pickAINames } from "../lib/localDraft";
import { createOpenGame } from "../lib/publicPlay";
import { colors } from "../lib/theme";
import { CategoryChecklist, sortCategories, useCategoryCounts } from "./CategoryChecklist";
import { CalendarIcon, CheckboxIcon, EmailIcon, FilmReelIcon, MultiPersonIcon, PersonIcon, SearchIcon, TrashIcon } from "./icons";
import { ActorPortrait } from "./ActorPortrait";
import { bestPictureStill } from "../lib/bestPictureStills";
import { OpenGameSettingsPanel } from "./OpenGameSettingsPanel";
import { StageTransition } from "./StageTransition";
import { Text, singleLineInputStyle } from "./ui";
import { showAlert } from "../lib/alert";

// How deep each setup stage is, which sets the direction it pushes in from.
const STAGE_DEPTH: Record<string, number> = { landing: 0, people: 1, year: 1, spec: 1, setup: 2 };

// Gold Confirm slot under a person card: its height animates 0 <-> full (150ms ease in-out), so the cards
// below are pushed down while the button is revealed from the card's bottom edge, and pulled back up when
// the person is deselected or someone else is picked. The slot is always mounted at height 0 when closed.
function PushDownConfirm({ open, onPress }: { open: boolean; onPress: () => void }) {
  const h = useRef(new Animated.Value(0)).current;
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) {
      first.current = false;
      if (!open) return;
    }
    // wait one frame so the work of re-rendering the list doesn't eat the 150ms before it is first drawn
    const id = requestAnimationFrame(() => {
      Animated.timing(h, { toValue: open ? 44 : 0, duration: 150, easing: Easing.inOut(Easing.ease), useNativeDriver: false }).start();
    });
    return () => cancelAnimationFrame(id);
  }, [open, h]);
  return (
    <Animated.View style={{ height: h, overflow: "hidden" }} pointerEvents={open ? "auto" : "none"}>
      <Pressable
        onPress={onPress}
        accessibilityRole="button"
        className="items-center justify-center active:opacity-80"
        style={{ marginTop: 8, height: 36, borderRadius: 6, backgroundColor: colors.gold }}
      >
        <Text className="font-brockmann-medium" style={{ color: colors.goldText, fontSize: 14, lineHeight: 20 }}>
          Confirm
        </Text>
      </Pressable>
    </Animated.View>
  );
}

// One search result. Memoised so tapping a person only re-renders the two rows that change
// (otherwise every row and photo re-renders and the Confirm animation stutters).
const PersonRow = memo(function PersonRow({
  p,
  on,
  onSelect,
  onConfirm,
}: {
  p: PersonResult;
  on: boolean;
  onSelect: (p: PersonResult) => void;
  onConfirm: (p: PersonResult) => void;
}) {
  const known = (p as any).known_for as { title?: string; name?: string }[] | undefined;
  const knownFor = known?.slice(0, 3).map((k) => k.title ?? k.name).filter(Boolean).join(", ");
  return (
    <View>
      <Pressable
        onPress={() => onSelect(p)}
        className="flex-row"
        style={{
          gap: 16,
          paddingVertical: 16,
          paddingLeft: 16,
          paddingRight: 24,
          backgroundColor: on ? colors.brand : colors.uiPrimary,
          borderRadius: 4,
          borderWidth: 1,
          borderColor: on ? colors.brand : colors.itemStroke,
        }}
      >
        <ActorPortrait profilePath={p.profile_path} name={p.name} px={48} />
        <View className="flex-1" style={{ gap: 2, paddingBottom: 2 }}>
          <Text className="font-brockmann-semibold" style={{ fontSize: 14, lineHeight: 20, letterSpacing: 0.28 }}>
            {p.name}
          </Text>
          <Text style={{ fontSize: 12, lineHeight: 20, opacity: 0.75 }}>
            {p.known_for_department ?? ""}
            {knownFor ? ` • Known for: ${knownFor}` : ""}
          </Text>
        </View>
      </Pressable>
      <PushDownConfirm open={on} onPress={() => onConfirm(p)} />
    </View>
  );
});

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Which screen of the flow is showing (Figma "draft/setup" frames):
// landing (3 options) -> people | year | spec (pick one) -> setup (mode, players, categories, create).
type View_ = "landing" | "people" | "year" | "spec" | "setup";

const TEAL = { bg: "#00291E", border: "#B2FFEA", text: "#B2FFEA" };

// Figma "Heading 4"/"Heading 3": Brockmann Bold 18/24, 0.72 tracking.
function Heading({ children, icon, center, semibold }: { children: string; icon?: ReactNode; center?: boolean; semibold?: boolean }) {
  return (
    <View className="flex-row items-center" style={{ gap: 8, justifyContent: center ? "center" : "flex-start" }}>
      {icon}
      <Text
        className={semibold ? "font-brockmann-semibold" : "font-brockmann-bold"}
        style={{ fontSize: 18, lineHeight: 24, letterSpacing: semibold ? 0 : 0.72, textAlign: center ? "center" : "left", flexShrink: 1 }}
      >
        {children}
      </Text>
    </View>
  );
}

// Figma "Button-L-Icon": 80px tall, #1D1D1F fill, 1px #49474B line, 6px radius.
function LandingButton({ icon, label, onPress }: { icon: ReactNode; label: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      className="flex-row items-center justify-center active:opacity-80"
      style={{ height: 80, gap: 16, paddingHorizontal: 36, paddingVertical: 9, backgroundColor: colors.uiPrimary, borderWidth: 1, borderColor: colors.itemStroke, borderRadius: 6 }}
    >
      {icon}
      <Text className="font-brockmann-medium" style={{ fontSize: 16, lineHeight: 22 }}>
        {label}
      </Text>
    </Pressable>
  );
}

// Figma "Component 5/4" tiles in Select A Mode: icon over label, brand fill when active.
function ModeTile({ active, icon, label, onPress, disabled }: { active: boolean; icon: ReactNode; label: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ selected: active, disabled }}
      className="flex-1 items-center justify-center active:opacity-80"
      style={{
        height: 80,
        gap: 8,
        padding: 12,
        borderRadius: 6,
        backgroundColor: active ? colors.brand : colors.uiPrimary,
        borderWidth: active ? 0 : 1,
        borderColor: colors.itemStroke,
        opacity: disabled ? 0.4 : 1,
      }}
    >
      {icon}
      <Text className="font-brockmann-medium" style={{ fontSize: 16, lineHeight: 22, textAlign: "center" }}>
        {label}
      </Text>
    </Pressable>
  );
}

// Figma "Type Field": #1D1D1F fill, 1px line, 2px radius, 16/12 padding, 12px grey text.
function TypeField({
  value,
  onChangeText,
  placeholder,
  icon,
  strokeColor = colors.buttonStroke,
  ...rest
}: {
  value: string;
  onChangeText: (v: string) => void;
  placeholder: string;
  icon?: ReactNode;
  strokeColor?: string;
  keyboardType?: "email-address";
  autoCapitalize?: "none" | "words";
  onSubmitEditing?: () => void;
}) {
  return (
    <View
      className="flex-row items-center"
      style={{ gap: 12, paddingHorizontal: 16, paddingVertical: 12, backgroundColor: colors.uiPrimary, borderWidth: 1, borderColor: strokeColor, borderRadius: 2 }}
    >
      {icon}
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.textGrey}
        autoCorrect={false}
        {...rest}
        style={singleLineInputStyle({ flex: 1, fontFamily: "Brockmann-Medium", fontSize: 12, lineHeight: 20, color: colors.textPrimary, padding: 0 })}
      />
    </View>
  );
}

function SmallBrandButton({ label, onPress, flex }: { label: string; onPress: () => void; flex?: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      className="items-center justify-center active:opacity-80"
      style={{ backgroundColor: colors.brand, borderRadius: 2, paddingHorizontal: 8, paddingVertical: 4, alignSelf: flex ? undefined : "stretch" }}
    >
      <Text className="font-brockmann-medium" style={{ fontSize: 12, lineHeight: 20, textAlign: "center" }}>
        {label}
      </Text>
    </Pressable>
  );
}

// The whole draft-setup flow (launcher, person/year/special pick, players, categories, create).
// Used on its own screen (app/draft/new.tsx) and inside the Home screen's "Draft Setup" tab.
export function DraftSetupFlow({ leagueId }: { leagueId?: string }) {
  const router = useRouter();
  const { user } = useAuth();
  const { league } = useLeague(leagueId);
  const { members } = useLeagueMembers(leagueId);

  const [view, setView] = useState<View_>("landing");
  const [theme, setTheme] = useState<SetupTheme | null>(null);
  const [option, setOption] = useState("");
  const [optionLabel, setOptionLabel] = useState("");
  // picture shown next to "SETTING UP": a TMDB person photo or a special-draft photo
  const [optionImage, setOptionImage] = useState<{ profilePath?: string | null; url?: string | null } | null>(null);
  // two different people can share a name, so highlight the chosen row by id
  const [pickedPersonId, setPickedPersonId] = useState<number | null>(null);

  // pick screens
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<PersonResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [specDrafts, setSpecDrafts] = useState<SpecDraftOption[]>([]);
  const [specLoading, setSpecLoading] = useState(true);

  // setup
  const [hostName, setHostName] = useState("");
  const [emails, setEmails] = useState<string[]>([]);
  const [emailInput, setEmailInput] = useState("");
  // Local (pass-the-phone) mode: everyone shares this phone, so players are just names (plus optional AI players).
  const [mode, setMode] = useState<"online" | "local">("online");
  const [localPlayers, setLocalPlayers] = useState<{ name: string; isAI: boolean }[]>([]);
  const [nameInput, setNameInput] = useState("");
  const [categoryOptions, setCategoryOptions] = useState<CategoryOption[]>([]);
  // real counts per category (from the server / cache); anything missing falls back to an estimate
  const [loadingCategories, setLoadingCategories] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);

  const isLocal = mode === "local";
  // "Who can join?" for an online draft: friends I invite (default) or open to the public.
  const openSetup = useOpenGameSetup(user?.id, !!leagueId);
  const isOpen = !isLocal && openSetup.isOpen;
  // A public game needs enough movies for every seat.
  const playerCount = isOpen ? openSetup.settings.seats : Math.max((isLocal ? localPlayers.length : emails.length) + 1, 2);

  useEffect(() => {
    if (!user) return;
    supabase
      .from("profiles")
      .select("name")
      .eq("id", user.id)
      .maybeSingle()
      .then(({ data }) => setHostName(data?.name || user.email || "Host"));
  }, [user]);

  // Special drafts (same list as the website's home page).
  useEffect(() => {
    fetchSpecDrafts()
      .then((d) => setSpecDrafts(d))
      .catch(() => setSpecDrafts([]))
      .finally(() => setSpecLoading(false));
  }, []);

  // Person search (debounced), shows after any text like the website.
  useEffect(() => {
    if (view !== "people" || query.trim().length < 1) {
      setPeople([]);
      return;
    }
    setSearching(true);
    const t = setTimeout(() => {
      searchPeople(query)
        .then((r) => setPeople(r.slice(0, 10)))
        .catch(() => setPeople([]))
        .finally(() => setSearching(false));
    }, 350);
    return () => clearTimeout(t);
  }, [view, query]);

  // Category list once we reach the setup step.
  useEffect(() => {
    if (view !== "setup" || !theme || !option) return;
    setLoadingCategories(true);
    setSelected(new Set());
    fetchCategoryOptions(theme, option)
      .then(setCategoryOptions)
      .catch(() => setCategoryOptions([]))
      .finally(() => setLoadingCategories(false));
  }, [view, theme, option]);

  const { analysis, analyzing, countFor, isEstimate, disabledReason } = useCategoryCounts(view === "setup" ? theme : null, option, categoryOptions, playerCount);

  // Drop selections that became unavailable (e.g. more players were added).
  useEffect(() => {
    setSelected((cur) => {
      const next = new Set([...cur].filter((n) => {
        const c = categoryOptions.find((x) => x.name === n);
        return c ? !disabledReason(c) : false;
      }));
      return next.size === cur.size ? cur : next;
    });
  }, [analysis, playerCount, categoryOptions]);

  const sortedCategories = useMemo(() => sortCategories(categoryOptions, theme), [categoryOptions, theme]);

  const addEmail = (raw: string) => {
    const email = raw.trim().toLowerCase();
    if (!EMAIL_REGEX.test(email) || emails.includes(email) || email === user?.email?.toLowerCase()) return false;
    setEmails((prev) => [...prev, email]);
    return true;
  };

  const hostLabel = hostName || "You";
  const addLocalPlayer = (raw: string) => {
    const name = raw.trim();
    if (!name) return false;
    const taken = [hostLabel, ...localPlayers.map((p) => p.name)].map((n) => n.toLowerCase());
    if (taken.includes(name.toLowerCase())) {
      showAlert("Name already used", "Each player needs a different name.");
      return false;
    }
    setLocalPlayers((prev) => [...prev, { name, isAI: false }]);
    return true;
  };
  const addAIPlayer = () => {
    const [name] = pickAINames(1, [hostLabel, ...localPlayers.map((p) => p.name)]);
    if (!name) return;
    setLocalPlayers((prev) => [...prev, { name, isAI: true }]);
  };

  const leagueSuggestions = useMemo(
    () =>
      members
        .filter((m) => m.user_id !== user?.id && m.profile?.email && !emails.includes(m.profile.email.toLowerCase()))
        .map((m) => ({ email: m.profile!.email!, label: m.profile?.name ?? m.profile!.email! })),
    [members, emails, user?.id],
  );

  const toggleCategory = (c: CategoryOption) => {
    if (disabledReason(c)) return;
    setSelected((cur) => {
      const next = new Set(cur);
      if (next.has(c.name)) next.delete(c.name);
      else next.add(c.name);
      return next;
    });
  };

  // Only a local draft needs a second player up front; an online draft can fill up later through its join code.
  const needsPlayers = isLocal && localPlayers.length === 0;

  const create = async () => {
    if (!user || !theme || creating) return;
    if (selected.size === 0) {
      showAlert("Error", "Please select at least one category");
      return;
    }
    if (isLocal) {
      if (localPlayers.length === 0) {
        showAlert("Add players", "Add at least one other player (or an AI player) to start the draft.");
        return;
      }
      const cats = sortedCategories.map((c) => c.name).filter((n) => selected.has(n));
      router.push({
        pathname: "/draft/local",
        params: {
          theme,
          option,
          optionLabel,
          categories: JSON.stringify(cats),
          players: JSON.stringify([{ name: hostLabel, isAI: false }, ...localPlayers]),
        },
      });
      return;
    }
    // Open to the public: no email list. The game is listed for anyone to join.
    if (isOpen) {
      const problem = openSetup.problem();
      if (problem) {
        showAlert("Almost there", problem);
        return;
      }
      setCreating(true);
      try {
        const { seats, clock, rated } = openSetup.settings;
        const draftId = await createOpenGame({
          title: theme === "people" ? `${option} filmography` : optionLabel,
          theme,
          option,
          categories: sortedCategories.map((c) => c.name).filter((n) => selected.has(n)),
          seats,
          pickClockSeconds: clock,
          rated,
          startAt: startDate(openSetup.settings),
        });
        router.replace(`/draft/${draftId}`);
      } catch (e) {
        setCreating(false);
        showAlert("Could not open the game", e instanceof Error ? e.message : "Please try again.");
      }
      return;
    }
    setCreating(true);
    try {
      const cats = sortedCategories.map((c) => c.name).filter((n) => selected.has(n));
      const draftId = await createMultiplayerDraft({
        userId: user.id,
        hostName,
        theme,
        option,
        optionLabel,
        categories: cats,
        emails,
        leagueId,
      });
      router.replace(`/draft/${draftId}`);
    } catch (e) {
      setCreating(false);
      showAlert("Could not create the draft", e instanceof Error ? e.message : "Please try again.");
    }
  };

  const beginSetup = (t: SetupTheme, opt: string, label: string, image: typeof optionImage) => {
    setTheme(t);
    setOption(opt);
    setOptionLabel(label);
    setOptionImage(image);
    setView("setup");
  };

  // Open a pick screen with a clean slate.
  const openPick = (v: "people" | "year" | "spec") => {
    setTheme(v === "people" ? "people" : v === "year" ? "year" : "spec-draft");
    setOption("");
    setOptionLabel("");
    setOptionImage(null);
    setPickedPersonId(null);
    setQuery("");
    setView(v);
  };

  // No Back buttons: swipe right to step back (setup -> its pick screen -> landing).
  const backTarget = (): View_ | null =>
    view === "setup" ? (theme === "people" ? "people" : theme === "year" ? "year" : "spec") : view === "landing" ? null : "landing";
  const backRef = useRef(backTarget);
  backRef.current = backTarget;
  const swipeBack = useRef(
    PanResponder.create({
      // Only claim clearly-horizontal drags, so taps and vertical scrolling keep working.
      onMoveShouldSetPanResponderCapture: (_e, g) => backRef.current() !== null && g.dx > 16 && g.dx > Math.abs(g.dy) * 2,
      onPanResponderRelease: (_e, g) => {
        const target = backRef.current();
        if (target && (g.dx > 70 || (g.dx > 40 && g.vx > 0.4))) setView(target);
      },
    }),
  ).current;

  // Stable handlers for the memoised person rows (they read the latest state through a ref).
  const personActions = useRef({ confirm: (_p: PersonResult) => {} });
  personActions.current.confirm = (p) => beginSetup("people", p.name, p.name, { profilePath: p.profile_path });
  const pickedRef = useRef<number | null>(null);
  pickedRef.current = pickedPersonId;
  const selectPerson = useCallback((p: PersonResult) => {
    // tapping the chosen person again un-chooses them (Confirm slides shut)
    const unpick = pickedRef.current === p.id;
    setPickedPersonId(unpick ? null : p.id);
    setOption(unpick ? "" : p.name);
    setOptionLabel(unpick ? "" : p.name);
    setOptionImage(unpick ? null : { profilePath: p.profile_path });
  }, []);
  const confirmPerson = useCallback((p: PersonResult) => personActions.current.confirm(p), []);

  // Year confirm: the gold Confirm is unmasked (revealed from the purple button's edge) as that
  // button slides left, 150ms ease in-out. confirmW is the Confirm button's natural width, measured once.
  const [confirmW, setConfirmW] = useState<number | null>(null);
  const [confirmReady, setConfirmReady] = useState(false);
  const reveal = useRef(new Animated.Value(0)).current;
  // layout effect so the slide starts in the same frame the year turns purple (no pause)
  useLayoutEffect(() => {
    reveal.stopAnimation();
    reveal.setValue(0);
    setConfirmReady(false);
    if (!option || confirmW === null) return;
    Animated.timing(reveal, {
      toValue: 1,
      duration: 150,
      easing: Easing.inOut(Easing.ease),
      useNativeDriver: false, // animates width, which the native driver can't do
    }).start(({ finished }) => finished && setConfirmReady(true));
  }, [option, confirmW, reveal]);

  // Which way the screen pushes: forward (deeper stage) comes in from the right, back from the left.
  const prevView = useRef(view);
  const hasMounted = useRef(false);
  const stageDir: 1 | -1 = (STAGE_DEPTH[view] ?? 0) >= (STAGE_DEPTH[prevView.current] ?? 0) ? 1 : -1;
  const animateStage = hasMounted.current;
  useEffect(() => {
    prevView.current = view;
    hasMounted.current = true;
  }, [view]);

  const leagueBanner = league && (
    <View className="flex-row items-start gap-3 rounded-card bg-greyscale-purp-900 px-4 py-3" style={{ borderWidth: 1, borderColor: "rgba(104,10,255,0.35)" }}>
      <Trophy size={20} color={colors.brand} />
      <Text className="flex-1 text-sm leading-[18px]">
        This draft will be added to <Text className="font-brockmann-semibold">{league.name}</Text>.
      </Text>
    </View>
  );

  const draftTitle = theme === "spec-draft" ? optionLabel : `${optionLabel} DRAFT`;
  // A year draft's picture is that year's Best Picture still, where a filmography draft has the portrait.
  const yearStill = theme === "year" ? bestPictureStill(option) : null;

  return (
    <View style={{ gap: 24, minHeight: 520 }} {...swipeBack.panHandlers}>
      {leagueBanner}

      <StageTransition key={view} dir={stageDir} animate={animateStage} style={{ gap: 24 }}>
      {/* 1. Landing: Create Your Own Draft */}
      {view === "landing" && (
        <View style={{ gap: 24, paddingHorizontal: 8 }}>
          <Heading center>Create Your Own Draft</Heading>
          <View style={{ gap: 8 }}>
            <LandingButton icon={<PersonIcon size={24} color={colors.textPrimary} />} label="Draft by Person" onPress={() => openPick("people")} />
            <LandingButton icon={<CalendarIcon size={24} color={colors.textPrimary} />} label="Draft by Year" onPress={() => openPick("year")} />
            <LandingButton icon={<FilmReelIcon size={24} color={colors.textPrimary} />} label="Themed Draft" onPress={() => openPick("spec")} />
          </View>
        </View>
      )}

      {/* 2. Person search */}
      {view === "people" && (
        <View style={{ gap: 16, paddingHorizontal: 8 }}>
          <View style={{ gap: 12 }}>
            <Heading icon={<PersonIcon size={24} color={colors.accent} />}>Search for a Person</Heading>
            <TypeField
              value={query}
              onChangeText={setQuery}
              placeholder="Search for actors, directors..."
              icon={<SearchIcon size={24} color={colors.textGrey} />}
            />
          </View>
          {searching && <Text className="text-sm text-greyscale-blue-300">Searching...</Text>}
          <View style={{ gap: 8 }}>
            {people.map((p) => (
              <PersonRow key={p.id} p={p} on={pickedPersonId === p.id} onSelect={selectPerson} onConfirm={confirmPerson} />
            ))}
            {!searching && query.trim().length >= 2 && people.length === 0 && <Text className="text-sm text-greyscale-blue-300">No people found</Text>}
          </View>
        </View>
      )}

      {/* 3. Year list */}
      {view === "year" && (
        <View style={{ gap: 16, paddingHorizontal: 8 }}>
          <Heading icon={<CalendarIcon size={24} color={colors.accent} />}>Select a Year</Heading>
          {/* hidden copy of the Confirm button, only to measure its natural width before any year is tapped */}
          <View
            pointerEvents="none"
            style={{ position: "absolute", opacity: 0, height: 36, paddingHorizontal: 12, justifyContent: "center" }}
            onLayout={(e) => confirmW === null && setConfirmW(e.nativeEvent.layout.width)}
          >
            <Text className="font-brockmann-medium" style={{ fontSize: 14, lineHeight: 20 }}>
              Confirm
            </Text>
          </View>
          <View style={{ gap: 8 }}>
            {SETUP_YEARS.map((y) => {
              const on = option === y;
              // Figma "year selected": the chosen year turns purple and slides left (150ms,
              // via LayoutAnimation so both phones animate alike) while a gold Confirm simply appears.
              return (
                <View key={y} className="flex-row items-center" style={{ height: 36 }}>
                  <Pressable
                    onPress={() => {
                      if (on) return;
                      LayoutAnimation.configureNext({
                        duration: 150,
                        update: { type: "easeInEaseOut" },
                      });
                      setOption(y);
                      setOptionLabel(y);
                      setOptionImage(null);
                    }}
                    className="flex-1 items-center justify-center"
                    style={{
                      height: 36,
                      minWidth: 80,
                      borderRadius: 6,
                      paddingHorizontal: on ? 18 : 24,
                      backgroundColor: on ? colors.brand : colors.uiPrimary,
                      borderWidth: on ? 0 : 0.5,
                      borderColor: colors.buttonStroke,
                    }}
                  >
                    <Text className="font-brockmann-medium" style={{ fontSize: 14, lineHeight: 20, textAlign: "center" }}>
                      {y}
                    </Text>
                  </Pressable>
                  {on && (
                    <>
                      <Animated.View
                        style={{
                          overflow: "hidden",
                          alignItems: "flex-end",
                          width: confirmW === null ? 0 : reveal.interpolate({ inputRange: [0, 1], outputRange: [0, confirmW + 8] }),
                        }}
                      >
                        <Pressable
                          onPress={() => beginSetup("year", y, y, null)}
                          accessibilityRole="button"
                          disabled={!confirmReady}
                          className="items-center justify-center active:opacity-80"
                          style={{ width: (confirmW ?? 0) + 8, height: 36, paddingLeft: 8 }}
                        >
                          <View className="items-center justify-center" style={{ alignSelf: "stretch", flex: 1, borderRadius: 6, backgroundColor: colors.gold }}>
                            <Text className="font-brockmann-medium" numberOfLines={1} style={{ color: colors.goldText, fontSize: 14, lineHeight: 20 }}>
                              Confirm
                            </Text>
                          </View>
                        </Pressable>
                      </Animated.View>
                    </>
                  )}
                </View>
              );
            })}
          </View>
        </View>
      )}

      {/* 4. Themed (special) drafts */}
      {view === "spec" && (
        <View style={{ gap: 16, paddingHorizontal: 8 }}>
          <Heading center>Start a Special Draft!</Heading>
          {specLoading ? (
            <Text className="text-center text-sm">Loading special drafts...</Text>
          ) : specDrafts.length === 0 ? (
            <Text className="text-center text-sm text-greyscale-blue-300">No special drafts available.</Text>
          ) : (
            <View style={{ gap: 8 }}>
              {specDrafts.map((s) => (
                <View
                  key={s.id}
                  className="flex-row"
                  style={{ height: 192, gap: 16, padding: 16, backgroundColor: colors.uiPrimary, borderWidth: 1, borderColor: colors.itemStroke, borderRadius: 6 }}
                >
                  {s.photo_url ? (
                    <Image source={{ uri: s.photo_url }} style={{ flex: 1, height: "100%", borderRadius: 3 }} contentFit="cover" />
                  ) : (
                    <View style={{ flex: 1, height: "100%", borderRadius: 3, backgroundColor: "#2C2B2D", alignItems: "center", justifyContent: "center" }}>
                      <Film size={32} color={colors.textGrey} />
                    </View>
                  )}
                  <View className="flex-1 justify-between">
                    <View style={{ gap: 8 }}>
                      <Text className="font-brockmann-semibold" numberOfLines={3} style={{ fontSize: 18, lineHeight: 24, letterSpacing: 0.36 }}>
                        {s.name}
                      </Text>
                      {!!s.description && (
                        <Text numberOfLines={3} style={{ fontSize: 12, lineHeight: 20 }}>
                          {s.description}
                        </Text>
                      )}
                    </View>
                    <SmallBrandButton label="Begin Setup" onPress={() => beginSetup("spec-draft", s.id, s.name, { url: s.photo_url })} />
                  </View>
                </View>
              ))}
            </View>
          )}
        </View>
      )}

      {/* 5. Setup form */}
      {view === "setup" && (
        <>
          {/* Draft Title */}
          <View className="flex-row" style={{ gap: 16, padding: 8 }}>
            {optionImage?.profilePath ? (
              <ActorPortrait profilePath={optionImage.profilePath} name={optionLabel} px={64} radius={12} />
            ) : optionImage?.url || yearStill ? (
              <Image source={{ uri: optionImage?.url || yearStill! }} style={{ width: 64, height: 64, borderRadius: 12 }} contentFit="cover" />
            ) : (
              <View style={{ width: 64, height: 64, borderRadius: 12, backgroundColor: "#2C2B2D", alignItems: "center", justifyContent: "center" }}>
                {theme === "year" ? <CalendarIcon size={28} color={colors.textGrey} /> : <FilmReelIcon size={28} color={colors.textGrey} />}
              </View>
            )}
            <View className="flex-1 justify-center" style={{ gap: 4 }}>
              <Text className="font-brockmann-bold" style={{ fontSize: 20, lineHeight: 26, letterSpacing: 0.8, color: "#A496FF" }}>
                SETTING UP
              </Text>
              <Text className="font-chaney uppercase" style={{ fontSize: 28, lineHeight: 28 }}>
                {draftTitle}
              </Text>
            </View>
          </View>

          {/* Select Draft Mode */}
          <View style={{ gap: 16, padding: 8 }}>
            <Heading center>Select A Mode</Heading>
            <View className="flex-row" style={{ gap: 8 }}>
              <ModeTile active={isLocal} icon={<PersonIcon size={24} color={colors.textPrimary} />} label="Local Draft" onPress={() => setMode("local")} />
              <ModeTile active={!isLocal} icon={<MultiPersonIcon size={24} color={colors.textPrimary} />} label="Play Online" onPress={() => setMode("online")} />
            </View>
          </View>

          {/* Who can join? (online drafts, while public play is open) */}
          {!isLocal && openSetup.offered && (
            <View style={{ gap: 16, padding: 8 }}>
              <Heading center>Who can join?</Heading>
              <View className="flex-row" style={{ gap: 8 }}>
                <ModeTile active={!isOpen} icon={<EmailIcon size={24} color={colors.textPrimary} />} label="Private" onPress={() => openSetup.setWantsOpen(false)} />
                <ModeTile active={isOpen} disabled={!!leagueId} icon={<Globe size={24} color={colors.textPrimary} />} label="Public" onPress={() => openSetup.setWantsOpen(true)} />
              </View>
              <Text className="text-center text-greyscale-blue-300" style={{ fontSize: 12, lineHeight: 20 }}>
                {leagueId
                  ? "League drafts are for league members, so they can't be opened to the public."
                  : isOpen
                    ? "Anyone can join, and sees your public player name. Press Start when you're ready, or set a start time."
                    : "Only people you invite or give the join code to can join."}
              </Text>
              {isOpen && <OpenGameSettingsPanel setup={openSetup} />}
            </View>
          )}

          {/* Add Players */}
          {!isOpen && (
            <View style={{ gap: 12, padding: 8 }}>
              <View style={{ gap: 12 }}>
                <Heading semibold icon={<MultiPersonIcon size={24} color={colors.accent} />}>
                  Add Participants
                </Heading>
                <View className="flex-row items-stretch" style={{ gap: 8 }}>
                  <View className="flex-1">
                    {isLocal ? (
                      <TypeField
                        value={nameInput}
                        onChangeText={setNameInput}
                        onSubmitEditing={() => addLocalPlayer(nameInput) && setNameInput("")}
                        autoCapitalize="words"
                        placeholder="Enter player name..."
                        strokeColor={colors.textGrey}
                      />
                    ) : (
                      <TypeField
                        value={emailInput}
                        onChangeText={setEmailInput}
                        onSubmitEditing={() => addEmail(emailInput) && setEmailInput("")}
                        keyboardType="email-address"
                        autoCapitalize="none"
                        placeholder="Enter participant email..."
                        strokeColor={colors.textGrey}
                      />
                    )}
                  </View>
                  <Pressable
                    onPress={() => (isLocal ? addLocalPlayer(nameInput) && setNameInput("") : addEmail(emailInput) && setEmailInput(""))}
                    className="items-center justify-center active:opacity-80"
                    style={{ backgroundColor: colors.brand, borderRadius: 2, paddingHorizontal: 8, paddingVertical: 4 }}
                  >
                    <Text className="font-brockmann-medium" style={{ fontSize: 12, lineHeight: 20 }}>
                      Add
                    </Text>
                  </Pressable>
                </View>
              </View>

              {isLocal && (
                <Pressable
                  onPress={addAIPlayer}
                  className="flex-row items-center self-start active:opacity-80"
                  style={{ gap: 6, borderRadius: 4, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: colors.uiPrimary, borderWidth: 1, borderColor: colors.brand }}
                >
                  <PersonIcon size={14} color={colors.accent} />
                  <Text className="font-brockmann-medium" style={{ fontSize: 12, lineHeight: 20 }}>
                    Add AI player
                  </Text>
                </Pressable>
              )}

              {!isLocal && leagueSuggestions.length > 0 && (
                <View style={{ gap: 8 }}>
                  <Text className="font-brockmann-medium text-xs uppercase text-greyscale-blue-400" style={{ letterSpacing: 1.8 }}>
                    League members
                  </Text>
                  <View className="flex-row flex-wrap" style={{ gap: 8 }}>
                    {leagueSuggestions.map((m) => (
                      <Pressable
                        key={m.email}
                        onPress={() => addEmail(m.email)}
                        className="flex-row items-center"
                        style={{ gap: 6, borderRadius: 4, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: colors.uiPrimary, borderWidth: 1, borderColor: colors.brand }}
                      >
                        <MultiPersonIcon size={14} color={colors.accent} />
                        <Text className="font-brockmann-medium" style={{ fontSize: 12, lineHeight: 20 }}>
                          {m.label}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              )}

              {/* Notice */}
              <View className="flex-row items-center" style={{ gap: 8, padding: 16, borderRadius: 4, backgroundColor: TEAL.bg, borderWidth: 1, borderColor: TEAL.border }}>
                {isLocal ? <PersonIcon size={24} color={TEAL.text} /> : <EmailIcon size={24} color={TEAL.text} />}
                <Text className="flex-1" style={{ color: TEAL.text, fontSize: 12, lineHeight: 20 }}>
                  <Text className="font-brockmann-bold" style={{ color: TEAL.text, fontSize: 14, lineHeight: 20 }}>
                    {isLocal ? "Local Mode:" : "Multiplayer Mode:"}
                  </Text>
                  <Text className="font-brockmann-medium" style={{ color: TEAL.text, fontSize: 12, lineHeight: 20 }}>
                    {isLocal
                      ? " Everyone plays on this phone. Add each player's name and pass it around, or add AI players."
                      : " Invite friends by email now, or skip this and share the join code from the lobby. Anyone can join with it before the draft starts."}
                  </Text>
                </Text>
              </View>

              <View style={{ gap: 12 }}>
                <Text style={{ fontSize: 16, lineHeight: 24 }}>Participants ({(isLocal ? localPlayers.length : emails.length) + 1}):</Text>
                <View className="flex-row flex-wrap" style={{ gap: 8 }}>
                  <View className="flex-row items-center" style={{ gap: 8, paddingVertical: 8, paddingHorizontal: 16, borderRadius: 4, backgroundColor: colors.brand }}>
                    <Text className="font-brockmann-medium" style={{ fontSize: 12, lineHeight: 20 }}>
                      {hostName || "You"} (Host)
                    </Text>
                  </View>
                  {isLocal &&
                    localPlayers.map((p) => (
                      <View key={p.name} className="flex-row items-center" style={{ gap: 8, paddingVertical: 8, paddingLeft: 16, paddingRight: 10, borderRadius: 4, backgroundColor: colors.brand }}>
                        <Text className="shrink font-brockmann-medium" style={{ fontSize: 12, lineHeight: 20 }}>
                          {p.name}
                          {p.isAI ? " (AI)" : ""}
                        </Text>
                        <Pressable onPress={() => setLocalPlayers((prev) => prev.filter((x) => x.name !== p.name))} hitSlop={8} accessibilityLabel={`Remove ${p.name}`}>
                          <TrashIcon size={16} color={colors.textPrimary} />
                        </Pressable>
                      </View>
                    ))}
                  {!isLocal && emails.map((email) => (
                    <View key={email} className="flex-row items-center" style={{ gap: 8, paddingVertical: 8, paddingLeft: 16, paddingRight: 10, borderRadius: 4, backgroundColor: colors.brand }}>
                      <Text className="shrink font-brockmann-medium" style={{ fontSize: 12, lineHeight: 20 }}>
                        {email}
                      </Text>
                      <Pressable onPress={() => setEmails((prev) => prev.filter((x) => x !== email))} hitSlop={8} accessibilityLabel={`Remove ${email}`}>
                        <TrashIcon size={16} color={colors.textPrimary} />
                      </Pressable>
                    </View>
                  ))}
                </View>
              </View>
            </View>
          )}

          {/* Select Categories */}
          <View style={{ gap: 12, padding: 8 }}>
            <Heading semibold icon={<CheckboxIcon size={24} color={colors.accent} />}>
              Choose Categories
            </Heading>
            {(loadingCategories || (analyzing && analysis.size === 0)) && (
              <View className="flex-row items-center" style={{ gap: 8 }}>
                <ActivityIndicator color={colors.brand} size="small" />
                <Text className="text-xs text-greyscale-blue-300">{loadingCategories ? "Loading categories…" : "Counting movies…"}</Text>
              </View>
            )}
            <CategoryChecklist
              categories={sortedCategories}
              selected={selected}
              onToggle={toggleCategory}
              playerCount={playerCount}
              showCounts={theme !== "year"}
              countFor={countFor}
              isEstimate={isEstimate}
              disabledReason={disabledReason}
            />
          </View>

          {/* Create */}
          <View className="items-center" style={{ gap: 8 }}>
            <Pressable
              onPress={create}
              disabled={creating || selected.size === 0 || needsPlayers}
              className="items-center justify-center"
              style={{
                backgroundColor: colors.gold,
                borderRadius: 2,
                paddingHorizontal: 18,
                paddingVertical: 8,
                opacity: creating || selected.size === 0 || needsPlayers ? 0.5 : 1,
              }}
            >
              {creating ? (
                <ActivityIndicator color={colors.goldText} />
              ) : (
                <Text className="font-brockmann-semibold" style={{ color: colors.goldText, fontSize: 14, lineHeight: 20, letterSpacing: 0.28 }}>
                  {isLocal ? "Start Draft" : isOpen ? "Open the Game" : "Create Multiplayer Draft"}
                </Text>
              )}
            </Pressable>
            {needsPlayers && (
              <Text className="text-center text-xs text-greyscale-blue-400">Add at least one more player or an AI player to start the draft.</Text>
            )}
          </View>
        </>
      )}
      </StageTransition>
    </View>
  );
}

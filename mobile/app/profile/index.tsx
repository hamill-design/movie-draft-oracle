import { useNavSpace } from "../../lib/navSpace";
import { useCallback, useMemo, useState } from "react";
import { Pressable, RefreshControl, ScrollView, View } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { ArrowRight, Plus } from "lucide-react-native";
import { useUserLeagues } from "../../hooks/useLeagues";
import { useMyDrafts, type MyDraft } from "../../hooks/useMyDrafts";
import { getQuarter, quarterId, quarterLabel, parseQuarterId, compareQuartersDesc } from "../../lib/seasons";
import { colors } from "../../lib/theme";
import { DraftImage } from "../../components/PublicDraftCard";
import { SelectSheet } from "../../components/SelectSheet";
import { CalendarIcon, PersonIcon, SettingsIcon, TrashIcon, TrophyIcon } from "../../components/icons";
import { Text } from "../../components/ui";
import { showAlert } from "../../lib/alert";

// Profile, from the Figma "profile" frame: PROFILE with a gear (opens account settings, where Sign Out lives),
// My Leagues, and Saved Drafts with a season filter. The header and footer come from the shared app frame.

const TEAL_900 = "#00291E";
const TEAL_200 = "#B2FFEA";
const TEAL_500 = "#0AFFBE";

function Chip({ label, bg, border, color }: { label: string; bg: string; border?: string; color: string }) {
  return (
    <View style={{ backgroundColor: bg, borderRadius: 9999, paddingHorizontal: 12, paddingVertical: 4, borderWidth: border ? 0.5 : 0, borderColor: border }}>
      <Text className="font-brockmann-semibold" style={{ fontSize: 10, lineHeight: 14, color }}>
        {label}
      </Text>
    </View>
  );
}

function Detail({ icon, label }: { icon: React.ReactNode; label: string }) {
  return (
    <View className="flex-row items-center" style={{ gap: 4 }}>
      {icon}
      <Text className="font-brockmann-medium text-greyscale-blue-300" style={{ fontSize: 12, lineHeight: 20 }}>
        {label}
      </Text>
    </View>
  );
}

function SavedDraft({ draft, onOpen, onDelete }: { draft: MyDraft; onOpen: () => void; onDelete: () => void }) {
  // A pass-the-phone draft that was left unfinished can't be resumed yet, so it only offers Delete.
  const canOpen = draft.isComplete || draft.isMultiplayer;
  const canDelete = draft.role !== "guest" && !draft.leagueId;
  return (
    <View
      style={{
        backgroundColor: colors.uiPrimary,
        borderWidth: 1,
        borderColor: colors.itemStroke,
        borderRadius: 8,
        padding: 18,
        gap: 16,
        boxShadow: "0px 1px 1px rgba(0,0,0,0.05)",
      }}
    >
      <View className="flex-row" style={{ gap: 12 }}>
        <DraftImage game={draft} size={64} />
        <View className="flex-1" style={{ gap: 8 }}>
          <Text className="font-brockmann-semibold" style={{ fontSize: 18, lineHeight: 24 }} numberOfLines={2}>
            {draft.displayName}
          </Text>
          <View className="flex-row flex-wrap" style={{ gap: 6 }}>
            {draft.isMultiplayer ? (
              <Chip label="Multiplayer" bg={TEAL_900} border={TEAL_200} color={TEAL_200} />
            ) : (
              <Chip label="Local" bg={colors.purple800} border="#EDEBFF" color="#EDEBFF" />
            )}
            {draft.isComplete && <Chip label="Complete" bg={TEAL_500} color={colors.uiPrimary} />}
          </View>
        </View>
      </View>

      <View className="flex-row flex-wrap items-center" style={{ columnGap: 16, rowGap: 8 }}>
        <Detail icon={<CalendarIcon size={16} color={colors.textGrey} />} label={new Date(draft.createdAt).toLocaleDateString()} />
        <Detail icon={<PersonIcon size={16} color={colors.textGrey} />} label={`${draft.playerCount} players`} />
        <Detail icon={<TrophyIcon size={16} color={colors.textGrey} />} label={`${draft.categories.length} categories`} />
      </View>

      <View style={{ gap: 8 }}>
        {canOpen && (
          <Pressable
            onPress={onOpen}
            accessibilityRole="button"
            className="items-center active:opacity-80"
            style={{ backgroundColor: colors.brand, borderRadius: 2, paddingHorizontal: 18, paddingVertical: 8 }}
          >
            <Text className="font-brockmann-semibold" style={{ fontSize: 14, lineHeight: 20, letterSpacing: 0.28 }}>
              {draft.isComplete ? "View Draft" : "Continue Draft"}
            </Text>
          </Pressable>
        )}
        {canDelete && (
          <Pressable
            onPress={onDelete}
            accessibilityRole="button"
            accessibilityLabel="Delete draft"
            className="flex-row items-center self-end active:opacity-70"
            style={{ gap: 8, paddingHorizontal: 12, paddingVertical: 8 }}
          >
            <TrashIcon size={16} color={colors.textGrey} />
            <Text className="font-brockmann-medium text-greyscale-blue-300" style={{ fontSize: 12, lineHeight: 20 }}>
              Delete
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

export default function Profile() {
  const navSpace = useNavSpace();
  const router = useRouter();
  const { leagues, loading: leaguesLoading, refetch: refetchLeagues } = useUserLeagues();
  const { drafts, loading: draftsLoading, error: draftsError, refetch: refetchDrafts, deleteDraft } = useMyDrafts();
  const [season, setSeason] = useState("all");
  const [refreshing, setRefreshing] = useState(false);

  // Come back to fresh numbers after creating a league or finishing a draft.
  useFocusEffect(
    useCallback(() => {
      refetchLeagues();
      refetchDrafts();
    }, [refetchLeagues, refetchDrafts]),
  );

  const onRefresh = async () => {
    setRefreshing(true);
    await Promise.all([refetchLeagues(), refetchDrafts()]);
    setRefreshing(false);
  };

  // Seasons are calendar quarters (Q1 = Jan–Mar ...), worked out from each draft's date.
  const seasonOptions = useMemo(() => {
    const ids = new Set<string>();
    for (const d of drafts) if (d.createdAt) ids.add(quarterId(getQuarter(d.createdAt)));
    const sorted = Array.from(ids).map(parseQuarterId).sort(compareQuartersDesc);
    return [{ value: "all", label: "All Seasons" }, ...sorted.map((q) => ({ value: quarterId(q), label: quarterLabel(q) }))];
  }, [drafts]);

  const shown = useMemo(
    () => (season === "all" ? drafts : drafts.filter((d) => d.createdAt && quarterId(getQuarter(d.createdAt)) === season)),
    [drafts, season],
  );

  const open = (d: MyDraft) => router.push((d.isComplete ? `/final-scores/${d.id}` : `/draft/${d.id}`) as never);

  const confirmDelete = (d: MyDraft) =>
    showAlert("Delete this draft?", "This permanently deletes the draft and all of its picks.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: async () => {
          const ok = await deleteDraft(d.id);
          if (!ok) showAlert("Could not delete", "Something went wrong. Please try again.");
        },
      },
    ]);

  return (
    <ScrollView
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brand} />}
      contentContainerStyle={{ paddingHorizontal: 8, paddingTop: 20, paddingBottom: 32 + navSpace, gap: 24 }}
    >
      {/* Title + settings gear */}
      <View className="flex-row items-center justify-between" style={{ paddingHorizontal: 8 }}>
        <Text className="font-chaney" style={{ fontSize: 28, lineHeight: 28 }}>
          PROFILE
        </Text>
        <Pressable
          onPress={() => router.push("/profile/account" as never)}
          accessibilityRole="button"
          accessibilityLabel="Account settings"
          hitSlop={12}
          className="items-center justify-center active:opacity-70"
          style={{ width: 24, height: 24 }}
        >
          <SettingsIcon size={22} color={colors.textPrimary} />
        </Pressable>
      </View>

      {/* My Leagues */}
      <View style={{ padding: 8, gap: 24 }}>
        <View className="flex-row items-center justify-between" style={{ gap: 8 }}>
          <Text className="flex-1 font-brockmann-semibold" style={{ fontSize: 18, lineHeight: 24 }}>
            My Leagues
          </Text>
          <Pressable
            onPress={() => router.push("/league/create")}
            accessibilityRole="button"
            className="flex-row items-center active:opacity-80"
            style={{ backgroundColor: colors.brand, borderRadius: 2, paddingHorizontal: 8, paddingVertical: 4, gap: 8 }}
          >
            <Text className="font-brockmann-medium" style={{ fontSize: 12, lineHeight: 20 }}>
              Create League
            </Text>
            <Plus size={14} color={colors.textPrimary} />
          </Pressable>
        </View>

        {leaguesLoading && leagues.length === 0 ? (
          <Text className="text-sm text-greyscale-blue-300">Loading leagues…</Text>
        ) : leagues.length === 0 ? (
          <Text className="text-sm leading-5 text-greyscale-blue-300">No leagues yet. Create one to compete with friends across multiple drafts.</Text>
        ) : (
          <View style={{ gap: 12 }}>
            {leagues.map((league) => (
              <Pressable
                key={league.id}
                onPress={() => router.push(`/league/${league.id}`)}
                className="flex-row items-center active:opacity-80"
                style={{ backgroundColor: colors.uiPrimary, borderWidth: 1, borderColor: colors.itemStroke, borderRadius: 8, paddingHorizontal: 18, paddingVertical: 16, gap: 16 }}
              >
                <View className="flex-1" style={{ gap: 2 }}>
                  <Text className="font-brockmann-medium" style={{ fontSize: 16, lineHeight: 22 }} numberOfLines={1}>
                    {league.name}
                  </Text>
                  <Text className="text-greyscale-blue-300" style={{ fontSize: 12, lineHeight: 20 }}>
                    <Text className="font-brockmann-bold text-greyscale-blue-300" style={{ fontSize: 14 }}>
                      {league.member_count ?? 0}
                    </Text>{" "}
                    members |{" "}
                    <Text className="font-brockmann-bold text-greyscale-blue-300" style={{ fontSize: 14 }}>
                      {league.draft_count ?? 0}
                    </Text>{" "}
                    drafts
                  </Text>
                </View>
                <View style={{ padding: 12 }}>
                  <ArrowRight size={24} color={colors.textPrimary} />
                </View>
              </Pressable>
            ))}
          </View>
        )}
      </View>

      {/* Saved Drafts */}
      <View style={{ padding: 8, gap: 16 }}>
        <View className="flex-row items-center justify-between" style={{ paddingHorizontal: 6, gap: 12 }}>
          <Text className="font-brockmann-bold" style={{ fontSize: 18, lineHeight: 24, letterSpacing: 0.72 }}>
            Saved Drafts
          </Text>
          {seasonOptions.length > 1 && (
            <SelectSheet compact title="Season" value={season} options={seasonOptions} onChange={setSeason} restingLabel="Previous Seasons" />
          )}
        </View>

        {draftsLoading && drafts.length === 0 ? (
          <Text className="text-sm text-greyscale-blue-300">Loading drafts…</Text>
        ) : draftsError && drafts.length === 0 ? (
          <Text className="text-sm leading-5 text-greyscale-blue-300">{draftsError}</Text>
        ) : shown.length === 0 ? (
          <Text className="text-sm leading-5 text-greyscale-blue-300">
            {drafts.length === 0 ? "No drafts yet. Tap + below to set one up." : "No drafts in this season."}
          </Text>
        ) : (
          <View style={{ gap: 16 }}>
            {shown.map((d) => (
              <SavedDraft key={d.id} draft={d} onOpen={() => open(d)} onDelete={() => confirmDelete(d)} />
            ))}
          </View>
        )}
      </View>
    </ScrollView>
  );
}

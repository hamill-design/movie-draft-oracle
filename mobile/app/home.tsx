import { useNavSpace } from "../lib/navSpace";
import { useEffect, useState } from "react";
import { KeyboardAvoidingView, Pressable, RefreshControl, ScrollView, TextInput, View } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useAuth } from "../contexts/AuthContext";
import { useMyProfile } from "../hooks/useMyProfile";
import { useOpenGames } from "../hooks/useOpenGames";
import { joinDraftByCode, joinPublicTable, validateJoinForm, type OpenGameRow } from "../lib/publicPlay";
import { colors } from "../lib/theme";
import { DraftSetupFlow } from "../components/DraftSetupFlow";
import { FigmaFilmReel } from "../components/figmaIcons";
import { PublicDraftCard } from "../components/PublicDraftCard";
import { SlidingTabs } from "../components/SlidingTabs";
import { Button, Field, Text } from "../components/ui";
import { showAlert } from "../lib/alert";

type Tab = "join" | "setup";

// The opening screen after sign-in (Figma "375w"): Join Game / Draft Setup tabs, a "Join A Draft" card for
// invite codes, and the list of public drafts to jump into.
export default function Home() {
  const navSpace = useNavSpace();
  const router = useRouter();
  const { user } = useAuth();
  const profile = useMyProfile();
  const { games, reload } = useOpenGames();

  const { tab: tabParam, t: tabStamp } = useLocalSearchParams<{ tab?: string; t?: string }>();
  const [tab, setTab] = useState<Tab>(tabParam === "setup" ? "setup" : "join");
  // The footer's + button sends ?tab=setup (with a timestamp so pressing it again still works).
  useEffect(() => {
    if (tabParam === "setup") setTab("setup");
  }, [tabParam, tabStamp]);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [nameTouched, setNameTouched] = useState(false);
  const [joining, setJoining] = useState(false);
  const [joiningId, setJoiningId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  // Start the display name as the profile name; stop once they type their own.
  useEffect(() => {
    if (!nameTouched && profile.name) setName(profile.name);
  }, [profile.name, nameTouched]);

  const joinByCode = async () => {
    if (joining || !user) return;
    const problem = validateJoinForm(code, name);
    if (problem) {
      showAlert("Can't join yet", problem);
      return;
    }
    setJoining(true);
    try {
      const draftId = await joinDraftByCode(code, name, user.id);
      router.push(`/draft/${draftId}`);
    } catch (e) {
      showAlert("Couldn't join that draft", e instanceof Error ? e.message : "Please try again.");
    } finally {
      setJoining(false);
    }
  };

  const joinGame = async (game: OpenGameRow) => {
    if (game.i_joined) {
      router.push(`/draft/${game.draft_id}`);
      return;
    }
    setJoiningId(game.draft_id);
    try {
      const draftId = await joinPublicTable(game.draft_id);
      router.push(`/draft/${draftId}`);
    } catch (e) {
      showAlert("Couldn't join that game", e instanceof Error ? e.message : "Please try again.");
    } finally {
      setJoiningId(null);
    }
  };

  const onRefresh = async () => {
    setRefreshing(true);
    await reload();
    setRefreshing(false);
  };

  return (
    <View className="flex-1">
      <KeyboardAvoidingView behavior="padding" className="flex-1">
        <ScrollView
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.brand} />}
          contentContainerStyle={{ paddingHorizontal: 8, paddingTop: 24, paddingBottom: 32 + navSpace, gap: 32 }}
        >
          {/* Tabs: segmented control on a dark track, selected segment filled brand purple */}
          <SlidingTabs
            tabs={[
              ["join", "Join Game"],
              ["setup", "Draft Setup"],
            ] as const}
            value={tab}
            onChange={setTab}
          />

          {tab === "join" ? (
            <>
              {/* Join A Draft */}
              <View style={{ padding: 12, gap: 16, borderRadius: 8 }}>
                <View className="flex-row items-center" style={{ gap: 8, height: 28 }}>
                  <FigmaFilmReel />
                  <Text className="flex-1 font-chaney" style={{ fontSize: 20, lineHeight: 20, color: "#FAFEFF" }}>
                    Join A Draft
                  </Text>
                </View>

                <View style={{ gap: 18 }}>
                  <View style={{ gap: 16 }}>
                    <Field
                      value={code}
                      onChangeText={(t) => setCode(t.toUpperCase())}
                      placeholder="Enter 8-digit Invite Code"
                      placeholderTextColor={colors.textPrimary}
                      maxLength={8}
                      autoCapitalize="characters"
                      autoCorrect={false}
                      textAlign="center"
                      returnKeyType="next"
                      style={{ fontFamily: "Brockmann-Regular", fontSize: 18, lineHeight: 28, letterSpacing: 1.08 }}
                    />
                    <View style={{ gap: 9, paddingTop: 3 }}>
                      <Text className="font-brockmann-medium" style={{ fontSize: 12, lineHeight: 20, color: colors.textGrey }}>
                        Your Display Name
                      </Text>
                      <Field
                        value={name}
                        onChangeText={(t) => {
                          setNameTouched(true);
                          setName(t);
                        }}
                        placeholder="Enter Display Name"
                        inputStyle={{ paddingHorizontal: 18, paddingVertical: 8 }}
                        style={{ fontSize: 12, lineHeight: 20, color: colors.textGrey }}
                        returnKeyType="go"
                        onSubmitEditing={joinByCode}
                      />
                    </View>
                  </View>
                  <Button label={joining ? "Joining…" : "Join Draft"} variant="brand" small disabled={joining} onPress={joinByCode} />
                </View>
              </View>

              {/* Public Drafts */}
              <View className="items-stretch" style={{ gap: 16 }}>
                <Text className="text-center font-chaney" style={{ fontSize: 20, lineHeight: 20, color: "#FAFEFF" }}>
                  Public Drafts
                </Text>
                <View style={{ gap: 8 }}>
                  {games === null ? (
                    [0, 1, 2].map((i) => (
                      <View key={i} style={{ height: 258, borderRadius: 12, borderWidth: 1, borderColor: colors.itemStroke, backgroundColor: colors.uiPrimary, opacity: 0.6 }} />
                    ))
                  ) : games.length === 0 ? (
                    <View style={{ gap: 4, padding: 18, borderRadius: 12, borderWidth: 1, borderColor: colors.itemStroke, backgroundColor: colors.uiPrimary }}>
                      <Text className="font-brockmann-semibold text-base">Nobody's waiting yet</Text>
                      <Text className="text-sm text-greyscale-blue-300">
                        Open drafts will show up here. Check back soon, or set up your own.
                      </Text>
                    </View>
                  ) : (
                    games.map((g) => <PublicDraftCard key={g.draft_id} game={g} busy={joiningId === g.draft_id} onJoin={joinGame} />)
                  )}
                </View>
              </View>
            </>
          ) : (
            <DraftSetupFlow />
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

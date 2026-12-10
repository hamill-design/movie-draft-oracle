import { useNavSpace } from "../../lib/navSpace";
import { KeyboardAvoidingView, ScrollView, View } from "react-native";
import { useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DraftSetupFlow } from "../../components/DraftSetupFlow";

// Draft setup as its own screen (used from a league's "Start New Draft").
export default function NewDraft() {
  const navSpace = useNavSpace();
  const insets = useSafeAreaInsets();
  const { league } = useLocalSearchParams<{ league?: string }>();
  const leagueId = league || undefined;
  return (
    <View className="flex-1">
      <KeyboardAvoidingView behavior="padding" className="flex-1">
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 16, paddingBottom: 48 + navSpace }}>
          <DraftSetupFlow leagueId={leagueId} />
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

import { Pressable, ScrollView, View } from "react-native";
import * as WebBrowser from "expo-web-browser";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { colors } from "../lib/theme";
import { FigmaMenuGuides, FigmaMenuHowToPlay, FigmaMenuLeagues, FigmaMenuNewDraft } from "./figmaIcons";
import { ParticipantAvatar } from "./ParticipantAvatar";
import { Text } from "./ui";

// The menu panel, from the Figma "mobile-menu" frame. AppShell slides it in from the left.
// How To Play, Guides and the legal pages are website pages, opened without leaving the app.

const SITE = "https://moviedrafter.com";
const openPage = (path: string) => WebBrowser.openBrowserAsync(`${SITE}${path}`);

function MenuRow({ icon, label, onPress }: { icon: React.ReactNode; label: string; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      className="flex-row items-center active:bg-purple-800"
      style={{ height: 40, paddingHorizontal: 18, gap: 8, borderRadius: 4 }}
    >
      <View className="items-center justify-center" style={{ width: 24, height: 24 }}>
        {icon}
      </View>
      <Text className="font-brockmann-semibold" style={{ fontSize: 14, lineHeight: 20, letterSpacing: 0.28 }}>
        {label}
      </Text>
    </Pressable>
  );
}

function LegalLink({ label, path }: { label: string; path: string }) {
  return (
    <Text
      accessibilityRole="link"
      onPress={() => openPage(path)}
      className="font-brockmann-semibold text-greyscale-blue-300"
      style={{ fontSize: 14, lineHeight: 20, letterSpacing: 0.28 }}
    >
      {label}
    </Text>
  );
}

export function SideMenu({
  name,
  avatarUrl,
  bottomSpace,
  onProfile,
  onNewDraft,
  onLeagues,
}: {
  name: string;
  avatarUrl: string | null;
  /** Room to leave at the bottom for the draft pill, which floats over the menu. */
  bottomSpace: number;
  onProfile: () => void;
  onNewDraft: () => void;
  onLeagues: () => void;
}) {
  const insets = useSafeAreaInsets();
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.sectionContainer }}
      contentContainerStyle={{ paddingTop: insets.top + 8, paddingHorizontal: 8, paddingBottom: bottomSpace + 8, gap: 16 }}
    >
      <View style={{ gap: 10 }}>
        <Pressable
          onPress={onProfile}
          accessibilityRole="button"
          accessibilityLabel={`View profile, ${name}`}
          className="flex-row items-center active:opacity-80"
          style={{ height: 66, padding: 12, gap: 12, borderRadius: 4, borderWidth: 1, borderColor: colors.itemStroke, backgroundColor: colors.uiPrimary }}
        >
          <ParticipantAvatar name={name} avatarUrl={avatarUrl} size={40} />
          <View className="flex-1" style={{ gap: 4 }}>
            <Text numberOfLines={1} className="font-brockmann-semibold" style={{ fontSize: 18, lineHeight: 24, letterSpacing: 0.36 }}>
              {name}
            </Text>
            <Text style={{ fontSize: 10, lineHeight: 14, letterSpacing: 0.3 }}>VIEW PROFILE</Text>
          </View>
        </Pressable>
        <MenuRow icon={<FigmaMenuNewDraft />} label="New Draft" onPress={onNewDraft} />
        <MenuRow icon={<FigmaMenuLeagues />} label="Leagues" onPress={onLeagues} />
        <MenuRow icon={<FigmaMenuHowToPlay />} label="How To Play" onPress={() => openPage("/how-to-draft")} />
        <MenuRow icon={<FigmaMenuGuides />} label="Guides" onPress={() => openPage("/blog")} />
      </View>

      <View style={{ height: 1, backgroundColor: "#666666" }} />

      <View style={{ paddingHorizontal: 18, paddingVertical: 8 }}>
        <Text className="text-greyscale-blue-300" style={{ fontSize: 14, lineHeight: 20 }}>
          <LegalLink label="Privacy Policy" path="/privacy-policy" />
          <Text className="font-brockmann-semibold text-greyscale-blue-300" style={{ fontSize: 14, lineHeight: 20, letterSpacing: 0.28 }}>
            {" & "}
          </Text>
          <LegalLink label="Terms & Conditions" path="/terms-of-service" />
        </Text>
      </View>
    </ScrollView>
  );
}

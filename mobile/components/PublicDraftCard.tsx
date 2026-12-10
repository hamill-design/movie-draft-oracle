import { useEffect, useState } from "react";
import { View } from "react-native";
import { Image } from "expo-image";
import { Calendar, Clapperboard } from "lucide-react-native";
import { supabase } from "../lib/supabase";
import { bestPictureStill } from "../lib/bestPictureStills";
import { describeClockShort, gameCardTitle, type OpenGameRow } from "../lib/publicPlay";
import { colors } from "../lib/theme";
import { DraftActorPortrait } from "./ActorPortrait";
import { FigmaClock, FigmaPeople, FigmaTrophyChip } from "./figmaIcons";
import { Button, Text } from "./ui";

const specPhotoCache = new Map<string, string | null>();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMG = 52; // Figma "img-size-m"

// 52px picture: a person's portrait, a year's Best Picture still, a special draft's photo, or a quiet placeholder (web DraftHeaderImage).
export function DraftImage({ game, size = IMG, radius = 8 }: { game: { theme: string; option: string }; size?: number; radius?: number }) {
  const [photo, setPhoto] = useState<string | null>(specPhotoCache.get(game.option) ?? null);

  useEffect(() => {
    if (game.theme !== "spec-draft" || !UUID.test(game.option) || specPhotoCache.has(game.option)) return;
    let cancelled = false;
    supabase
      .from("spec_drafts")
      .select("photo_url")
      .eq("id", game.option)
      .maybeSingle()
      .then(({ data }) => {
        specPhotoCache.set(game.option, data?.photo_url ?? null);
        if (!cancelled) setPhoto(data?.photo_url ?? null);
      });
    return () => {
      cancelled = true;
    };
  }, [game.option, game.theme]);

  if (game.theme === "people") return <DraftActorPortrait actorName={game.option} px={size} radius={radius} />;
  const still = game.theme === "year" ? bestPictureStill(game.option) : null;
  if (still) return <Image source={{ uri: still }} style={{ width: size, height: size, borderRadius: radius, backgroundColor: "#2C2B2D" }} contentFit="cover" />;
  if (photo) return <Image source={{ uri: photo }} style={{ width: size, height: size, borderRadius: radius }} contentFit="cover" />;
  return (
    <View style={{ width: size, height: size, borderRadius: radius, backgroundColor: "#2C2B2D", alignItems: "center", justifyContent: "center" }}>
      {game.theme === "year" ? <Calendar size={24} color={colors.textGrey} /> : <Clapperboard size={24} color={colors.textGrey} />}
    </View>
  );
}

// One open draft ("public-draft" in Figma): #1D1D1F card with a #49474B border, 12px corners, 18px padding.
export function PublicDraftCard({ game, busy, onJoin }: { game: OpenGameRow; busy: boolean; onJoin: (g: OpenGameRow) => void }) {
  const categories = game.category_count ?? 0;
  const full = game.seats_open <= 0 && !game.i_joined;
  return (
    <View
      style={{
        backgroundColor: colors.uiPrimary,
        borderWidth: 1,
        borderColor: colors.itemStroke,
        borderRadius: 12,
        padding: 18,
        gap: 16,
      }}
    >
      <View style={{ gap: 12 }}>
        <View className="flex-row items-center" style={{ gap: 12 }}>
          <DraftImage game={game} />
          <Text className="flex-1 font-brockmann-bold" style={{ fontSize: 20, lineHeight: 26, letterSpacing: 0.8, color: "#FAFEFF" }}>
            {gameCardTitle(game)}
          </Text>
        </View>

        <View className="flex-row items-center justify-between">
          {game.rated ? (
            <View className="flex-row items-center rounded-full" style={{ gap: 4, backgroundColor: colors.gold, paddingHorizontal: 12, paddingVertical: 4 }}>
              <FigmaTrophyChip />
              <Text className="font-brockmann-semibold" style={{ fontSize: 10, lineHeight: 14, color: colors.uiPrimary }}>
                Ranked
              </Text>
            </View>
          ) : (
            <View className="rounded-full" style={{ borderWidth: 1, borderColor: colors.itemStroke, paddingHorizontal: 12, paddingVertical: 4 }}>
              <Text className="font-brockmann-semibold" style={{ fontSize: 10, lineHeight: 14, color: colors.textGrey }}>
                Casual
              </Text>
            </View>
          )}

          <View className="flex-row items-center" style={{ gap: 4 }}>
            <View className="flex-row items-center" style={{ gap: 6, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 4 }}>
              <FigmaClock />
              <Text style={{ fontSize: 10, lineHeight: 14, letterSpacing: 0.3, color: "#BCB2FF" }}>{describeClockShort(game.pick_clock_seconds)}</Text>
            </View>
            {categories > 0 && (
              <View style={{ paddingHorizontal: 8, paddingVertical: 4 }}>
                <Text style={{ fontSize: 10, lineHeight: 14, letterSpacing: 0.3, color: colors.textGrey }}>
                  {categories} {categories === 1 ? "Category" : "Categories"}
                </Text>
              </View>
            )}
            <View className="flex-row items-center" style={{ gap: 6, paddingHorizontal: 8, paddingVertical: 4 }}>
              <FigmaPeople />
              <Text style={{ fontSize: 10, lineHeight: 14, letterSpacing: 0.3 }}>
                {game.joined_count}/{game.table_size}
              </Text>
            </View>
          </View>
        </View>
      </View>

      <Button
        label={game.i_joined ? "Open Draft" : full ? "Draft Full" : busy ? "Joining…" : "Join Draft"}
        variant="brand"
        disabled={busy || full}
        onPress={() => onJoin(game)}
      />
    </View>
  );
}

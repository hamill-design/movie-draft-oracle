import { type ReactNode } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import type { ActiveGame } from "../hooks/useActiveGame";
import { useDraftClock } from "../hooks/useDraftClock";
import { colors } from "../lib/theme";
import { FigmaArrowRight } from "./figmaIcons";
import { DraftImage } from "./PublicDraftCard";
import { Text } from "./ui";

// The floating pill at the bottom of every screen (Figma "MobileNav"): your game with "waiting your turn", or
// purple with a countdown when it's your pick. PlayNowPill (the "not in a game" state) is switched off for now.

export const PILL_HEIGHT = 68;
const PILL_WIDTH = 320;

function Pill({ color, onPress, label, children }: { color: string; onPress: () => void; label: string; children: ReactNode }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      className="flex-row items-center justify-center active:opacity-80"
      style={{
        width: PILL_WIDTH,
        height: PILL_HEIGHT,
        padding: 12,
        gap: 8,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: color,
        backgroundColor: color,
        boxShadow: "0px 0px 8px #680AFF",
      }}
    >
      {children}
    </Pressable>
  );
}

export function PlayNowPill({ busy, onPress }: { busy: boolean; onPress: () => void }) {
  return (
    <Pill color={colors.sectionContainer} onPress={onPress} label="Play now">
      {busy ? (
        <ActivityIndicator color={colors.textPrimary} />
      ) : (
        <Text className="font-chaney" style={{ fontSize: 32, lineHeight: 40 }}>
          PLAY NOW
        </Text>
      )}
    </Pill>
  );
}

const formatTime = (s: number) => (s >= 3600 ? `${Math.round(s / 3600)} HR` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`);

export function GamePill({ game, userId, onPress }: { game: ActiveGame; userId: string | undefined; onPress: () => void }) {
  const clock = useDraftClock({
    draftId: game.started ? game.id : undefined,
    participantId: userId,
    pickNumber: game.pickNumber,
    turnParticipantId: game.turnId,
    isComplete: false,
    passive: true,
  });
  const turn = game.myTurn;
  const left = turn && clock.secondsLeft != null && clock.pickClockSeconds ? Math.min(1, clock.secondsLeft / clock.pickClockSeconds) : 1;
  const status = game.started ? "WAITING YOUR TURN" : "WAITING IN THE LOBBY";

  return (
    <Pill color={turn ? colors.brand : colors.sectionContainer} onPress={onPress} label={`Back to ${game.title}. ${turn ? "Your turn to pick" : status}`}>
      <DraftImage game={game} size={42} radius={21} />
      <View className="flex-1 justify-center" style={{ height: 42, gap: 4 }}>
        <Text numberOfLines={1} className="font-chaney" style={{ fontSize: 16, lineHeight: 20, letterSpacing: 1.6 }}>
          {game.title.toUpperCase()}
        </Text>
        {turn ? (
          <View style={{ gap: 4 }}>
            <Text numberOfLines={1} style={{ fontSize: 10, lineHeight: 12, letterSpacing: 1.9 }}>
              YOUR TURN TO PICK{clock.secondsLeft != null ? ":" : ""}{" "}
              {clock.secondsLeft != null && (
                <Text className="font-brockmann-bold" style={{ fontSize: 10, lineHeight: 12, letterSpacing: 1.9 }}>
                  {formatTime(clock.secondsLeft)}
                </Text>
              )}
            </Text>
            {/* Drains as the pick clock runs down. */}
            <View style={{ height: 2, borderRadius: 999, backgroundColor: "rgba(252,255,255,0.25)" }}>
              <View style={{ height: 2, borderRadius: 999, backgroundColor: colors.textPrimary, width: `${left * 100}%` }} />
            </View>
          </View>
        ) : (
          <Text numberOfLines={1} className="font-brockmann-semibold text-greyscale-blue-300" style={{ fontSize: 10, lineHeight: 14, letterSpacing: 1.9 }}>
            {status}
          </Text>
        )}
      </View>
      <View
        className="items-center justify-center"
        style={{
          width: 42,
          height: 42,
          borderRadius: 21,
          backgroundColor: turn ? colors.accent : colors.itemStroke,
          borderWidth: turn ? 1 : 0,
          borderColor: colors.textPrimary,
        }}
      >
        <FigmaArrowRight />
      </View>
    </Pill>
  );
}

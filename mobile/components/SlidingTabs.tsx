import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Pressable, View } from "react-native";
import { colors } from "../lib/theme";
import { Text } from "./ui";

// Segmented control (Figma "View Change Buttons"): dark track with a 0.5px purple/600 outline, and one purple
// block that slides under the selected segment (220ms, slight ease in-out).
export function SlidingTabs<T extends string>({
  tabs,
  value,
  onChange,
  fontSize = 16,
  lineHeight = 24,
  letterSpacing = 0.32,
}: {
  tabs: readonly (readonly [T, string])[];
  value: T;
  onChange: (key: T) => void;
  fontSize?: number;
  lineHeight?: number;
  letterSpacing?: number;
}) {
  const index = Math.max(0, tabs.findIndex(([key]) => key === value));
  const [trackWidth, setTrackWidth] = useState(0);
  const segmentWidth = Math.max(0, (trackWidth - 4) / tabs.length); // minus 2px padding x2
  const slide = useRef(new Animated.Value(index)).current;
  useEffect(() => {
    Animated.timing(slide, { toValue: index, duration: 220, easing: Easing.inOut(Easing.ease), useNativeDriver: true }).start();
  }, [index, slide]);

  return (
    <View
      className="flex-row items-center"
      style={{ padding: 2, backgroundColor: colors.sectionContainer, borderRadius: 9.5 }}
      onLayout={(e) => setTrackWidth(e.nativeEvent.layout.width)}
    >
      <Animated.View
        pointerEvents="none"
        style={{
          position: "absolute",
          top: 2,
          bottom: 2,
          left: 2,
          width: segmentWidth,
          borderRadius: 8,
          backgroundColor: colors.brand,
          transform: [{ translateX: slide.interpolate({ inputRange: [0, tabs.length - 1 || 1], outputRange: [0, segmentWidth * (tabs.length - 1)] }) }],
        }}
      />
      {tabs.map(([key, label]) => (
        <Pressable key={key} onPress={() => onChange(key)} style={{ flex: 1, paddingHorizontal: 24, paddingVertical: 12, borderRadius: 8 }}>
          <Text className="text-center font-brockmann-semibold" style={{ fontSize, lineHeight, letterSpacing }}>
            {label}
          </Text>
        </Pressable>
      ))}
      {/* The outline is its own overlay so no child or clip can cut its edges */}
      <View
        pointerEvents="none"
        style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, borderRadius: 9.5, borderWidth: 0.5, borderColor: colors.purple600 }}
      />
    </View>
  );
}

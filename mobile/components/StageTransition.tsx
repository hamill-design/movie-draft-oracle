import { useEffect, useRef, type ReactNode } from "react";
import { Animated, Easing, type StyleProp, type ViewStyle } from "react-native";

// Stage change: the new screen pushes in from the side it came from with a small fade (220ms).
// Give it a `key` per stage; `dir` is 1 going forward, -1 going back. `animate` is false on first load.
export function StageTransition({
  dir,
  animate,
  style,
  children,
}: {
  dir: 1 | -1;
  animate: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const t = useRef(new Animated.Value(animate ? 0 : 1)).current;
  useEffect(() => {
    if (!animate) return;
    Animated.timing(t, { toValue: 1, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [animate, t]);
  return (
    <Animated.View style={[style, { opacity: t, transform: [{ translateX: t.interpolate({ inputRange: [0, 1], outputRange: [dir * 32, 0] }) }] }]}>
      {children}
    </Animated.View>
  );
}

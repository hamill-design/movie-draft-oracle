import { useEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { Animated, Keyboard, Modal, Platform, ScrollView, StyleSheet, View } from "react-native";
import { FullWindowOverlay } from "react-native-screens";
import { currentAlert, dismissAlert, subscribeToAlerts, type AlertButton, type AlertRequest } from "../lib/alert";
import { cardGlow, colors } from "../lib/theme";
import { Button, Text } from "./ui";

// Draws whatever showAlert() asks for, styled like the website's dialogs. Mounted once in app/_layout.tsx.

// Has to appear above everything, including a sheet or picker that's already open. On iOS a second Modal
// wouldn't show on top of one, so it uses a full-window overlay; Android stacks Modals happily.
function AboveEverything({ onBack, children }: { onBack: () => void; children: ReactNode }) {
  if (Platform.OS === "ios") {
    return (
      <FullWindowOverlay>
        <View style={StyleSheet.absoluteFill}>{children}</View>
      </FullWindowOverlay>
    );
  }
  return (
    <Modal visible transparent statusBarTranslucent navigationBarTranslucent onRequestClose={onBack}>
      {children}
    </Modal>
  );
}

function Dialog({ alert, onPress }: { alert: AlertRequest; onPress: (button: AlertButton) => void }) {
  const opacity = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Keyboard.dismiss();
    Animated.timing(opacity, { toValue: 1, duration: 150, useNativeDriver: true }).start();
  }, [opacity]);

  // The action on top, the way out underneath.
  const buttons = [...alert.buttons].sort((a, b) => Number(a.style === "cancel") - Number(b.style === "cancel"));

  return (
    <Animated.View
      className="items-center justify-center"
      style={{ flex: 1, padding: 24, backgroundColor: "rgba(0,0,0,0.7)", opacity }}
      accessibilityViewIsModal
    >
      <View
        style={[{ width: "100%", maxWidth: 360, maxHeight: "100%", backgroundColor: colors.sectionContainer, borderRadius: 8, padding: 24, gap: 24 }, cardGlow]}
      >
        <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 8 }}>
          <Text accessibilityRole="header" className="font-brockmann-bold" style={{ fontSize: 20, lineHeight: 28 }}>
            {alert.title}
          </Text>
          {alert.message ? (
            <Text className="text-greyscale-blue-300" style={{ fontSize: 14, lineHeight: 20 }}>
              {alert.message}
            </Text>
          ) : null}
        </ScrollView>
        <View style={{ gap: 12 }}>
          {buttons.map((b) => (
            <Button
              key={b.text}
              label={b.text}
              variant={b.style === "destructive" ? "danger" : b.style === "cancel" ? "outline" : "brand"}
              onPress={() => onPress(b)}
              style={{ borderRadius: 4 }}
            />
          ))}
        </View>
      </View>
    </Animated.View>
  );
}

export function AlertHost() {
  const alert = useSyncExternalStore(subscribeToAlerts, currentAlert);
  if (!alert) return null;

  const press = (button: AlertButton) => {
    dismissAlert(alert.id);
    button.onPress?.();
  };
  // Android's back button takes the way out, if there is one.
  const back = () => {
    const out = alert.buttons.find((b) => b.style === "cancel") ?? (alert.buttons.length === 1 ? alert.buttons[0] : undefined);
    if (out) press(out);
  };

  return (
    <AboveEverything onBack={back}>
      <Dialog key={alert.id} alert={alert} onPress={press} />
    </AboveEverything>
  );
}

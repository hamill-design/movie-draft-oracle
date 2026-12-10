import { useEffect, useRef, useState, type ReactNode } from "react";
import { Animated, BackHandler, Easing, Keyboard, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { usePathname, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "../contexts/AuthContext";
import { useActiveGame } from "../hooks/useActiveGame";
import { useMyProfile } from "../hooks/useMyProfile";
import { NavSpaceContext } from "../lib/navSpace";
import { setPendingRoute } from "../lib/pendingRoute";
import { colors } from "../lib/theme";
import { GamePill, PILL_HEIGHT } from "./BottomNav";
import { FigmaBell, FigmaLogoMD, FigmaMenu } from "./figmaIcons";
import { SideMenu } from "./SideMenu";
import { showAlert } from "../lib/alert";

// The one frame around EVERY screen (mounted once in app/_layout.tsx): a top bar (menu, MD mark, bell), the
// menu that pushes in from the left, and a floating pill at the bottom while you're in a game.

// The design's menu is 350 wide; on a narrow phone it still leaves a strip of the page to tap.
const MENU_WIDTH = 350;
const MENU_STRIP = 25;

function NavButton({ onPress, label, children }: { onPress: () => void; label: string; children: ReactNode }) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
      className="items-center justify-center active:opacity-70"
      style={{ padding: 6, borderRadius: 2 }}
    >
      <View style={{ width: 24, height: 24, padding: 2, alignItems: "center", justifyContent: "center" }}>{children}</View>
    </Pressable>
  );
}

// Screens that make sense without an account: the start and sign-in screens, invite links, public voting and shared scores.
const worksSignedOut = (path: string) =>
  path === "/" || path === "/login" || path === "/league/join" || path.startsWith("/vote/") || path.startsWith("/final-scores/");

export function AppShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const { session, user, loading } = useAuth();
  const profile = useMyProfile();
  const game = useActiveGame(pathname);
  const menuWidth = Math.min(MENU_WIDTH, useWindowDimensions().width - MENU_STRIP);
  const [menuOpen, setMenuOpen] = useState(false);
  // Stays true while the menu is sliding shut, so it's still there to be seen leaving.
  const [menuShown, setMenuShown] = useState(false);
  const progress = useRef(new Animated.Value(0)).current;
  const [typing, setTyping] = useState(false);

  // The pill would sit on top of the keyboard, over what you're typing.
  useEffect(() => {
    const show = Keyboard.addListener("keyboardDidShow", () => setTyping(true));
    const hide = Keyboard.addListener("keyboardDidHide", () => setTyping(false));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  // Signed out, you belong on the welcome screen: right after signing out (from anywhere), and also if you're
  // already signed out on a screen that needs an account (a reload, an expired session, a link).
  const wasSignedIn = useRef(false);
  useEffect(() => {
    if (loading) return;
    const justSignedOut = wasSignedIn.current && !session;
    wasSignedIn.current = !!session;
    if (session || (!justSignedOut && worksSignedOut(pathname))) return;
    // A draft link opened while signed out is picked up again after signing in.
    if (!justSignedOut && pathname.startsWith("/draft/")) setPendingRoute(pathname);
    if (router.canDismiss()) router.dismissAll();
    router.replace("/login");
  }, [session, loading, pathname, router]);

  const openMenu = () => {
    Keyboard.dismiss();
    setMenuShown(true);
    setMenuOpen(true);
  };
  const closeMenu = () => setMenuOpen(false);

  // 300ms ease-out, as in the Figma prototype.
  useEffect(() => {
    Animated.timing(progress, { toValue: menuOpen ? 1 : 0, duration: 300, easing: Easing.out(Easing.ease), useNativeDriver: true }).start(
      ({ finished }) => {
        if (finished && !menuOpen) setMenuShown(false);
      },
    );
  }, [menuOpen, progress]);

  // Android's back button closes the menu first.
  useEffect(() => {
    if (!menuOpen) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      setMenuOpen(false);
      return true;
    });
    return () => sub.remove();
  }, [menuOpen]);

  // Anything that moves you elsewhere (the pill, a link, being signed out) closes it too.
  useEffect(() => setMenuOpen(false), [pathname, session]);

  // The welcome and sign-up screens are full screen, with their own header.
  const bare = pathname === "/login" || (pathname === "/" && !session);

  const go = (path: string) => {
    closeMenu();
    // Home pops back to the first screen, so old draft screens don't pile up underneath.
    if (path === "/home") router.dismissTo("/home");
    else router.navigate(path as never);
  };

  // Only when you're in a game: not signed out, while typing, on the welcome and sign-up screens, or already on that game's screen.
  const pill = session && !typing && !bare && game && pathname !== `/draft/${game.id}` ? game : null;
  const pillBottom = Math.max(18, insets.bottom + 8);
  const navSpace = pill ? pillBottom + PILL_HEIGHT : insets.bottom;

  return (
    <View className="flex-1" style={{ overflow: "hidden" }}>
      {/* The page, pushed right and darkened while the menu is open. */}
      <Animated.View
        style={{ flex: 1, transform: [{ translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [0, menuWidth] }) }] }}
        accessibilityElementsHidden={menuOpen}
        importantForAccessibility={menuOpen ? "no-hide-descendants" : "auto"}
      >
        {/* Top bar */}
        {!bare && (
          <View
            style={{
              paddingTop: insets.top + 12,
              paddingHorizontal: 12,
              paddingBottom: 12,
              backgroundColor: colors.sectionContainer,
              boxShadow: "0px 0px 4px #680AFF",
              zIndex: 2,
            }}
          >
            <View className="flex-row items-center justify-between">
              {session ? (
                <NavButton label="Menu" onPress={openMenu}>
                  <FigmaMenu />
                </NavButton>
              ) : (
                <View style={{ width: 36 }} />
              )}
              <Pressable onPress={() => session && go("/home")} accessibilityRole="button" accessibilityLabel="Home">
                <FigmaLogoMD />
              </Pressable>
              {session ? (
                <NavButton label="Notifications" onPress={() => showAlert("Notifications", "Your notifications will appear here soon.")}>
                  <FigmaBell />
                </NavButton>
              ) : (
                <View style={{ width: 36 }} />
              )}
            </View>
          </View>
        )}

        <NavSpaceContext.Provider value={navSpace}>
          <View className="flex-1">{children}</View>
        </NavSpaceContext.Provider>

        {menuShown && (
          <Animated.View style={[StyleSheet.absoluteFill, { zIndex: 3, opacity: progress }]}>
            <Pressable onPress={closeMenu} accessibilityLabel="Close menu" style={{ flex: 1, backgroundColor: "rgba(0,0,0,0.6)" }} />
          </Animated.View>
        )}
      </Animated.View>

      {menuShown && (
        <Animated.View
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: 0,
            width: menuWidth,
            zIndex: 4,
            transform: [{ translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [-menuWidth, 0] }) }],
          }}
        >
          <SideMenu
            name={profile.name}
            avatarUrl={profile.avatarUrl}
            bottomSpace={navSpace}
            onProfile={() => go("/profile")}
            onNewDraft={() => {
              closeMenu();
              router.navigate({ pathname: "/home", params: { tab: "setup", t: String(Date.now()) } } as never);
            }}
            onLeagues={() => go("/leagues")}
          />
        </Animated.View>
      )}

      {/* Last and highest, so your game stays on top of the menu. */}
      {pill && (
        <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom: pillBottom, alignItems: "center", zIndex: 10 }}>
          <GamePill
            game={pill}
            userId={user?.id}
            onPress={() => {
              closeMenu();
              router.navigate(`/draft/${pill.id}` as never);
            }}
          />
        </View>
      )}
    </View>
  );
}

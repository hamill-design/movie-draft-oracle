import { useCallback, useEffect, useRef, useState } from "react";
import { Animated, BackHandler, Easing, Image, KeyboardAvoidingView, Linking, Pressable, ScrollView, View } from "react-native";
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAuth } from "../contexts/AuthContext";
import { takePendingRoute } from "../lib/pendingRoute";
import { colors } from "../lib/theme";
import { ArrowLeftIcon } from "../components/icons";
import { GoogleIcon } from "../components/GoogleIcon";
import { StageTransition } from "../components/StageTransition";
import { Button, ErrorBanner, Field, Text } from "../components/ui";

// Onboarding, from the "open/…" screens in Figma: a welcome screen, then sign up (email, password, name)
// or log in (email, password), one question per screen. All of it is this one route, so the screens can
// push sideways into each other.

type Flow = "signup" | "signin";
type Step = "welcome" | "email" | "password" | "name" | "reset" | "sent";

// Where the back arrow goes from each screen.
const PREVIOUS: Record<Exclude<Step, "welcome">, Step> = {
  email: "welcome",
  password: "email",
  name: "password",
  reset: "password",
  sent: "welcome",
};

const MIN_PASSWORD = 6; // same as the website

// The design's buttons: 4px corners; the Google one is 44 tall, the rest 36.
const BUTTON = { borderRadius: 4 };

function OptInSwitch({ value }: { value: boolean }) {
  const t = useRef(new Animated.Value(value ? 1 : 0)).current;
  useEffect(() => {
    Animated.timing(t, { toValue: value ? 1 : 0, duration: 150, easing: Easing.inOut(Easing.ease), useNativeDriver: true }).start();
  }, [value, t]);
  return (
    <View style={{ width: 44, height: 24, borderRadius: 12, padding: 2, backgroundColor: value ? colors.purple500 : colors.itemStroke }}>
      <Animated.View
        style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: "#FFFEF5", transform: [{ translateX: t.interpolate({ inputRange: [0, 1], outputRange: [0, 20] }) }] }}
      />
    </View>
  );
}

function Divider() {
  return (
    <View className="flex-row items-center gap-3" style={{ height: 22 }}>
      <View className="h-px flex-1 bg-greyscale-blue-300" />
      <Text className="pb-0.5 font-brockmann-medium text-xs leading-5 text-greyscale-blue-300">OR</Text>
      <View className="h-px flex-1 bg-greyscale-blue-300" />
    </View>
  );
}

export default function Login() {
  const insets = useSafeAreaInsets();
  const { session, signIn, signUp, resetPassword, signInWithGoogle } = useAuth();
  const router = useRouter();
  const params = useLocalSearchParams<{ email?: string; mode?: string }>();
  // A link that already says what it wants (?mode=signin, ?mode=signup, ?email=) skips the welcome screen.
  const direct = params.mode === "signup" || params.mode === "signin" || !!params.email;

  const [flow, setFlow] = useState<Flow>(params.mode === "signup" ? "signup" : "signin");
  const [step, setStep] = useState<Step>(direct ? "email" : "welcome");
  const [dir, setDir] = useState<1 | -1>(1);
  const moved = useRef(false);

  const [email, setEmail] = useState(params.email ?? "");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [marketingOptIn, setMarketingOptIn] = useState(true); // starts on, as designed
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);

  // Once signed in (email or Google), go where the person was headed — e.g. an invite link — else the Home screen.
  useEffect(() => {
    if (!session) return;
    takePendingRoute().then((route) => router.replace((route ?? "/home") as never));
  }, [session, router]);

  const go = useCallback((next: Step, direction: 1 | -1 = 1) => {
    moved.current = true;
    setDir(direction);
    setStep(next);
    setError("");
    setInfo("");
  }, []);

  const back = useCallback(() => {
    if (step !== "welcome") go(PREVIOUS[step], -1);
  }, [step, go]);

  // Android's back button steps back through the screens too.
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        if (step === "welcome") return false;
        back();
        return true;
      });
      return () => sub.remove();
    }, [step, back]),
  );

  const start = (next: Flow) => {
    setFlow(next);
    setPassword("");
    go("email");
  };

  const nextFromEmail = () => {
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) setError("Enter a valid email address.");
    else go("password");
  };

  const nextFromPassword = async () => {
    setError("");
    if (flow === "signup") {
      if (password.length < MIN_PASSWORD) setError(`Use at least ${MIN_PASSWORD} characters.`);
      else go("name");
      return;
    }
    if (!password) {
      setError("Enter your password.");
      return;
    }
    setBusy(true);
    const { error: e } = await signIn(email.trim(), password);
    setBusy(false);
    if (e) setError(e.toLowerCase().includes("invalid login") ? "Invalid email or password. Please check your credentials." : e);
  };

  const finishSignup = async () => {
    setError("");
    if (!name.trim()) {
      setError("Enter your name.");
      return;
    }
    setBusy(true);
    const { error: e, needsConfirmation } = await signUp(email.trim(), password, name, marketingOptIn);
    setBusy(false);
    if (e) setError(e);
    else if (needsConfirmation) {
      setPassword("");
      go("sent");
    }
  };

  const sendReset = async () => {
    setError("");
    setInfo("");
    if (!email.trim()) {
      setError("Enter your email address.");
      return;
    }
    setBusy(true);
    const { error: e } = await resetPassword(email.trim());
    setBusy(false);
    if (e) setError(e);
    else setInfo("Reset email sent! Please check your email for password reset instructions.");
  };

  const google = async () => {
    setGoogleBusy(true);
    setError("");
    const { error: e } = await signInWithGoogle();
    setGoogleBusy(false);
    if (e) setError(e);
  };

  const emailField = (onSubmit: () => void) => (
    <Field
      small
      label="Email"
      value={email}
      onChangeText={setEmail}
      placeholder="Enter Email"
      keyboardType="email-address"
      autoCapitalize="none"
      autoCorrect={false}
      autoComplete="email"
      textContentType="emailAddress"
      returnKeyType="next"
      onSubmitEditing={onSubmit}
    />
  );

  const errorBanner = !!error && <ErrorBanner>{error}</ErrorBanner>;

  const title = step === "reset" ? "Reset Password" : flow === "signup" ? "Sign Up" : "Login";

  return (
    <View className="flex-1" style={{ paddingTop: insets.top }}>
      {/* On iPhone, swiping back would leave the whole flow, so it's only on for the first screens. */}
      <Stack.Screen options={{ gestureEnabled: step === "welcome" || step === "email" }} />

      {step !== "welcome" && (
        <View style={{ height: 48, justifyContent: "center" }}>
          <Text className="text-center font-brockmann-bold text-lg leading-6" style={{ letterSpacing: 0.72 }}>
            {title}
          </Text>
          <Pressable onPress={back} hitSlop={12} accessibilityRole="button" accessibilityLabel="Back" style={{ position: "absolute", left: 12, top: 12 }}>
            <ArrowLeftIcon />
          </Pressable>
        </View>
      )}

      <KeyboardAvoidingView behavior="padding" className="flex-1">
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1, paddingBottom: insets.bottom + 18 }}>
          <StageTransition key={step} dir={dir} animate={moved.current} style={{ flexGrow: 1 }}>
            {step === "welcome" ? (
              <View style={{ flexGrow: 1, justifyContent: "center", alignItems: "center", paddingHorizontal: 42, paddingVertical: 24 }}>
                <View style={{ width: "100%", maxWidth: 340, alignItems: "center", gap: 24 }}>
                  <Text className="text-center font-chaney uppercase" style={{ fontSize: 32, lineHeight: 32 }}>
                    {"Your picks\nyour glory"}
                  </Text>
                  {/* The art is a square with wide margins; the design crops into it. */}
                  <View style={{ width: 217, height: 225, overflow: "hidden" }}>
                    <Image
                      source={require("../assets/figma/onboarding-trophy.png")}
                      fadeDuration={0}
                      style={{ position: "absolute", width: 337.5, height: 337.5, left: -70.5, top: -56.25 }}
                    />
                  </View>
                  <Text className="text-center font-brockmann-medium" style={{ fontSize: 16, lineHeight: 22 }}>
                    Turn your film obsession into friendly competition. Draft movies, rack up points, and settle once and for all who has the
                    best taste in cinema.
                  </Text>
                  <View style={{ width: "100%", gap: 12 }}>
                    <Button label="Get Started" variant="brand" small style={BUTTON} onPress={() => start("signup")} />
                    <Button label="Login" variant="ghost" small style={BUTTON} onPress={() => start("signin")} />
                  </View>
                </View>
              </View>
            ) : (
              <View style={{ padding: 18, gap: 32, width: "100%", maxWidth: 448, alignSelf: "center" }}>
                {step === "email" && (
                  <>
                    <View style={{ gap: 18 }}>
                      <Button
                        label={googleBusy ? "Redirecting..." : "Continue with Google"}
                        variant="outline"
                        small
                        icon={<GoogleIcon />}
                        style={{ ...BUTTON, height: 44 }}
                        disabled={googleBusy}
                        onPress={google}
                      />
                      <Divider />
                      {emailField(nextFromEmail)}
                      {errorBanner}
                    </View>
                    <Button label="Next" variant="brand" small style={BUTTON} onPress={nextFromEmail} />
                  </>
                )}

                {step === "password" && (
                  <>
                    <View style={{ gap: 18 }}>
                      <Field
                        small
                        label="Password"
                        value={password}
                        onChangeText={setPassword}
                        placeholder="Enter Password"
                        secureTextEntry
                        autoFocus
                        autoCapitalize="none"
                        autoComplete={flow === "signin" ? "current-password" : "new-password"}
                        textContentType={flow === "signin" ? "password" : "newPassword"}
                        returnKeyType={flow === "signin" ? "go" : "next"}
                        onSubmitEditing={nextFromPassword}
                      />
                      {errorBanner}
                    </View>
                    <View style={{ gap: 18 }}>
                      <Button label={busy ? "Please wait..." : "Continue"} variant="brand" small style={BUTTON} disabled={busy} onPress={nextFromPassword} />
                      {flow === "signin" && (
                        <Pressable onPress={() => go("reset")} hitSlop={8} className="self-center">
                          <Text className="font-brockmann-medium text-xs leading-5 text-greyscale-blue-300">Forgot your password?</Text>
                        </Pressable>
                      )}
                    </View>
                  </>
                )}

                {step === "name" && (
                  <>
                    <Field
                      small
                      label="Name"
                      value={name}
                      onChangeText={setName}
                      placeholder="Enter Your Name"
                      autoFocus
                      autoCapitalize="words"
                      autoComplete="name"
                      textContentType="name"
                      returnKeyType="done"
                    />
                    <Pressable
                      onPress={() => setMarketingOptIn((v) => !v)}
                      accessibilityRole="switch"
                      accessibilityState={{ checked: marketingOptIn }}
                      className="flex-row items-start"
                      style={{ gap: 18 }}
                    >
                      <OptInSwitch value={marketingOptIn} />
                      <Text className="flex-1 text-sm leading-5">
                        I want to receive product updates and occasional news from Movie Drafter. See our{" "}
                        <Text className="text-sm underline" onPress={() => Linking.openURL("https://moviedrafter.com/privacy-policy")}>
                          Privacy Policy
                        </Text>
                        .
                      </Text>
                    </Pressable>
                    {errorBanner}
                    <Button label={busy ? "Please wait..." : "Sign Up"} variant="brand" small style={BUTTON} disabled={busy} onPress={finishSignup} />
                  </>
                )}

                {step === "reset" && (
                  <>
                    <View style={{ gap: 18 }}>
                      {emailField(sendReset)}
                      {errorBanner}
                      {!!info && (
                        <View className="rounded border border-teal-200 bg-teal-900 p-3">
                          <Text className="font-brockmann-medium text-sm text-teal-200">{info}</Text>
                        </View>
                      )}
                    </View>
                    <Button label={busy ? "Sending..." : "Send Reset Email"} variant="brand" small style={BUTTON} disabled={busy} onPress={sendReset} />
                  </>
                )}

                {step === "sent" && (
                  <>
                    <Text className="text-center font-brockmann-medium" style={{ fontSize: 16, lineHeight: 22 }}>
                      Account created! Please check your email to confirm your account.
                    </Text>
                    <Button label="Back to Login" variant="brand" small style={BUTTON} onPress={() => start("signin")} />
                  </>
                )}
              </View>
            )}
          </StageTransition>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

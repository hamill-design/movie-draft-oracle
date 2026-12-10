import { useState, type ReactNode, type Ref } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text as RNText,
  TextInput,
  View,
  type StyleProp,
  type TextInputProps,
  type TextProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { useRouter } from "expo-router";
import { AlertCircle, Eye, EyeOff } from "lucide-react-native";
import { LinearGradient } from "expo-linear-gradient";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { cardGlow, colors } from "../lib/theme";
import { LogoLong } from "./brand";
import { ArrowLeftIcon } from "./icons";

// ───────────────────────────── Text ─────────────────────────────
// Brockmann is the website's UI font. React Native can't inherit a default font, so
// every Text gets it unless a font-* class is given. Weights are separate families:
// font-brockmann (400), font-brockmann-medium (500), -semibold (600), -bold (700), font-chaney.
// text-* classes that set size/alignment/wrapping rather than colour.
const NON_COLOR_TEXT = /^text-(xs|sm|base|lg|[2-9]?xl|\[\d+(\.\d+)?(px|rem)?\]|left|right|center|justify|start|end|ellipsis|clip|wrap|nowrap|balance|pretty)$/;

// Chaney reserves ~1.254x its size for a line, but our headings squeeze it into a line exactly as tall as the type (28/28, 20/20 ...).
// Android centres the text in that line; iOS keeps the full-height line at the top, so the text sits (natural - lineHeight) / 2 too high.
// Shifting it back down on iOS lines it up with whatever sits beside it (icons, buttons).
const CHANEY_LINE = 1.254;

export function Text({ className = "", ...props }: TextProps & { className?: string }) {
  const hasFont = /\bfont-(brockmann|chaney)/.test(className);
  if (Platform.OS === "ios" && /\bfont-chaney\b/.test(className)) {
    const flat = StyleSheet.flatten(props.style) as TextStyle | undefined;
    const shift = flat?.fontSize && flat?.lineHeight ? (CHANEY_LINE * flat.fontSize - flat.lineHeight) / 2 : 0;
    if (shift > 0) props = { ...props, style: [props.style, { transform: [{ translateY: shift }] }] };
  }
  // Default to the website's light text colour only when the caller didn't pick a colour —
  // otherwise the default and the requested colour fight and the default can win.
  const hasColor = className.split(/\s+/).some((t) => t.startsWith("text-") && !NON_COLOR_TEXT.test(t));
  return <RNText {...props} className={`${hasColor ? "" : "text-greyscale-blue-100"} ${hasFont ? "" : "font-brockmann"} ${className}`} />;
}

// ───────────────────────────── Buttons ─────────────────────────────
type ButtonVariant = "gold" | "brand" | "outline" | "ghost" | "link" | "danger";

// gold = main call to action (#FFD60A on #2B2D2D); brand = #7142FF; outline = #1D1D1F + #666469 stroke;
// danger = red, for something that can't be undone.
// `inline` makes it auto-width and centred like the website's CTAs; default fills its container.
export function Button({
  label,
  onPress,
  disabled,
  loading,
  variant = "gold",
  inline = false,
  small = false,
  icon,
  style,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  loading?: boolean;
  variant?: ButtonVariant;
  inline?: boolean;
  small?: boolean;
  icon?: ReactNode;
  style?: ViewStyle;
}) {
  const inactive = disabled || loading;
  const surface =
    variant === "gold"
      ? "bg-gold"
      : variant === "brand"
        ? "bg-brand"
        : variant === "outline"
          ? "bg-card border border-greyscale-purp-600"
          : "bg-transparent";
  const textColor = variant === "gold" ? "text-greyscale-blue-800" : variant === "link" ? "text-brand" : "text-greyscale-blue-100";
  const size = small ? "px-4 py-2" : variant === "link" || variant === "ghost" ? "px-2 py-2" : "px-6 py-3";
  const textSize = small ? "text-sm" : "text-base";
  return (
    <Pressable
      onPress={onPress}
      disabled={inactive}
      style={[inline ? { alignSelf: "center" } : null, variant === "danger" ? { backgroundColor: colors.danger } : null, style]}
      className={`items-center justify-center rounded-control ${size} ${surface} ${inactive ? "opacity-50" : "active:opacity-80"}`}
    >
      {loading ? (
        <ActivityIndicator color={variant === "gold" ? "#2B2D2D" : "#FCFFFF"} />
      ) : (
        <View className="flex-row items-center justify-center gap-2">
          {icon}
          <Text
            className={`font-brockmann-semibold ${textSize} ${textColor}`}
            style={{ letterSpacing: small ? 0 : 0.32 }}
          >
            {label}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

// ───────────────────────────── Cards ─────────────────────────────
// Website section card: #0E0F0F-ish container, 8px radius, 24px padding, violet glow.
export function GlowCard({
  children,
  style,
  gap = 24,
  padding = 24,
  glow = cardGlow,
}: {
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  gap?: number;
  padding?: number;
  glow?: object;
}) {
  return (
    <View style={[{ backgroundColor: colors.sectionContainer, borderRadius: 8, padding, gap }, glow as ViewStyle, style]}>
      {children}
    </View>
  );
}

// Legacy name used by screens that haven't been re-skinned yet.
export function Card({ children }: { children: ReactNode }) {
  return <GlowCard gap={0}>{children}</GlowCard>;
}

// Icon + 20/28 medium title (web HeaderIcon3).
export function SectionHeader({ icon, title, subtitle }: { icon?: ReactNode; title: string; subtitle?: string }) {
  return (
    <View className="gap-1">
      <View className="flex-row items-center gap-2">
        {icon}
        <Text className="flex-1 font-brockmann-medium text-xl leading-7">{title}</Text>
      </View>
      {!!subtitle && <Text className="text-sm text-greyscale-blue-500">{subtitle}</Text>}
    </View>
  );
}

// 24/32 bold, tracking 0.96, uppercase — card titles like "DRAFT BOARD", "FINAL SCORES".
export function SectionTitle({ children, center = false }: { children: string; center?: boolean }) {
  return (
    <Text
      className={`font-brockmann-bold text-2xl leading-8 ${center ? "text-center" : ""}`}
      style={{ letterSpacing: 0.96 }}
    >
      {children.toUpperCase()}
    </Text>
  );
}

export function Centered({ children }: { children: ReactNode }) {
  return <View className="flex-1 items-center justify-center px-6">{children}</View>;
}

// ───────────────────────────── Hero ─────────────────────────────
// Page hero: optional purple-300 label, Chaney title (with an optional purple suffix, e.g. "MOVIES").
export function PageHero({
  label,
  title,
  suffix,
  size = 40,
  color = colors.textPrimary,
  children,
}: {
  label?: string;
  title: string;
  suffix?: string;
  size?: number;
  color?: string;
  children?: ReactNode;
}) {
  return (
    <View className="items-center gap-3 px-1 py-4">
      {!!label && (
        <Text className="font-brockmann-bold text-purple-300" style={{ fontSize: 24, lineHeight: 36, letterSpacing: 1.28 }}>
          {label.toUpperCase()}
        </Text>
      )}
      <Text
        className="text-center font-chaney uppercase"
        style={{ fontSize: size, lineHeight: size * 1.1, color }}
      >
        {title}
        {!!suffix && <Text className="font-chaney uppercase text-purple-300" style={{ fontSize: size }}>{` ${suffix}`}</Text>}
      </Text>
      {children}
    </View>
  );
}

// ───────────────────────────── Forms ─────────────────────────────
// On iPhone a one-line text field with a fixed lineHeight draws its text low (Android is fine). Dropping the lineHeight and
// using it as the field's height instead keeps the same size and lets iOS centre the text. Use for single-line TextInputs.
export function singleLineInputStyle(style: StyleProp<TextStyle>): StyleProp<TextStyle> {
  if (Platform.OS !== "ios") return style;
  const { lineHeight, ...rest } = StyleSheet.flatten(style) ?? {};
  return lineHeight ? [rest, { height: lineHeight }] : rest;
}

// Field: label above, #1D1D1F input with a 1px #666469 stroke and 2px radius.
export function Field({
  label,
  strokeColor = "#666469",
  inputStyle,
  inputRef,
  small = false,
  ...props
}: TextInputProps & { label?: string; strokeColor?: string; inputStyle?: StyleProp<ViewStyle>; inputRef?: Ref<TextInput>; small?: boolean }) {
  // `small` is the sign-up design's field: 12px type, near-black fill, 4px radius, 44px tall.
  const fontSize = small ? 12 : 14;
  // Password fields get a show/hide eye button.
  const isPassword = !!props.secureTextEntry;
  const [hidden, setHidden] = useState(true);
  return (
    <View className="gap-[9px]" style={small ? { paddingTop: 3 } : undefined}>
      {!!label && <Text className={`font-brockmann-medium ${small ? "text-xs" : "text-sm"} leading-5`}>{label}</Text>}
      <View
        className="flex-row items-center"
        style={[
          { backgroundColor: colors.uiPrimary, borderRadius: 2, borderWidth: 1, borderColor: strokeColor, paddingHorizontal: 16, paddingVertical: 12, gap: 8 },
          // The border sits inside the design's box, so the padding gives up 1px.
          small && { backgroundColor: colors.sectionContainer, borderRadius: 4, paddingHorizontal: 15, paddingVertical: 11 },
          inputStyle,
        ]}
      >
        <TextInput
          ref={inputRef}
          placeholderTextColor={colors.textGrey}
          {...props}
          secureTextEntry={isPassword ? hidden : false}
          style={singleLineInputStyle([{ flex: 1, fontFamily: "Brockmann-Medium", fontSize, lineHeight: 20, color: colors.textPrimary, padding: 0 }, props.style])}
        />
        {isPassword && (
          <Pressable
            onPress={() => setHidden((h) => !h)}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel={hidden ? "Show password" : "Hide password"}
          >
            {hidden ? <Eye size={20} color={colors.textGrey} /> : <EyeOff size={20} color={colors.textGrey} />}
          </Pressable>
        )}
      </View>
    </View>
  );
}

// Alert style from the design: error-red 900 fill (#3D0000), 1px error-red 200 border (#FFC0C0),
// 4px radius, 16px padding, error-red 200 text — optional bold lead-in ("Title:") then 500-weight message.
export const ALERT_RED = { bg: "#3D0000", border: "#FFC0C0", text: "#FFC0C0" };

export function ErrorBanner({ children, title }: { children: ReactNode; title?: string }) {
  return (
    <View
      className="flex-row items-start"
      style={{ gap: 8, padding: 16, borderRadius: 4, backgroundColor: ALERT_RED.bg, borderWidth: 1, borderColor: ALERT_RED.border }}
    >
      <AlertCircle size={18} color={ALERT_RED.text} style={{ marginTop: 1 }} />
      <Text className="flex-1 font-brockmann-medium text-sm leading-5" style={{ color: ALERT_RED.text }}>
        {!!title && (
          <Text className="font-brockmann-bold text-sm leading-5" style={{ color: ALERT_RED.text }}>
            {title}{" "}
          </Text>
        )}
        {children}
      </Text>
    </View>
  );
}

// Pill-shaped tag, e.g. "Multiplayer" / "Local" / "In progress".
export function StatusPill({
  label,
  bg,
  border,
  color,
}: {
  label: string;
  bg: string;
  border?: string;
  color: string;
}) {
  return (
    <View
      className="self-start rounded-full px-3 py-1"
      style={{ backgroundColor: bg, borderWidth: border ? 0.5 : 0, borderColor: border }}
    >
      <Text className="font-brockmann-semibold text-xs" style={{ color }}>
        {label}
      </Text>
    </View>
  );
}

// Category chip (web: #25015E fill, 1px #907AFF stroke, 12/16).
export function CategoryChip({ label }: { label: string }) {
  return (
    <View className="self-start rounded border border-purple-300 bg-purple-800 px-2 py-1">
      <Text className="text-xs leading-4" style={{ letterSpacing: 0.72 }}>
        {label}
      </Text>
    </View>
  );
}

// ───────────────────────────── Tabs ─────────────────────────────
// Segmented pill control: rounded-full, 1px #49474B border, segments separated by 1px gaps.
export function PillTabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: readonly { key: T; label: string }[];
  value: T;
  onChange: (key: T) => void;
}) {
  return (
    <View
      className="flex-row overflow-hidden rounded-full border border-greyscale-purp-700"
      style={{ backgroundColor: colors.itemStroke, gap: 1 }}
    >
      {tabs.map((t) => (
        <Pressable
          key={t.key}
          onPress={() => onChange(t.key)}
          className={`flex-1 items-center px-4 py-3 ${value === t.key ? "bg-brand" : "bg-card"}`}
        >
          <Text className="font-brockmann-medium text-sm leading-5">{t.label}</Text>
        </Pressable>
      ))}
    </View>
  );
}

// ───────────────────────────── Rank badge ─────────────────────────────
const RANK_RINGS: Record<number, { ring: readonly [string, string]; fill: string }> = {
  1: { ring: ["#FFF2B2", "#F0AA11"], fill: "#FFD60A" },
  2: { ring: ["#E5E5E5", "#666666"], fill: "#CCCCCC" },
  3: { ring: ["#FFAE78", "#95430C"], fill: "#DE7E3E" },
};

export function RankBadge({ rank, size = 32 }: { rank: number; size?: number }) {
  const podium = RANK_RINGS[rank];
  const label = (
    <Text
      className="font-brockmann-bold"
      style={{ fontSize: 16, color: podium ? "#1D1D1F" : "#0E0F0F" }}
    >
      {rank}
    </Text>
  );
  if (!podium) {
    return (
      <View
        style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: "#907AFF", alignItems: "center", justifyContent: "center" }}
      >
        {label}
      </View>
    );
  }
  return (
    <LinearGradient
      colors={[...podium.ring]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={{ width: size, height: size, borderRadius: size / 2, padding: 2 }}
    >
      <View
        style={{ flex: 1, borderRadius: size / 2, backgroundColor: podium.fill, alignItems: "center", justifyContent: "center" }}
      >
        {label}
      </View>
    </LinearGradient>
  );
}

// ───────────────────────────── Avatar ─────────────────────────────
export function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

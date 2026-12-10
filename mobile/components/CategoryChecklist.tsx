import { useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import { Check } from "lucide-react-native";
import { categoryLabel } from "../lib/draftBoard";
import { analyzeCategories, cachedCounts, estimateCount, type CategoryOption, type SetupTheme } from "../lib/draftSetup";
import { colors } from "../lib/theme";
import { Text } from "./ui";

// The category tick list with movie counts, used by draft setup and the lobby's Edit sheet.

// Category display order from the website: custom/actor categories, genres, decades, others, then Oscar/Blockbuster/Sequel/Wild Card.
const GENRES = ["Action/Adventure", "Animated", "Comedy", "Drama/Romance", "Sci-Fi/Fantasy", "Horror/Thriller", "Documentary"];
const END = ["Academy Award Nominee or Winner", "Blockbuster (minimum of $50 Mil)", "Sequel", "Wild Card"];
const isDecade = (n: string) => /^\d{2}'s$|^\d{4}'s$/.test(n);
export function categoryRank(name: string, custom: Set<string>): number {
  if (custom.has(name)) return 0;
  if (GENRES.includes(name)) return 1 + GENRES.indexOf(name) / 100;
  if (isDecade(name)) return 2;
  const e = END.indexOf(name);
  if (e >= 0) return 4 + e / 100;
  return 3;
}

/** Categories in the website's order (the draft's own custom ones first). */
export function sortCategories(options: CategoryOption[], theme: SetupTheme | null): CategoryOption[] {
  const custom = new Set(options.filter((c) => c.count != null && !GENRES.includes(c.name) && !END.includes(c.name) && !isDecade(c.name) && theme === "people").map((c) => c.name));
  return [...options].sort((a, b) => categoryRank(a.name, custom) - categoryRank(b.name, custom));
}

/**
 * Movie counts per category. Year and filmography drafts show estimates at once and fill in the real numbers
 * from one batched call; a category with fewer movies than players can't be picked. Pass theme null to wait.
 */
export function useCategoryCounts(theme: SetupTheme | null, option: string, options: CategoryOption[], playerCount: number) {
  const [analysis, setAnalysis] = useState<Map<string, number>>(new Map());
  const [analyzing, setAnalyzing] = useState(false);

  useEffect(() => {
    if (!theme || theme === "spec-draft" || options.length === 0) {
      // Don't let the last pick's counts judge the next one's categories.
      setAnalysis((m) => (m.size ? new Map() : m));
      return;
    }
    const names = options.map((c) => c.name);
    setAnalysis(cachedCounts(theme, option, names));
    let cancelled = false;
    setAnalyzing(true);
    analyzeCategories(theme, option, names)
      .then((m) => !cancelled && setAnalysis(m))
      .finally(() => !cancelled && setAnalyzing(false));
    return () => {
      cancelled = true;
    };
  }, [theme, option, options]);

  // Real count if we have it; otherwise a known list size (actor/special lists) or the website's rough estimate.
  const isEstimate = (c: CategoryOption) => theme !== "spec-draft" && !analysis.has(c.name) && c.count == null;
  const countFor = (c: CategoryOption): number | null =>
    analysis.get(c.name) ?? c.count ?? (theme !== "spec-draft" ? estimateCount(c.name) : null);

  const disabledReason = (c: CategoryOption): string | null => {
    if (c.alwaysOk) return null;
    const count = countFor(c);
    if (count != null && count < playerCount) return "low";
    return null;
  };

  return { analysis, analyzing, countFor, isEstimate, disabledReason };
}

// Figma "Category Counts": green pill, 10/14 text.
function CountBadge({ count, players, estimate }: { count: number; players: number; estimate?: boolean }) {
  const tone =
    count >= players * 2
      ? { bg: "#41DA86", fg: "#002912", border: "#ADF2CC" }
      : count >= players
        ? { bg: "#FFDF42", fg: "#292200", border: "#FFF2B2" }
        : { bg: "#FF6C6C", fg: "#1D1D1F", border: "#FFC0C0" };
  return (
    <View style={{ backgroundColor: tone.bg, borderColor: tone.border, borderWidth: 1, borderRadius: 4, paddingHorizontal: 4, paddingVertical: 2 }}>
      <Text style={{ color: tone.fg, fontSize: 10, lineHeight: 14, letterSpacing: 0.3 }}>{estimate ? `~${count}` : count}</Text>
    </View>
  );
}

export function CategoryChecklist({
  categories,
  selected,
  onToggle,
  playerCount,
  showCounts,
  countFor,
  isEstimate,
  disabledReason,
}: {
  categories: CategoryOption[];
  selected: Set<string>;
  onToggle: (c: CategoryOption) => void;
  playerCount: number;
  showCounts: boolean;
  countFor: (c: CategoryOption) => number | null;
  isEstimate: (c: CategoryOption) => boolean;
  disabledReason: (c: CategoryOption) => string | null;
}) {
  return (
    <View style={{ gap: 10, padding: 4 }}>
      {categories.map((c) => {
        const on = selected.has(c.name);
        // A ticked category can always be unticked.
        const reason = on ? null : disabledReason(c);
        const count = countFor(c);
        const showBadge = showCounts && c.name !== "Wild Card" && count != null;
        return (
          <Pressable
            key={c.name}
            onPress={() => onToggle(c)}
            disabled={!!reason}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: on, disabled: !!reason }}
            className="flex-row items-center"
            style={{ gap: 8, opacity: reason ? 0.6 : 1 }}
          >
            <View
              style={{
                width: 16,
                height: 16,
                borderRadius: 4,
                alignItems: "center",
                justifyContent: "center",
                borderWidth: 1,
                borderColor: reason ? "#CCCCCC" : colors.accent,
                backgroundColor: reason ? "#F5F5F5" : on ? colors.brand : "transparent",
              }}
            >
              {on && <Check size={11} color="#FFFFFF" />}
            </View>
            <Text className="flex-1 font-brockmann-medium" style={{ fontSize: 12, lineHeight: 20 }}>
              {categoryLabel(c.name)}
            </Text>
            {showBadge && <CountBadge count={count!} players={playerCount} estimate={isEstimate(c)} />}
          </Pressable>
        );
      })}
    </View>
  );
}

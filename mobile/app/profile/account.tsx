import { useNavSpace } from "../../lib/navSpace";
import { useEffect, useState } from "react";
import { Linking, Pressable, ScrollView, Switch, TextInput, View } from "react-native";
import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import { useRouter } from "expo-router";
import { useAuth } from "../../contexts/AuthContext";
import { useMyDrafts } from "../../hooks/useMyDrafts";
import { notifyProfileChanged, useMyProfile } from "../../hooks/useMyProfile";
import { supabase } from "../../lib/supabase";
import { uploadAvatar, validateAvatar } from "../../lib/avatar";
import { colors } from "../../lib/theme";
import { ArrowLeftIcon, EditIcon } from "../../components/icons";
import { Text, initialsOf } from "../../components/ui";
import { showAlert } from "../../lib/alert";

// Account Information, from the second Figma frame: back link, photo, name (editable), email, total drafts and the
// product-updates switch. Same saves as the website: name and photo go to your profile row, the switch also syncs the email list.

const PURPLE_200 = "#BCB2FF";

export default function AccountInformation() {
  const navSpace = useNavSpace();
  const router = useRouter();
  const { user, signOut } = useAuth();
  const profile = useMyProfile();
  const { drafts } = useMyDrafts();
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [savingName, setSavingName] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [optIn, setOptIn] = useState(false);
  const [optBusy, setOptBusy] = useState(false);

  // Keep the switch in step with what's saved.
  useEffect(() => setOptIn(profile.marketingOptIn), [profile.marketingOptIn]);

  const saveName = async () => {
    const name = nameDraft.trim();
    if (!user || !name) return;
    setSavingName(true);
    const { error } = await supabase.from("profiles").update({ name }).eq("id", user.id);
    setSavingName(false);
    if (error) {
      showAlert("Could not update name", "Something went wrong. Please try again.");
      return;
    }
    setEditingName(false);
    notifyProfileChanged();
  };

  const choosePhoto = async () => {
    if (!user) return;
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images"], allowsEditing: true, aspect: [1, 1], quality: 0.8 });
    if (result.canceled || !result.assets[0]) return;
    const asset = result.assets[0];
    const problem = validateAvatar(asset);
    if (problem) {
      showAlert("Invalid file", problem);
      return;
    }
    setUploading(true);
    try {
      await uploadAvatar(user.id, asset.uri);
      notifyProfileChanged();
    } catch {
      showAlert("Upload failed", "Could not save your photo. Please try again.");
    } finally {
      setUploading(false);
    }
  };

  const changeOptIn = async (checked: boolean) => {
    if (!user) return;
    setOptIn(checked);
    setOptBusy(true);
    const now = new Date().toISOString();
    const updates = checked
      ? { marketing_emails_opt_in: true, marketing_emails_opt_in_at: now, marketing_emails_opt_out_at: null }
      : { marketing_emails_opt_in: false, marketing_emails_opt_in_at: null, marketing_emails_opt_out_at: now };
    const { error } = await supabase.from("profiles").update(updates).eq("id", user.id);
    if (error) {
      setOptIn(!checked);
      setOptBusy(false);
      showAlert("Could not update", "Failed to update email preferences. Please try again.");
      return;
    }
    // The preference is saved; this just tells the email provider. A failure there isn't fatal.
    const { error: syncError } = await supabase.functions.invoke("sync-marketing-audience", { body: {} });
    setOptBusy(false);
    notifyProfileChanged();
    if (syncError) showAlert("Preference saved", "Saved in your account, but we could not update our email provider. You can try again later.");
  };

  return (
    <ScrollView contentContainerStyle={{ paddingHorizontal: 8, paddingTop: 20, paddingBottom: 32 + navSpace, gap: 24 }} keyboardShouldPersistTaps="handled">
      <Pressable
        onPress={() => router.back()}
        accessibilityRole="button"
        className="flex-row items-center self-start active:opacity-70"
        style={{ gap: 8, paddingHorizontal: 8, paddingVertical: 4 }}
      >
        <ArrowLeftIcon size={24} color={PURPLE_200} />
        <Text className="font-brockmann-semibold" style={{ fontSize: 14, lineHeight: 20, letterSpacing: 0.28, color: PURPLE_200 }}>
          Back to Profile
        </Text>
      </Pressable>

      <View style={{ padding: 8, gap: 16 }}>
        <Text className="font-brockmann-bold" style={{ fontSize: 18, lineHeight: 24, letterSpacing: 0.72 }}>
          Account Information
        </Text>

        <View style={{ gap: 12 }}>
          {/* Photo */}
          <View className="flex-row items-center" style={{ gap: 12 }}>
            {profile.avatarUrl ? (
              <Image source={{ uri: profile.avatarUrl }} style={{ width: 80, height: 80, borderRadius: 40, borderWidth: 2, borderColor: colors.brand }} contentFit="cover" />
            ) : (
              <View
                style={{ width: 80, height: 80, borderRadius: 40, backgroundColor: colors.purple700, borderWidth: 2, borderColor: colors.brand, alignItems: "center", justifyContent: "center" }}
              >
                <Text className="font-brockmann-semibold" style={{ fontSize: 30, lineHeight: 45 }}>
                  {initialsOf(profile.name)}
                </Text>
              </View>
            )}
            <View className="flex-1" style={{ gap: 4 }}>
              <Pressable
                onPress={choosePhoto}
                disabled={uploading}
                accessibilityRole="button"
                className="items-center active:opacity-80"
                style={{ backgroundColor: colors.uiPrimary, borderWidth: 1, borderColor: colors.buttonStroke, borderRadius: 2, paddingHorizontal: 8, paddingVertical: 4, opacity: uploading ? 0.5 : 1 }}
              >
                <Text className="font-brockmann-medium text-greyscale-blue-300" style={{ fontSize: 12, lineHeight: 20 }}>
                  {uploading ? "Uploading…" : "Edit Photo"}
                </Text>
              </Pressable>
              <Text style={{ fontSize: 10, lineHeight: 14, color: "#818881" }}>PNG, JPEG or WebP · Max 5MB</Text>
            </View>
          </View>

          {/* Name */}
          {editingName ? (
            <View style={{ gap: 8 }}>
              <TextInput
                value={nameDraft}
                onChangeText={setNameDraft}
                autoFocus
                autoCapitalize="words"
                placeholder="Your name"
                placeholderTextColor={colors.textGrey}
                style={{
                  backgroundColor: colors.uiPrimary,
                  borderWidth: 1,
                  borderColor: colors.buttonStroke,
                  borderRadius: 2,
                  paddingHorizontal: 16,
                  paddingVertical: 12,
                  fontFamily: "Brockmann-Medium",
                  fontSize: 14,
                  color: colors.textPrimary,
                }}
              />
              <View className="flex-row" style={{ gap: 8 }}>
                <Pressable
                  onPress={saveName}
                  disabled={savingName || !nameDraft.trim()}
                  className="items-center active:opacity-80"
                  style={{ backgroundColor: colors.brand, borderRadius: 2, paddingHorizontal: 16, paddingVertical: 8, opacity: savingName || !nameDraft.trim() ? 0.5 : 1 }}
                >
                  <Text className="font-brockmann-semibold" style={{ fontSize: 14, lineHeight: 20, letterSpacing: 0.28 }}>
                    {savingName ? "Saving…" : "Save"}
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => setEditingName(false)}
                  className="items-center active:opacity-80"
                  style={{ backgroundColor: colors.uiPrimary, borderWidth: 1, borderColor: colors.buttonStroke, borderRadius: 2, paddingHorizontal: 16, paddingVertical: 8 }}
                >
                  <Text className="font-brockmann-semibold text-greyscale-blue-300" style={{ fontSize: 14, lineHeight: 20, letterSpacing: 0.28 }}>
                    Cancel
                  </Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <View className="flex-row items-center" style={{ gap: 6 }}>
              <Text className="font-brockmann-semibold text-greyscale-blue-300" style={{ fontSize: 14, lineHeight: 20, letterSpacing: 0.28 }}>
                Name:
              </Text>
              <Text className="flex-shrink text-greyscale-blue-300" style={{ fontSize: 14, lineHeight: 20 }} numberOfLines={1}>
                {profile.name}
              </Text>
              <Pressable
                onPress={() => {
                  setNameDraft(profile.name);
                  setEditingName(true);
                }}
                accessibilityRole="button"
                accessibilityLabel="Edit name"
                hitSlop={8}
                className="active:opacity-70"
                style={{ padding: 4, borderRadius: 6 }}
              >
                <EditIcon size={16} color={colors.textGrey} />
              </Pressable>
            </View>
          )}

          {/* Email */}
          <Text className="text-greyscale-blue-300" style={{ fontSize: 16, lineHeight: 24 }}>
            <Text className="font-brockmann-bold text-greyscale-blue-300" style={{ fontSize: 16 }}>
              Email:
            </Text>{" "}
            {profile.email}
          </Text>

          {/* Total drafts */}
          <Text className="text-greyscale-blue-300" style={{ fontSize: 16, lineHeight: 24 }}>
            <Text className="font-brockmann-bold text-greyscale-blue-300" style={{ fontSize: 16 }}>
              Total Drafts:
            </Text>{" "}
            {drafts.length}
          </Text>
        </View>

        {/* Product updates by email */}
        <View className="flex-row items-start justify-between" style={{ borderTopWidth: 1, borderTopColor: colors.itemStroke, paddingTop: 12, paddingBottom: 2, gap: 16 }}>
          <View className="flex-1" style={{ gap: 4 }}>
            <Text className="font-brockmann-semibold" style={{ fontSize: 14, lineHeight: 20, letterSpacing: 0.28, color: "#FAFEFF" }}>
              Product updates by email
            </Text>
            <Text className="font-brockmann-medium" style={{ fontSize: 12, lineHeight: 20, color: "#BBC3BF" }}>
              Optional. Get product news and occasional tips from Movie Drafter. You can change this anytime. Marketing emails include an unsubscribe link. See our{" "}
              <Text
                onPress={() => Linking.openURL("https://moviedrafter.com/privacy-policy")}
                className="font-brockmann-medium"
                style={{ fontSize: 14, lineHeight: 20, color: "#640AFF" }}
              >
                Privacy Policy
              </Text>
              .
            </Text>
          </View>
          <Switch
            value={optIn}
            onValueChange={changeOptIn}
            disabled={optBusy}
            accessibilityLabel="Receive product updates by email"
            trackColor={{ false: colors.itemStroke, true: "#640AFF" }}
            thumbColor="#FFFEF5"
          />
        </View>
      </View>

      {/* Sign Out */}
      <Pressable
        onPress={() => signOut()}
        accessibilityRole="button"
        className="items-center justify-center active:opacity-80"
        style={{ backgroundColor: colors.uiPrimary, borderWidth: 1, borderColor: colors.buttonStroke, borderRadius: 2, paddingHorizontal: 18, paddingVertical: 8 }}
      >
        <Text className="font-brockmann-semibold" style={{ fontSize: 14, lineHeight: 20, letterSpacing: 0.28 }}>
          Sign Out
        </Text>
      </Pressable>
    </ScrollView>
  );
}

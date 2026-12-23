import { useState } from "react";
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { StatusBar } from "expo-status-bar";
import { Button, Notice, ui } from "./src/components/LedgerUI";
import { FinanceProvider, useFinance } from "./src/context/FinanceContext";
import { AccountsScreen } from "./src/screens/AccountsScreen";
import { BackupScreen } from "./src/screens/BackupScreen";
import { OverviewScreen } from "./src/screens/OverviewScreen";
import { QuickEntryScreen } from "./src/screens/QuickEntryScreen";
import { StewardshipScreen } from "./src/screens/StewardshipScreen";
import { colors } from "./src/theme";

const tabs = [
  { key: "Overview", icon: "▤" },
  { key: "Add", icon: "+" },
  { key: "Accounts", icon: "▱" },
  { key: "Stewardship", icon: "◇" },
  { key: "Backup", icon: "⇧" },
] as const;

function LedgerApp() {
  const [tab, setTab] = useState<(typeof tabs)[number]["key"]>("Overview");
  const { workspace, loading, error, refresh } = useFinance();
  const workspaceKey = workspace?.id ?? "none";

  return (
    <SafeAreaView edges={["top", "left", "right"]} style={styles.frame}>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.frame}>
        {loading || error ? (
          <View style={styles.status}>
            <Text accessibilityRole="header" style={ui.title}>Sika</Text>
            {loading ? <ActivityIndicator color={colors.brand} accessibilityLabel="Opening local workspace" /> : null}
            {error ? <><Notice message={error} error /><Button title="Try again" onPress={() => void refresh()} /></> : null}
          </View>
        ) : (
          <>
            <View style={styles.frame} key={tab}>
              {tab === "Overview" && <OverviewScreen onAdd={() => setTab("Add")} />}
              {tab === "Add" && <QuickEntryScreen key={workspaceKey} onAccounts={() => setTab("Accounts")} />}
              {tab === "Accounts" && <AccountsScreen key={workspaceKey} />}
              {tab === "Stewardship" && <StewardshipScreen key={workspaceKey} />}
              {tab === "Backup" && <BackupScreen />}
            </View>
            <SafeAreaView edges={["bottom"]} style={styles.tabSurface}>
              <View accessibilityRole="tablist" style={styles.tabs}>
                {tabs.map(({ key, icon }) => (
                  <Pressable
                    key={key} accessibilityRole="tab" accessibilityLabel={key}
                    accessibilityState={{ selected: tab === key }} onPress={() => setTab(key)} style={styles.tab}
                  >
                    <Text importantForAccessibility="no" style={[styles.icon, tab === key && styles.activeIcon]}>{icon}</Text>
                    <Text style={[styles.tabText, tab === key && styles.activeText]}>{key}</Text>
                  </Pressable>
                ))}
              </View>
            </SafeAreaView>
          </>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <FinanceProvider><LedgerApp /></FinanceProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1, backgroundColor: colors.paper },
  status: { flex: 1, gap: 14, alignItems: "center", justifyContent: "center", padding: 20 },
  tabSurface: { backgroundColor: colors.card, borderTopWidth: 1, borderTopColor: colors.line },
  tabs: { flexDirection: "row", alignSelf: "center", width: "100%", maxWidth: 620, paddingHorizontal: 4 },
  tab: { flex: 1, alignItems: "center", justifyContent: "center", gap: 3, minHeight: 62, paddingVertical: 6 },
  icon: { width: 38, textAlign: "center", borderRadius: 14, overflow: "hidden", color: colors.muted, fontSize: 20, lineHeight: 26, fontWeight: "600" },
  activeIcon: { color: colors.brand, backgroundColor: colors.brandSurface },
  tabText: { textAlign: "center", color: colors.muted, fontSize: 10, fontWeight: "600" },
  activeText: { color: colors.brand },
});

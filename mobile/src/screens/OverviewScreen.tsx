import { useState } from "react";
import { formatMinorUnits } from "@sika/core";
import { StyleSheet, Text, View } from "react-native";
import { Button, Card, Choice, Header, LedgerScreen, Notice, Pill, ui } from "../components/LedgerUI";
import { useFinance } from "../context/FinanceContext";
import { formError } from "../finance-form";
import { colors, movement } from "../theme";

export function OverviewScreen({ onAdd }: { onAdd: () => void }) {
  const { overview, activePlan, workspaces, switchWorkspace } = useFinance();
  const [switching, setSwitching] = useState(false);
  const [switchError, setSwitchError] = useState<string>();
  if (!overview) return null;
  const { workspace, netPositionMinor, assetsMinor, liabilitiesMinor, safeToSpendMinor, givingReservesOwedMinor, recentTransactions } = overview;
  const money = (amount: number) => formatMinorUnits(amount, workspace.currency);
  const metrics = [
    { label: "Assets", amount: assetsMinor },
    { label: "Liabilities", amount: liabilitiesMinor },
    { label: "Safe-to-Spend", amount: safeToSpendMinor },
  ];

  async function selectWorkspace(id: string) {
    if (switching || id === workspace.id) return;
    setSwitching(true);
    setSwitchError(undefined);
    try {
      await switchWorkspace(id);
    } catch (error) {
      setSwitchError(formError(error));
    } finally {
      setSwitching(false);
    }
  }

  return (
    <LedgerScreen>
      <Header eyebrow="SIKA / YOUR LEDGER" title={workspace.name} />
      <Pill text="Local-only · Offline ready" />
      {workspaces.length > 1 ? (
        <View style={ui.stack}>
          <Text style={ui.label}>{switching ? "Opening workspace…" : "Local workspaces"}</Text>
          <View style={ui.wrap}>
            {workspaces.map(({ id, name, currency }) => {
              const duplicate = workspaces.some((item) => item.id !== id && item.name === name && item.currency === currency);
              return <Choice key={id} label={`${name} · ${currency}${duplicate ? ` · ${id.slice(0, 8)}` : ""}`}
                selected={id === workspace.id} onPress={() => void selectWorkspace(id)} />;
            })}
          </View>
          {switchError ? <Notice message={switchError} error /> : null}
        </View>
      ) : null}
      <View style={styles.hero}>
        <Text style={styles.heroLabel}>NET POSITION</Text>
        <Text style={styles.heroAmount} adjustsFontSizeToFit numberOfLines={1}>{money(netPositionMinor)}</Text>
        <Text style={styles.heroCaption}>Assets less liabilities · {workspace.currency}</Text>
      </View>
      <Card>
        {metrics.map(({ label, amount }, index) => (
          <View key={label} style={[ui.row, index > 0 && ui.divider]}>
            <Text style={ui.body}>{label}</Text><Text style={ui.amount}>{money(amount)}</Text>
          </View>
        ))}
      </Card>
      <Card>
        <Text accessibilityRole="header" style={ui.section}>Stewardship Reserves Owed</Text>
        <View style={ui.row}>
          <Text style={[ui.muted, ui.fill]}>{activePlan ? "Set aside for tithe and giving" : "No active allocation plan"}</Text>
          <Text style={[ui.amount, styles.owed]}>{money(givingReservesOwedMinor)}</Text>
        </View>
      </Card>
      <Card>
        <Text accessibilityRole="header" style={ui.section}>Recent Transactions</Text>
        {recentTransactions.length === 0 ? (
          <><Text style={ui.muted}>Nothing recorded yet. Add income, expenses or giving to get started.</Text>
            <Button title="Add a transaction" onPress={onAdd} secondary /></>
        ) : recentTransactions.map((transaction) => {
          const tone = movement[transaction.type];
          const amount = transaction.type === "income"
            ? "+" + money(transaction.amountMinor)
            : money(-transaction.amountMinor);
          return (
            <View key={transaction.id} style={[ui.row, ui.divider]}>
              <View style={[ui.fill, ui.stack]}>
                <Pill text={tone.label} ink={tone.ink} surface={tone.surface} />
                <Text style={ui.body}>{transaction.notes || transaction.category || tone.label}</Text>
                <Text style={ui.muted}>{transaction.date}{transaction.status === "pending" ? " · Pending" : ""}</Text>
              </View>
              <Text style={[ui.amount, { color: tone.ink }]}>{amount}</Text>
            </View>
          );
        })}
      </Card>
    </LedgerScreen>
  );
}

const styles = StyleSheet.create({
  hero: { backgroundColor: colors.hero, borderRadius: 20, padding: 21, gap: 7 },
  heroLabel: { color: colors.heroMuted, fontSize: 12, fontWeight: "700", letterSpacing: 1.6 },
  heroAmount: { color: colors.heroInk, fontSize: 46, fontWeight: "700", letterSpacing: -1.8, fontVariant: ["tabular-nums"] },
  heroCaption: { color: colors.heroMuted, fontSize: 13 },
  owed: { color: colors.obligation },
});

import { formatMinorUnits } from "@sika/core";
import { StyleSheet, Text, View } from "react-native";
import { Button, Card, Header, LedgerScreen, Pill, ui } from "../components/LedgerUI";
import { useFinance } from "../context/FinanceContext";
import { colors, movement } from "../theme";

export function OverviewScreen({ onAdd }: { onAdd: () => void }) {
  const { overview, activePlan } = useFinance();
  if (!overview) return null;
  const { workspace, netPositionMinor, assetsMinor, liabilitiesMinor, safeToSpendMinor, givingReservesOwedMinor, recentTransactions } = overview;
  const money = (amount: number) => formatMinorUnits(amount, workspace.currency);
  const metrics = [
    { label: "Assets", amount: assetsMinor },
    { label: "Liabilities", amount: liabilitiesMinor },
    { label: "Safe-to-Spend", amount: safeToSpendMinor },
  ];

  return (
    <LedgerScreen>
      <Header eyebrow="SIKA / YOUR LEDGER" title={workspace.name} />
      <Pill text="Local-only · Offline ready" />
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

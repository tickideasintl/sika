import { useState } from "react";
import { formatMinorUnits, type AccountClass } from "@sika/core";
import { Text, View } from "react-native";
import { Button, Card, Choice, Field, Header, LedgerScreen, Notice, Pill, ui } from "../components/LedgerUI";
import { useFinance } from "../context/FinanceContext";
import { formError, parseAmount } from "../finance-form";
import { colors } from "../theme";

export function AccountsScreen() {
  const { workspace, accounts, addAccount } = useFinance();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [accountClass, setAccountClass] = useState<AccountClass>("asset");
  const [opening, setOpening] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  if (!workspace) return null;

  async function submit() {
    if (busy) return;
    setNotice(undefined);
    setBusy(true);
    try {
      if (!name.trim()) throw new Error("Enter an account name.");
      await addAccount({ name, accountClass, openingBalanceMinor: parseAmount(opening.trim() || "0", "Opening balance", true) });
      setName("");
      setOpening("");
      setAccountClass("asset");
      setEditing(false);
      setNotice({ text: "Account added to your local ledger." });
    } catch (error) {
      setNotice({ text: formError(error), error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <LedgerScreen>
      <Header eyebrow="SIKA / BALANCES" title="Accounts" description="Track money you hold and money you owe. Balances reflect cleared activity." />
      {editing ? (
        <Card>
          <Text accessibilityRole="header" style={ui.section}>Add Account</Text>
          <Field label="Account name" value={name} onChangeText={setName} placeholder="e.g. Everyday cash" editable={!busy} maxLength={100} />
          <Text style={ui.label}>Account class</Text>
          <View style={ui.wrap}>
            {(["asset", "liability"] as const).map((value) => (
              <Choice key={value} label={value === "asset" ? "Asset" : "Liability"} selected={value === accountClass} onPress={() => setAccountClass(value)} />
            ))}
          </View>
          <Field label={`Opening balance (${workspace.currency})`} value={opening} onChangeText={setOpening} placeholder="0.00" keyboardType="decimal-pad" editable={!busy} />
          <Button title={busy ? "Saving…" : "Save account"} onPress={() => void submit()} disabled={busy} />
          <Button title="Cancel" onPress={() => { setEditing(false); setNotice(undefined); }} secondary disabled={busy} />
        </Card>
      ) : <Button title="Add Account" onPress={() => { setEditing(true); setNotice(undefined); }} />}
      {notice ? <Notice message={notice.text} error={notice.error} /> : null}
      {accounts.length === 0 ? <Card><Text style={ui.muted}>No accounts yet. Create a cash, bank or credit account to start recording activity.</Text></Card> : null}
      {accounts.map(({ id, name: accountName, accountClass: accountType, balanceMinor }) => (
        <Card key={id}>
          <View style={ui.row}>
            <View style={[ui.fill, ui.stack]}>
              <Text style={ui.body}>{accountName}</Text>
              {accountType === "asset" ? <Pill text="Asset" /> : <Pill text="Liability" ink={colors.obligation} surface={colors.obligationSurface} />}
            </View>
            <Text style={ui.amount}>{formatMinorUnits(balanceMinor, workspace.currency)}</Text>
          </View>
        </Card>
      ))}
    </LedgerScreen>
  );
}

import { useEffect, useState } from "react";
import { formatMinorUnits, type TransactionType } from "@sika/core";
import { Text, View } from "react-native";
import { Button, Card, Choice, Field, Header, LedgerScreen, Notice, ui } from "../components/LedgerUI";
import { useFinance } from "../context/FinanceContext";
import { localDateKey } from "../date";
import { formError, parseAmount, previewIncomeAllocation, validDate } from "../finance-form";
import type { AllocationPlanWithBuckets } from "../storage/repository";
import { movement } from "../theme";

export function QuickEntryScreen({ onAccounts }: { onAccounts: () => void }) {
  const { workspace, accounts, activePlan, reserves, addTransaction, getPlanForDate } = useFinance();
  const [type, setType] = useState<TransactionType>("expense");
  const [amount, setAmount] = useState("");
  const [grossAmount, setGrossAmount] = useState("");
  const [category, setCategory] = useState("");
  const [notes, setNotes] = useState("");
  const [date, setDate] = useState(() => localDateKey());
  const [chosenAccount, setChosenAccount] = useState("");
  const [chosenBucket, setChosenBucket] = useState("");
  const [datedPlan, setDatedPlan] = useState<{ date: string; plan: AllocationPlanWithBuckets | null }>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const today = localDateKey();

  useEffect(() => {
    if (type !== "income" || !validDate(date) || date === today) return;
    let current = true;
    void getPlanForDate(date).then(
      (plan) => { if (current) setDatedPlan({ date, plan }); },
      () => { if (current) setDatedPlan({ date, plan: null }); },
    );
    return () => { current = false; };
  }, [type, date, today, workspace?.id, activePlan, getPlanForDate]);

  if (!workspace) return null;
  const plan = date === today ? activePlan : datedPlan?.date === date ? datedPlan.plan : null;
  const accountId = accounts.some(({ id }) => id === chosenAccount) ? chosenAccount : accounts[0]?.id;
  const buckets = reserves.filter(({ bucket, remainingReserveMinor }) =>
    (bucket.isTithe || bucket.isGivingReserve) && remainingReserveMinor > 0,
  );
  const bucketId = buckets.some(({ bucket }) => bucket.id === chosenBucket) ? chosenBucket : "";
  const money = (minor: number) => formatMinorUnits(minor, workspace.currency);
  const gross = type === "income" && plan?.incomeBasis === "gross";

  const preview = (() => {
    if (type !== "income" || !plan || !validDate(date)) return null;
    try {
      return previewIncomeAllocation(plan, {
        type, date, category: category.trim() || null, amountMinor: parseAmount(amount),
        grossIncomeAmountMinor: gross && grossAmount.trim() ? parseAmount(grossAmount, "Gross income") : null,
      });
    } catch {
      return null;
    }
  })();

  async function submit() {
    if (busy) return;
    setNotice(undefined);
    setBusy(true);
    try {
      if (!accountId) throw new Error("Choose an account first.");
      if (!validDate(date)) throw new Error("Enter a valid date in YYYY-MM-DD format.");
      await addTransaction({
        accountId, type, date,
        amountMinor: parseAmount(amount),
        grossIncomeAmountMinor: gross && grossAmount.trim() ? parseAmount(grossAmount, "Gross income") : null,
        category: category.trim() || null,
        notes: notes.trim() || null,
        fulfillBucketId: type === "giving" ? bucketId || null : null,
      });
      setAmount("");
      setGrossAmount("");
      setCategory("");
      setNotes("");
      setChosenBucket("");
      setNotice({ text: `${movement[type].label} recorded on this device.` });
    } catch (error) {
      setNotice({ text: formError(error), error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <LedgerScreen>
      <Header eyebrow="SIKA / QUICK ENTRY" title="Add a Transaction" description="Record income, an expense, or a gift in your local ledger." />
      {accounts.length === 0 ? (
        <Card>
          <Text style={ui.body}>Add an account before recording your first transaction.</Text>
          <Button title="Go to Accounts" onPress={onAccounts} />
        </Card>
      ) : (
        <>
          <Card>
            <Text style={ui.label}>Transaction type</Text>
            <View style={ui.wrap}>
              {(["income", "expense", "giving"] as const).map((value) => {
                const { label, ink, surface } = movement[value];
                return <Choice key={value} label={label} selected={type === value} onPress={() => { setType(value); setNotice(undefined); }} ink={ink} surface={surface} />;
              })}
            </View>
            <Field label={`Amount (${workspace.currency})`} placeholder="0.00" keyboardType="decimal-pad" value={amount} onChangeText={setAmount} editable={!busy} />
            {gross ? (
              <Field label={`Gross income (${workspace.currency}, optional)`} placeholder="Required to allocate on gross income" keyboardType="decimal-pad" value={grossAmount} onChangeText={setGrossAmount} editable={!busy} />
            ) : null}
            <Field label="Description (optional)" placeholder="What was it for?" value={notes} maxLength={2000} onChangeText={setNotes} editable={!busy} />
            <Field label="Category (optional)" placeholder={type === "income" ? "e.g. Salary" : "e.g. Groceries"} value={category} maxLength={100} onChangeText={setCategory} editable={!busy} />
            <Text style={ui.label}>Account</Text>
            <View style={ui.wrap}>
              {accounts.map(({ id, name }) => (
                <Choice key={id} label={name} selected={accountId === id} onPress={() => setChosenAccount(id)} />
              ))}
            </View>
            <Field label="Date (YYYY-MM-DD)" value={date} onChangeText={setDate} maxLength={10} editable={!busy} autoCorrect={false} />
          </Card>
          {type === "giving" && buckets.length > 0 ? (
            <Card>
              <Text style={ui.label}>Fulfill Reserve Bucket (optional)</Text>
              <View style={ui.wrap}>
                <Choice label="None" selected={!bucketId} onPress={() => setChosenBucket("")} />
                {buckets.map(({ bucket, remainingReserveMinor }) => (
                  <Choice key={bucket.id} label={`${bucket.name} · ${money(remainingReserveMinor)} owed`} selected={bucketId === bucket.id} onPress={() => setChosenBucket(bucket.id)} />
                ))}
              </View>
            </Card>
          ) : null}
          {type === "income" && plan ? (
            <Card>
              <Text accessibilityRole="header" style={ui.section}>Automatic Allocation Preview</Text>
              {preview ? preview.amounts.map(({ key, amountMinor }, index) => (
                <View key={key} style={ui.row}>
                  <Text style={ui.body}>{plan.buckets[index].name}</Text>
                  <Text style={ui.amount}>{money(amountMinor)}</Text>
                </View>
              )) : <Text style={ui.muted}>Enter an eligible income amount to see what will be set aside.</Text>}
              {preview && preview.unallocatedMinor > 0 ? (
                <View style={ui.row}><Text style={ui.body}>Unallocated</Text><Text style={ui.amount}>{money(preview.unallocatedMinor)}</Text></View>
              ) : null}
            </Card>
          ) : null}
          {notice ? <Notice message={notice.text} error={notice.error} /> : null}
          <Button title={busy ? "Saving…" : `Save ${movement[type].label.toLowerCase()}`} onPress={() => void submit()} disabled={busy} />
        </>
      )}
    </LedgerScreen>
  );
}

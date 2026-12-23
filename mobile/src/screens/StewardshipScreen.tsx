import { useState } from "react";
import { CHRISTIAN_STEWARDSHIP_PRESET, formatMinorUnits } from "@sika/core";
import { Text, View } from "react-native";
import { Button, Card, Choice, Field, Header, LedgerScreen, Notice, Pill, ui } from "../components/LedgerUI";
import { useFinance } from "../context/FinanceContext";
import { localDateKey } from "../date";
import { editBucketRates, formError, parseAmount, validDate } from "../finance-form";
import type { BucketReserveSummary } from "../storage/types";
import { colors } from "../theme";

const givingBucket = ({ bucket }: BucketReserveSummary) => bucket.isGivingReserve || bucket.isTithe;

export function StewardshipScreen() {
  const { workspace, accounts, activePlan, reserves, applyStewardshipPreset, savePlan, fulfillReserve } = useFinance();
  const [rates, setRates] = useState<Record<string, string> | null>(null);
  const [giftBucketId, setGiftBucketId] = useState<string>();
  const [giftAmount, setGiftAmount] = useState("");
  const [giftAccount, setGiftAccount] = useState("");
  const [giftDate, setGiftDate] = useState(() => localDateKey());
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  if (!workspace) return null;
  const money = (amount: number) => formatMinorUnits(amount, workspace.currency);
  const activeReserves = reserves.filter(({ bucket }) => bucket.planId === activePlan?.id);
  const earlierReserves = reserves.filter((reserve) =>
    reserve.bucket.planId !== activePlan?.id && givingBucket(reserve) && reserve.remainingReserveMinor > 0,
  );

  async function perform(action: () => Promise<void>, message: string) {
    if (busy) return;
    setBusy(true);
    setNotice(undefined);
    try {
      await action();
      setNotice({ text: message });
    } catch (error) {
      setNotice({ text: formError(error), error: true });
    } finally {
      setBusy(false);
    }
  }

  function openGift(reserve: BucketReserveSummary) {
    setRates(null);
    setGiftBucketId(reserve.bucket.id);
    setGiftAmount("");
    setGiftDate(localDateKey());
    setGiftAccount(accounts[0]?.id ?? "");
    setNotice(undefined);
  }

  function bucketCard(reserve: BucketReserveSummary) {
    const { bucket, reservedMinor, fulfilledMinor, remainingReserveMinor } = reserve;
    return (
      <Card key={bucket.id}>
        <View style={ui.row}>
          <Text accessibilityRole="header" style={[ui.section, ui.fill]}>{bucket.name}</Text>
          <Pill text={`${bucket.basisPoints / 100}%`} />
        </View>
        <View style={ui.row}><Text style={ui.muted}>Total allocated</Text><Text style={ui.amount}>{money(reservedMinor)}</Text></View>
        <View style={ui.row}><Text style={ui.muted}>Fulfilled</Text><Text style={ui.amount}>{money(fulfilledMinor)}</Text></View>
        <View style={[ui.row, ui.divider]}>
          <Text style={ui.body}>{givingBucket(reserve) ? "Owed" : "Remaining allocation"}</Text>
          <Text style={[ui.amount, givingBucket(reserve) && { color: colors.obligation }]}>{money(remainingReserveMinor)}</Text>
        </View>
        {giftBucketId === bucket.id ? (
          <>
            <Text accessibilityRole="header" style={ui.section}>Record gift · {bucket.name}</Text>
            <Text style={ui.label}>Account</Text>
            <View style={ui.wrap}>
              {accounts.map(({ id, name }) => <Choice key={id} label={name} selected={giftAccount === id} onPress={() => setGiftAccount(id)} />)}
            </View>
            <Field label={`Gift amount (${workspace?.currency})`} value={giftAmount} onChangeText={setGiftAmount} keyboardType="decimal-pad" placeholder="0.00" editable={!busy} />
            <Field label="Gift date (YYYY-MM-DD)" value={giftDate} onChangeText={setGiftDate} maxLength={10} editable={!busy} />
            {notice ? <Notice message={notice.text} error={notice.error} /> : null}
            <Button title="Record gift" disabled={busy} onPress={() => void perform(async () => {
              if (!giftAccount) throw new Error("Choose an account for this gift.");
              if (!validDate(giftDate)) throw new Error("Enter a valid date in YYYY-MM-DD format.");
              await fulfillReserve({ bucketId: bucket.id, accountId: giftAccount, amountMinor: parseAmount(giftAmount), date: giftDate });
              setGiftBucketId(undefined);
            }, "Gift recorded and reserve updated.")} />
            <Button title="Cancel gift" onPress={() => { setGiftBucketId(undefined); setNotice(undefined); }} disabled={busy} secondary />
          </>
        ) : givingBucket(reserve) ? (
          <Button title="Record Gift / Fulfill Reserve" onPress={() => openGift(reserve)} disabled={busy || remainingReserveMinor === 0} secondary />
        ) : null}
      </Card>
    );
  }

  return (
    <LedgerScreen>
      <Header eyebrow="SIKA / SET ASIDE" title="Stewardship" description="Set a purpose for eligible income as you record it, and track what you owe for tithe and giving." />
      {!activePlan ? (
        <Card>
          <Text accessibilityRole="header" style={ui.section}>Christian Stewardship Preset</Text>
          <Text style={ui.muted}>Apply these allocations to new eligible income.</Text>
          {CHRISTIAN_STEWARDSHIP_PRESET.buckets.map(({ key, name, basisPoints }) => (
            <View key={key} style={ui.row}><Text style={ui.body}>{name}</Text><Text style={ui.amount}>{basisPoints / 100}%</Text></View>
          ))}
          <Button title="Apply Christian Stewardship Preset" disabled={busy} onPress={() => void perform(applyStewardshipPreset, "Stewardship preset applied.")} />
        </Card>
      ) : (
        <>
          <Card>
            <Text accessibilityRole="header" style={ui.section}>{activePlan.name}</Text>
            <Text style={ui.muted}>Effective {activePlan.effectiveDate} · {activePlan.incomeBasis === "gross" ? "Gross" : "Net"} income</Text>
            {rates ? (
              <>
                <Text style={ui.muted}>Rates can total up to 100%. Changes apply to new entries from today and leave existing allocations in place.</Text>
                {activePlan.buckets.map((bucket) => (
                  <Field key={bucket.id} label={`${bucket.name} (%)`} value={rates[bucket.id] ?? ""}
                    onChangeText={(value) => setRates((draft) => draft && { ...draft, [bucket.id]: value })}
                    keyboardType="decimal-pad" editable={!busy} />
                ))}
                <Button title="Save percentages" disabled={busy} onPress={() => void perform(async () => {
                  await savePlan(editBucketRates(activePlan, rates, localDateKey()));
                  setRates(null);
                }, "New percentages saved.")} />
                <Button title="Cancel editing" onPress={() => { setRates(null); setNotice(undefined); }} disabled={busy} secondary />
              </>
            ) : (
              <Button title="Edit bucket percentages" disabled={busy} onPress={() => {
                setGiftBucketId(undefined);
                setRates(Object.fromEntries(activePlan.buckets.map((bucket) => [bucket.id, String(bucket.basisPoints / 100)])));
                setNotice(undefined);
              }} secondary />
            )}
          </Card>
        </>
      )}
      {notice && !giftBucketId ? <Notice message={notice.text} error={notice.error} /> : null}
      {activeReserves.map(bucketCard)}
      {earlierReserves.length > 0 ? <Text accessibilityRole="header" style={ui.section}>Outstanding from earlier plans</Text> : null}
      {earlierReserves.map(bucketCard)}
    </LedgerScreen>
  );
}

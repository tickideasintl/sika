import { useState } from "react";
import { Alert, Text } from "react-native";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system";
import * as Sharing from "expo-sharing";
import { MAX_ENCRYPTED_BACKUP_JSON_LENGTH } from "../backup/encrypted-backup";
import { Button, Card, Field, Header, LedgerScreen, Notice, ui } from "../components/LedgerUI";
import { useFinance } from "../context/FinanceContext";
import { formError } from "../finance-form";

const extension = ".sika-backup.json";

export function BackupScreen() {
  const { exportEncryptedBackup, restoreEncryptedBackup } = useFinance();
  const [passphrase, setPassphrase] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [restorePassphrase, setRestorePassphrase] = useState("");
  const [file, setFile] = useState<DocumentPicker.DocumentPickerAsset>();
  const [busy, setBusy] = useState<"export" | "restore" | "pick" | null>(null);
  const [exportNotice, setExportNotice] = useState<{ text: string; error?: boolean }>();
  const [restoreNotice, setRestoreNotice] = useState<{ text: string; error?: boolean }>();

  async function exportFile() {
    if (busy) return;
    setExportNotice(undefined);
    setBusy("export");
    try {
      if (!passphrase.trim()) throw new Error("Enter a backup passphrase.");
      if (passphrase !== confirmation) throw new Error("The passphrases don’t match.");
      if (!FileSystem.cacheDirectory || !await Sharing.isAvailableAsync()) {
        throw new Error("File sharing isn’t available on this device.");
      }
      const json = await exportEncryptedBackup(passphrase);
      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      const uri = `${FileSystem.cacheDirectory}sika-${timestamp}${extension}`;
      await FileSystem.writeAsStringAsync(uri, json, { encoding: FileSystem.EncodingType.UTF8 });
      await Sharing.shareAsync(uri, {
        mimeType: "application/json",
        UTI: "public.json",
        dialogTitle: "Save or share your Sika backup",
      });
      setPassphrase("");
      setConfirmation("");
      setExportNotice({ text: "Encrypted backup created. If you closed the share sheet without saving, export it again." });
    } catch (error) {
      setExportNotice({ text: formError(error), error: true });
    } finally {
      setBusy(null);
    }
  }

  async function pickFile() {
    if (busy) return;
    setBusy("pick");
    setRestoreNotice(undefined);
    try {
      const choice = await DocumentPicker.getDocumentAsync({ type: "*/*", copyToCacheDirectory: true, multiple: false });
      if (choice.canceled) return;
      setFile(undefined);
      setRestorePassphrase("");
      const selected = choice.assets[0];
      if (!selected?.name.toLowerCase().endsWith(extension)) throw new Error(`Choose a file ending in ${extension}.`);
      if ((selected.size ?? 0) > MAX_ENCRYPTED_BACKUP_JSON_LENGTH) throw new Error("The backup file is too large.");
      setFile(selected);
    } catch (error) {
      setRestoreNotice({ text: formError(error), error: true });
    } finally {
      setBusy(null);
    }
  }

  async function restoreFile(selected: DocumentPicker.DocumentPickerAsset) {
    if (busy) return;
    setBusy("restore");
    setRestoreNotice(undefined);
    try {
      const info = await FileSystem.getInfoAsync(selected.uri);
      if (!info.exists || info.isDirectory) throw new Error("This backup file couldn’t be opened.");
      if (info.size > MAX_ENCRYPTED_BACKUP_JSON_LENGTH) throw new Error("The backup file is too large.");
      const envelope = await FileSystem.readAsStringAsync(selected.uri, { encoding: FileSystem.EncodingType.UTF8 });
      await restoreEncryptedBackup(envelope, restorePassphrase);
      setFile(undefined);
      setRestorePassphrase("");
      setRestoreNotice({ text: "Backup restored. Switch between local workspaces from Overview." });
    } catch (error) {
      setRestoreNotice({ text: formError(error), error: true });
    } finally {
      setBusy(null);
    }
  }

  function confirmRestore() {
    if (!file || busy) return;
    if (!restorePassphrase.trim()) {
      setRestoreNotice({ text: "Enter the passphrase used to create this backup.", error: true });
      return;
    }
    Alert.alert("Restore this workspace?", "If this workspace already exists on this device, its data will be replaced. Other workspaces won’t change.", [
      { text: "Cancel", style: "cancel" },
      { text: "Restore", style: "destructive", onPress: () => void restoreFile(file) },
    ], { cancelable: true });
  }

  return (
    <LedgerScreen>
      <Header eyebrow="SIKA / KEEP A COPY" title="Backup" description="Save an encrypted copy of your local ledger or restore one on this device." />
      <Card>
        <Text accessibilityRole="header" style={ui.section}>Encrypted Local Backup Export</Text>
        <Text style={ui.muted}>Choose a strong passphrase. You’ll need it to restore the backup, and Sika can’t recover it for you.</Text>
        <Field label="Backup passphrase" secureTextEntry value={passphrase} onChangeText={setPassphrase}
          autoCapitalize="none" autoCorrect={false} editable={!busy} />
        <Field label="Confirm passphrase" secureTextEntry value={confirmation} onChangeText={setConfirmation}
          autoCapitalize="none" autoCorrect={false} editable={!busy} />
        <Button title={busy === "export" ? "Encrypting…" : "Export Encrypted Backup"} onPress={() => void exportFile()} disabled={Boolean(busy)} />
        {exportNotice ? <Notice message={exportNotice.text} error={exportNotice.error} /> : null}
      </Card>
      <Card>
        <Text accessibilityRole="header" style={ui.section}>Encrypted Local Backup Restore</Text>
        <Text style={ui.muted}>Pick a .sika-backup.json file and enter its passphrase. Nothing changes unless the backup is unlocked and validated.</Text>
        <Button title={busy === "pick" ? "Opening files…" : file ? "Choose a different backup" : "Choose Backup File"}
          onPress={() => void pickFile()} disabled={Boolean(busy)} secondary />
        {file ? (
          <>
            <Text style={ui.body}>{file.name}</Text>
            <Field label="Backup file passphrase" secureTextEntry value={restorePassphrase} onChangeText={setRestorePassphrase}
              autoCapitalize="none" autoCorrect={false} editable={!busy} />
            <Button title={busy === "restore" ? "Restoring…" : "Restore Encrypted Backup"} onPress={confirmRestore} disabled={Boolean(busy)} />
          </>
        ) : null}
        {restoreNotice ? <Notice message={restoreNotice.text} error={restoreNotice.error} /> : null}
      </Card>
    </LedgerScreen>
  );
}

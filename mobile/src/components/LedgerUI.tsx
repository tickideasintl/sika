import type { ReactNode } from "react";
import {
  Pressable, ScrollView, StyleSheet, Text, TextInput, View, type TextInputProps,
} from "react-native";
import { colors } from "../theme";

export const ui = StyleSheet.create({
  body: { fontSize: 15, lineHeight: 22, color: colors.ink },
  muted: { fontSize: 14, lineHeight: 21, color: colors.muted },
  title: { fontSize: 30, fontWeight: "700", letterSpacing: -0.9, color: colors.ink },
  section: { fontSize: 20, fontWeight: "700", letterSpacing: -0.3, color: colors.ink },
  label: { fontSize: 13, fontWeight: "600", color: colors.ink },
  amount: { fontSize: 17, fontWeight: "700", color: colors.ink, fontVariant: ["tabular-nums"] },
  row: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  fill: { flex: 1, minWidth: 0 },
  stack: { gap: 8 },
  divider: { borderTopColor: colors.line, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12 },
});

export function LedgerScreen({ children }: { children: ReactNode }) {
  return (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
      {children}
    </ScrollView>
  );
}

export function Header({ eyebrow, title, description }: { eyebrow: string; title: string; description?: string }) {
  return (
    <View style={styles.header}>
      <Text style={styles.eyebrow}>{eyebrow}</Text>
      <Text accessibilityRole="header" style={ui.title}>{title}</Text>
      {description ? <Text style={ui.muted}>{description}</Text> : null}
    </View>
  );
}

export function Card({ children }: { children: ReactNode }) {
  return <View style={styles.card}>{children}</View>;
}

export function Button({ title, onPress, disabled, secondary }: {
  title: string; onPress: () => void; disabled?: boolean; secondary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [styles.button, secondary && styles.secondary, (pressed || disabled) && styles.dimmed]}
    >
      <Text style={[styles.buttonText, secondary && styles.secondaryText]}>{title}</Text>
    </Pressable>
  );
}

export function Field({ label, ...input }: TextInputProps & { label: string }) {
  return (
    <View style={styles.field}>
      <Text style={ui.label}>{label}</Text>
      <TextInput accessibilityLabel={label} placeholderTextColor={colors.muted} {...input} style={[styles.input, input.style]} />
    </View>
  );
}

export function Choice({ label, selected, onPress, ink = colors.brand, surface = colors.brandSurface }: {
  label: string; selected: boolean; onPress: () => void; ink?: string; surface?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress}
      style={[styles.choice, selected && { borderColor: ink, backgroundColor: surface }]}
    >
      <Text style={[styles.choiceText, selected && { color: ink }]}>{label}</Text>
    </Pressable>
  );
}

export function Pill({ text, ink = colors.brand, surface = colors.brandSurface }: {
  text: string; ink?: string; surface?: string;
}) {
  return <Text style={[styles.pill, { color: ink, backgroundColor: surface }]}>{text}</Text>;
}

export function Notice({ message, error = false }: { message: string; error?: boolean }) {
  return (
    <Text
      accessibilityRole={error ? "alert" : undefined}
      accessibilityLiveRegion="polite"
      style={[styles.notice, error && styles.noticeError]}
    >
      {message}
    </Text>
  );
}

const styles = StyleSheet.create({
  content: { width: "100%", maxWidth: 620, alignSelf: "center", padding: 20, gap: 16, paddingBottom: 28 },
  header: { gap: 5, paddingTop: 5, paddingBottom: 4 },
  eyebrow: { fontSize: 12, fontWeight: "700", letterSpacing: 1.6, color: colors.brand },
  card: { gap: 12, padding: 16, borderRadius: 18, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.line },
  button: { minHeight: 48, borderRadius: 11, paddingVertical: 12, paddingHorizontal: 14, alignItems: "center", justifyContent: "center", backgroundColor: colors.ink, borderWidth: 1, borderColor: colors.ink },
  secondary: { backgroundColor: colors.card, borderColor: colors.inputBorder },
  dimmed: { opacity: 0.6 },
  buttonText: { color: colors.card, fontSize: 14, fontWeight: "700", textAlign: "center" },
  secondaryText: { color: colors.ink },
  field: { gap: 6 },
  input: { minHeight: 48, borderRadius: 11, borderWidth: 1, borderColor: colors.inputBorder, paddingHorizontal: 12, paddingVertical: 10, backgroundColor: colors.paper, color: colors.ink, fontSize: 16 },
  choice: { minHeight: 44, borderWidth: 1, borderRadius: 11, borderColor: colors.inputBorder, paddingVertical: 9, paddingHorizontal: 12, justifyContent: "center" },
  choiceText: { color: colors.ink, fontSize: 14, fontWeight: "600" },
  pill: { alignSelf: "flex-start", overflow: "hidden", borderRadius: 999, paddingVertical: 5, paddingHorizontal: 9, fontSize: 12, fontWeight: "700" },
  notice: { borderRadius: 10, padding: 12, backgroundColor: colors.brandSurface, color: colors.brand, fontSize: 14, lineHeight: 20 },
  noticeError: { backgroundColor: colors.errorSurface, color: colors.error },
});

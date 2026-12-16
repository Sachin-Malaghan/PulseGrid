import type { ReactNode } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View, useColorScheme, type TextInputProps } from 'react-native';

export function useColors() {
  return useColorScheme() === 'dark'
    ? { bg: '#111317', panel: '#1a1d23', text: '#e9ebef', muted: '#a0a7b4', line: '#2e323b', accent: '#4a74e0', bad: '#f2837b' }
    : { bg: '#ffffff', panel: '#f6f7f9', text: '#15181e', muted: '#5b6270', line: '#dfe2e8', accent: '#2a5bd7', bad: '#b3261e' };
}

export function Screen({ children, loading, reload, scroll = true }: { children: ReactNode; loading?: boolean; reload?: () => void; scroll?: boolean }) {
  const c = useColors();
  return (
    <ScrollView style={{ backgroundColor: c.bg }} contentContainerStyle={s.screen} keyboardShouldPersistTaps="handled" scrollEnabled={scroll}
      refreshControl={reload ? <RefreshControl refreshing={!!loading} onRefresh={reload} /> : undefined}>
      {children}
    </ScrollView>
  );
}

export function T({ children, muted, bad, title }: { children: ReactNode; muted?: boolean; bad?: boolean; title?: boolean }) {
  const c = useColors();
  return <Text style={[{ color: bad ? c.bad : muted ? c.muted : c.text, fontSize: title ? 20 : muted ? 13 : 16 }, title && s.title]}>{children}</Text>;
}

export function Button({ label, onPress, quiet, disabled }: { label: string; onPress: () => void; quiet?: boolean; disabled?: boolean }) {
  const c = useColors();
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      style={[s.button, { borderColor: quiet ? c.line : c.accent, backgroundColor: quiet ? 'transparent' : c.accent, opacity: disabled ? 0.5 : 1 }]}>
      <Text style={{ color: quiet ? c.text : '#fff', fontSize: 15 }}>{label}</Text>
    </Pressable>
  );
}

export function Card({ children }: { children: ReactNode }) {
  const c = useColors();
  return <View style={[s.card, { borderColor: c.line, backgroundColor: c.panel }]}>{children}</View>;
}

export const Row = ({ children }: { children: ReactNode }) => <View style={s.row}>{children}</View>;

export function Input(props: TextInputProps) {
  const c = useColors();
  return <TextInput placeholderTextColor={c.muted} {...props} style={[s.input, { borderColor: c.line, color: c.text }, props.multiline && s.multiline]} />;
}

const s = StyleSheet.create({
  screen: { padding: 16, gap: 12, flexGrow: 1 },
  title: { fontWeight: '600' },
  button: { borderWidth: 1, borderRadius: 8, paddingVertical: 10, paddingHorizontal: 14, alignItems: 'center' },
  card: { borderWidth: 1, borderRadius: 10, padding: 12, gap: 8 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, alignItems: 'center' },
  input: { borderWidth: 1, borderRadius: 8, padding: 10, fontSize: 16 },
  multiline: { minHeight: 130, textAlignVertical: 'top' },
});

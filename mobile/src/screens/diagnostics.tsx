/** Runs the on-device trust-stack probe and shows the results. */
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { runProbe, type CheckResult } from '../probe';
import { Body, Screen, useTheme } from '../ui';

export function DiagnosticsScreen({ onBack }: { onBack: () => void }) {
  const t = useTheme();
  const [results, setResults] = useState<CheckResult[] | null>(null);
  useEffect(() => { runProbe().then(setResults); }, []);
  const passed = results?.filter((r) => r.ok).length ?? 0;
  return (
    <Screen title="Diagnostics" onBack={onBack}>
      <Body>{results ? `${passed}/${results.length} checks passed` : 'Running…'}</Body>
      {results?.map((r) => (
        <View key={r.name} style={{ flexDirection: 'row', marginBottom: 10 }}>
          <Text style={{ width: 44, fontSize: 14, fontWeight: '700', textAlign: 'center', paddingVertical: 2, borderRadius: 4, overflow: 'hidden', marginRight: 8, color: '#fff', backgroundColor: r.ok ? '#1a7f37' : '#cf222e' }}>
            {r.ok ? 'PASS' : 'FAIL'}
          </Text>
          <View style={{ flex: 1 }}>
            <Text style={{ color: t.fg, fontSize: 14, fontWeight: '600' }}>{r.name} <Text style={{ color: t.muted, fontWeight: '400' }}>{r.ms} ms</Text></Text>
            <Text style={{ color: t.muted, fontSize: 14 }}>{r.detail}</Text>
          </View>
        </View>
      ))}
    </Screen>
  );
}

import { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { runProbe, type CheckResult } from './src/probe';

export default function App() {
  const [results, setResults] = useState<CheckResult[] | null>(null);

  useEffect(() => {
    runProbe().then(setResults);
  }, []);

  const passed = results?.filter((r) => r.ok).length ?? 0;

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.title}>CoActOS · Phase 1 device probe</Text>
      <Text style={styles.summary} testID="summary">
        {results ? `${passed}/${results.length} checks passed` : 'Running…'}
      </Text>
      {results?.map((r) => (
        <View key={r.name} style={styles.row}>
          <Text style={[styles.badge, r.ok ? styles.pass : styles.fail]}>{r.ok ? 'PASS' : 'FAIL'}</Text>
          <View style={styles.body}>
            <Text style={styles.name}>{r.name} <Text style={styles.ms}>{r.ms} ms</Text></Text>
            <Text style={styles.detail}>{r.detail}</Text>
          </View>
        </View>
      ))}
      <StatusBar style="auto" />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { paddingTop: 64, paddingHorizontal: 16, paddingBottom: 32, backgroundColor: '#fff' },
  title: { fontSize: 18, fontWeight: '700', marginBottom: 4 },
  summary: { fontSize: 15, marginBottom: 16, color: '#333' },
  row: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 10 },
  badge: { width: 44, fontSize: 11, fontWeight: '700', textAlign: 'center', paddingVertical: 2, borderRadius: 4, overflow: 'hidden', marginRight: 8, color: '#fff' },
  pass: { backgroundColor: '#1a7f37' },
  fail: { backgroundColor: '#cf222e' },
  body: { flex: 1 },
  name: { fontSize: 13, fontWeight: '600' },
  ms: { fontWeight: '400', color: '#888' },
  detail: { fontSize: 12, color: '#555' },
});

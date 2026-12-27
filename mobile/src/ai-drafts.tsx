/**
 * Guided drafting with the AI assistant: a form offers "Draft it with the
 * assistant" (when the instance has AI set up), the chat screen interviews the
 * person, and its result comes back to the form to review before saving.
 */
import { useCallback, useEffect, useState } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import type { AiConversationKind } from '@coactos/client-core';
import { useOrg } from './org-context';
import { orgParam } from './session';
import { Button, Card, useTheme } from './ui';
import { Text } from 'react-native';

const pending = new Map<AiConversationKind, Record<string, any>>();

/** Called by the chat screen when the person accepts the draft. */
export function handDraft(kind: AiConversationKind, output: Record<string, any>) {
  pending.set(kind, output);
}

/** A form picks up a finished draft when it comes back into view. */
export function useDraft(kind: AiConversationKind, apply: (output: Record<string, any>) => void) {
  useFocusEffect(useCallback(() => {
    const o = pending.get(kind);
    if (o) {
      pending.delete(kind);
      apply(o);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]));
}

export function useAiEnabled(): boolean {
  const { session } = useOrg();
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    if (!session) return;
    let live = true;
    void session.token().then((tok) => session.api.aiStatus(tok)).then((r) => { if (live) setEnabled(r.enabled); }).catch(() => {});
    return () => { live = false; };
  }, [session]);
  return enabled;
}

const PITCH: Record<AiConversationKind, string> = {
  purpose: 'Not sure how to put it? The assistant can help you find the words, one question at a time.',
  role: 'The assistant can help you think the role through, one question at a time, and fill in this form.',
  agreement: 'The assistant can ask you a few questions and write a first draft of the agreement.',
  project: 'The assistant can help you plan the project (goals, timeline, the roles it needs and the first tasks) and fill in this form.',
  general: 'The assistant can answer questions about using CoActOS.',
};

/** "Draft it with the assistant" — shown only when AI is set up on the instance. */
export function DraftWithAssistant({ kind, context }: { kind: AiConversationKind; context: Record<string, string | undefined> }) {
  const t = useTheme();
  const router = useRouter();
  const { session } = useOrg();
  const enabled = useAiEnabled();
  if (!enabled || !session) return null;
  const q = new URLSearchParams({ kind });
  for (const [k, v] of Object.entries(context)) if (v) q.set(k, v);
  return (
    <Card>
      <Text style={{ color: t.muted, fontSize: 14 }}>{PITCH[kind]}</Text>
      <Button label="Draft it with the assistant" kind="link" onPress={() => router.push(`/org/${orgParam(session.instance)}/ai-draft?${q}` as never)} />
    </Card>
  );
}

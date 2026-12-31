import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Bot, Loader2, Send, Trash2 } from 'lucide-react';
import { brandStyle, plainErrorMessage } from '../ui';
import type { SiteBrandingSettings } from '../types';

interface Step {
  tool: string;
  ok: boolean;
  error?: string;
  proposalId?: string;
}
interface Turn {
  role: 'user' | 'assistant';
  content: string;
  steps?: Step[];
  proposals?: Array<{ id: string; tool: string; target: string }>;
  error?: boolean;
}

/** Messages sent back as history (the server accepts at most 40). */
const HISTORY = 20;

export function AiAssistantView({ settings, onNavigate }: { settings: SiteBrandingSettings; onNavigate: (path: string) => void }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [turns, busy]);

  const ask = async (e?: FormEvent) => {
    e?.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    const next: Turn[] = [...turns, { role: 'user', content: text }];
    setTurns(next);
    setDraft('');
    setBusy(true);
    try {
      const messages = next.filter((t) => !t.error).slice(-HISTORY).map((t) => ({ role: t.role, content: t.content }));
      const res = await fetch('/api/v1/ai/assistant/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages }),
      });
      const json = (await res.json()) as { success: boolean; data?: { answer: string; steps: Step[]; proposals: Turn['proposals'] }; error?: { message: string } };
      if (!res.ok || !json.success || !json.data) throw new Error(json.error?.message ?? 'The assistant did not answer.');
      setTurns((t) => [...t, { role: 'assistant', content: json.data!.answer, steps: json.data!.steps, proposals: json.data!.proposals }]);
    } catch (err) {
      setTurns((t) => [...t, { role: 'assistant', content: plainErrorMessage(err, 'The assistant did not answer.'), error: true }]);
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void ask();
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-100 flex items-center gap-2">
            <Bot className="w-6 h-6 text-blue-400" aria-hidden="true" /> AI Assistant
          </h1>
          <p className="text-sm text-slate-400 mt-1">
            Ask about this site or ask for changes. The assistant works with your permissions and the AI policy; changes become proposals you approve in AI Proposals.
          </p>
        </div>
        {turns.length > 0 && (
          <button type="button" onClick={() => setTurns([])} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-sm text-slate-300 border border-slate-700 hover:bg-slate-800">
            <Trash2 className="w-4 h-4" aria-hidden="true" /> New chat
          </button>
        )}
      </div>

      <div className="rounded-3xl glass p-6 space-y-4 min-h-[16rem]" role="log" aria-live="polite" aria-label="Conversation">
        {turns.length === 0 && !busy && <p className="text-sm text-slate-400">No messages yet. Try “Which pages have no SEO description?”</p>}
        {turns.map((t, i) => (
          <div key={i} className={t.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
            <div
              className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm whitespace-pre-wrap break-words ${
                t.role === 'user' ? 'bg-slate-800 text-slate-100' : t.error ? 'border border-red-500/40 bg-red-500/10 text-red-300' : 'border border-slate-700 text-slate-200'
              }`}
            >
              <span className="sr-only">{t.role === 'user' ? 'You: ' : 'Assistant: '}</span>
              {t.content}
              {t.proposals && t.proposals.length > 0 && (
                <ul className="mt-2 space-y-1">
                  {t.proposals.map((p) => (
                    <li key={p.id}>
                      <a
                        href="/admin/ai/proposals"
                        onClick={(e) => {
                          e.preventDefault();
                          onNavigate('/admin/ai/proposals');
                        }}
                        className="text-blue-300 underline"
                      >
                        Review proposal: {p.tool} → {p.target}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
              {t.steps && t.steps.length > 0 && (
                <details className="mt-2 text-xs text-slate-400">
                  <summary className="cursor-pointer">Tools used ({t.steps.length})</summary>
                  <ul className="mt-1 space-y-0.5">
                    {t.steps.map((s, j) => (
                      <li key={j} className="font-mono">
                        {s.tool}: {s.ok ? (s.proposalId ? 'proposal created' : 'ok') : `refused (${s.error ?? 'error'})`}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          </div>
        ))}
        {busy && (
          <p className="text-sm text-slate-400 flex items-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Thinking…
          </p>
        )}
        <div ref={endRef} />
      </div>

      <form onSubmit={(e) => void ask(e)} className="rounded-3xl glass p-4 flex items-end gap-3">
        <div className="flex-1">
          <label htmlFor="assistant-input" className="sr-only">Message to the assistant</label>
          <textarea
            id="assistant-input"
            ref={inputRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            rows={2}
            maxLength={8000}
            placeholder="Ask the assistant (Enter to send, Shift+Enter for a new line)"
            className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-700 text-slate-100 text-sm"
          />
        </div>
        <button
          type="submit"
          disabled={busy || !draft.trim()}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded text-sm font-semibold text-white disabled:opacity-50"
          style={brandStyle(settings.adminColor)}
        >
          {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> : <Send className="w-4 h-4" aria-hidden="true" />} Send
        </button>
      </form>
    </div>
  );
}

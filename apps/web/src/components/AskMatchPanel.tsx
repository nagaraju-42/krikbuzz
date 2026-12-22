import { useState, type FormEvent } from 'react';
import { Bot, Database, Send } from 'lucide-react';
import { api, ApiError } from '../lib/api';

interface Props {
  matchId: string;
}

interface QaItem {
  id: string;
  question: string;
  answer: string;
}

const STARTER_PROMPTS = [
  'Who is the top scorer?',
  'Who is the best bowler so far?',
  'How many sixes have been hit?',
  'What is the current score and run rate?',
  'What is the weather in Mumbai?',
];

export function AskMatchPanel({ matchId }: Props) {
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<QaItem[]>([]);

  const submitQuestion = async (rawQuestion: string) => {
    const clean = rawQuestion.trim();
    if (!clean || asking) return;
    setAsking(true);
    setError(null);
    try {
      const { answer } = await api.askMatch(matchId, clean);
      setItems((prev) => [{ id: String(Date.now()), question: clean, answer }, ...prev]);
      setQuestion('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to ask the match');
    } finally {
      setAsking(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submitQuestion(question);
  };

  return (
    <div className="relief-card space-y-3.5 rounded-2xl p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-700">
            <Bot className="h-4 w-4" aria-hidden="true" />
          </div>
          <div>
            <h3 className="text-sm font-extrabold text-slate-900">Ask the Match</h3>
            <p className="text-[11px] font-medium text-slate-500">Answers backed strictly by stored deliveries</p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[10px] font-bold text-emerald-800">
          <Database className="h-3 w-3" /> DB-Grounded
        </span>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {STARTER_PROMPTS.map((q) => (
          <button
            key={q}
            type="button"
            disabled={asking}
            onClick={() => void submitQuestion(q)}
            className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:border-emerald-400 hover:bg-emerald-50 hover:text-emerald-800 transition"
          >
            {q}
          </button>
        ))}
      </div>

      <form onSubmit={handleSubmit} className="flex gap-2">
        <label htmlFor="ask-input" className="sr-only">
          Ask a question about this match
        </label>
        <input
          id="ask-input"
          type="text"
          maxLength={300}
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="Ask about scores, batters, bowlers, sixes..."
          className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-900 placeholder-slate-400 focus:bg-white focus:border-emerald-500 focus:outline-none"
        />
        <button
          type="submit"
          disabled={asking || question.trim().length < 2}
          aria-label="Submit match question"
          className="inline-flex items-center gap-1 rounded-xl bg-slate-900 px-3.5 py-2 text-xs font-bold text-white shadow-xs hover:bg-emerald-700 disabled:opacity-50 transition active:scale-95"
        >
          <Send className="h-3.5 w-3.5" />
          {asking ? '...' : 'Ask'}
        </button>
      </form>

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {error}
        </div>
      )}

      <div className="space-y-2.5 max-h-72 overflow-y-auto">
        {items.length === 0 ? (
          <p className="text-xs text-slate-400 py-4 text-center">
            Tap a question above or ask anything about this match.
          </p>
        ) : (
          items.map((item) => (
            <div key={item.id} className="animate-ball-enter rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-1">
              <p className="text-xs font-bold text-emerald-800">Q: {item.question}</p>
              <p className="text-xs text-slate-800 leading-relaxed">{item.answer}</p>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

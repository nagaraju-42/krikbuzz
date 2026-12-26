import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MessageSquare, Send } from 'lucide-react';
import type { ChatMessage, PublicUser } from '@krikbuzz/shared';
import { api, ApiError } from '../lib/api';

interface Props {
  matchId: string;
  messages: ChatMessage[];
  token: string | null;
  user: PublicUser | null;
  onRequireAuth: () => void;
}

const QUICK_CHEERS = ['What a shot!', 'Need a wicket!', 'SIX incoming!'];

export function FanChatPanel({ matchId, messages, token, user, onRequireAuth }: Props) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const postChat = async (rawText: string, clearInput = false) => {
    if (!token || !user) {
      onRequireAuth();
      return;
    }
    const clean = rawText.trim();
    if (!clean || sending) return;

    setSending(true);
    setError(null);
    try {
      await api.sendChat(matchId, token, clean);
      if (clearInput) setText('');
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 422) {
          setError(`Blocked by AI moderation: ${err.message}`);
        } else if (err.status === 429) {
          setError(`Slow down! ${err.message}`);
        } else {
          setError(err.message);
        }
      } else {
        setError('Could not send message');
      }
    } finally {
      setSending(false);
    }
  };

  const handleSend = (e: FormEvent) => {
    e.preventDefault();
    void postChat(text, true);
  };

  return (
    <div className="relief-card flex flex-col rounded-2xl overflow-hidden h-[460px]">
      <div className="border-b border-slate-100 bg-slate-50/70 px-4 py-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-emerald-600" aria-hidden="true" />
          <h3 className="text-sm font-extrabold text-slate-900">Stadium Fan Box</h3>
        </div>
        <span className="text-[11px] font-semibold text-slate-500">AI-moderated · 5 / 10s</span>
      </div>

      <div className="flex-1 overflow-y-auto p-3.5 space-y-2.5 bg-slate-50/30" aria-live="polite">
        {messages.length === 0 ? (
          <p className="text-center text-xs text-slate-400 mt-14">
            Dugout chat is quiet — drop the first cheer!
          </p>
        ) : (
          messages.map((m) => {
            const isOwn = m.userId === user?.id;
            return (
              <div
                key={m.id}
                className={`rounded-2xl px-3.5 py-2.5 text-xs shadow-2xs ${
                  isOwn
                    ? 'bg-emerald-600 text-white ml-8'
                    : 'bg-white border border-slate-200/80 text-slate-800 mr-8'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-0.5">
                  <span className={`font-bold ${isOwn ? 'text-emerald-100' : 'text-emerald-700'}`}>
                    {m.userName}
                  </span>
                  <span className={`font-mono-num text-[10px] ${isOwn ? 'text-emerald-100/80' : 'text-slate-400'}`}>
                    {new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                <p className="break-words leading-relaxed">{m.text}</p>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>

      {error && (
        <div
          role="alert"
          className="mx-3 mb-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700"
        >
          {error}
        </div>
      )}

      {user ? (
        <div className="border-t border-slate-100 bg-white">
          <div className="flex flex-wrap gap-1.5 px-3 pt-2.5">
            {QUICK_CHEERS.map((cheer) => (
              <button
                key={cheer}
                type="button"
                disabled={sending}
                onClick={() => void postChat(cheer)}
                className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] font-medium text-slate-600 hover:border-emerald-400 hover:bg-emerald-50 hover:text-emerald-800 disabled:opacity-50 transition"
              >
                {cheer}
              </button>
            ))}
          </div>
          <form onSubmit={handleSend} className="p-3 flex gap-2">
            <label htmlFor="chat-input" className="sr-only">
              Chat message
            </label>
            <input
              id="chat-input"
              type="text"
              maxLength={400}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Cheer for your team..."
              className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-900 placeholder-slate-400 focus:bg-white focus:border-emerald-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={sending || !text.trim()}
              aria-label="Send message"
              className="inline-flex items-center justify-center rounded-xl bg-emerald-600 px-3.5 py-2 text-white font-bold shadow-xs hover:bg-emerald-700 disabled:opacity-50 transition active:scale-95"
            >
              <Send className="h-4 w-4" />
            </button>
          </form>
        </div>
      ) : (
        <div className="border-t border-slate-100 p-3 bg-white">
          <button
            type="button"
            onClick={onRequireAuth}
            className="w-full rounded-xl bg-slate-900 py-2.5 text-xs font-bold text-white hover:bg-emerald-700 transition"
          >
            Sign in to join fan chat
          </button>
        </div>
      )}
    </div>
  );
}

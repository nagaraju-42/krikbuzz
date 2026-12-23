import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Bot, Database, Mic, MicOff, Send, Volume2, VolumeX } from 'lucide-react';
import { api, ApiError } from '../lib/api';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  0?: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionInstance;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

interface Props {
  matchId: string;
}

interface QaItem {
  id: string;
  question: string;
  answer: string;
  viaVoice?: boolean;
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

  const speechSupported = getSpeechRecognitionCtor() !== null;
  const ttsSupported = typeof window !== 'undefined' && 'speechSynthesis' in window;
  const [listening, setListening] = useState(false);
  const [speakReplies, setSpeakReplies] = useState(false);
  const [voiceHint, setVoiceHint] = useState<string | null>(null);

  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const transcriptRef = useRef('');
  const submittedFromVoiceRef = useRef(false);

  const speakText = (text: string) => {
    if (!ttsSupported) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'en-IN';
    utter.rate = 1.03;
    window.speechSynthesis.speak(utter);
  };

  useEffect(() => {
    return () => {
      recognitionRef.current?.abort();
      if (ttsSupported) {
        window.speechSynthesis.cancel();
      }
    };
  }, [ttsSupported]);

  const submitQuestion = async (rawQuestion: string, options?: { fromVoice?: boolean }) => {
    const clean = rawQuestion.trim();
    if (!clean || asking) return;
    const fromVoice = Boolean(options?.fromVoice);
    setAsking(true);
    setError(null);
    setVoiceHint(null);
    try {
      const { answer } = await api.askMatch(matchId, clean);
      setItems((prev) => [{ id: String(Date.now()), question: clean, answer, viaVoice: fromVoice }, ...prev]);
      setQuestion('');
      if (fromVoice || speakReplies) {
        speakText(answer);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to ask the match');
    } finally {
      setAsking(false);
    }
  };

  const toggleVoiceInput = () => {
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }

    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setVoiceHint('Voice recognition requires Chrome, Edge, or Safari.');
      return;
    }

    setError(null);
    setVoiceHint('Listening... speak your cricket question');
    transcriptRef.current = '';
    submittedFromVoiceRef.current = false;

    const rec = new Ctor();
    rec.lang = 'en-IN';
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onresult = (event) => {
      let combined = '';
      let hasFinal = false;
      for (let i = 0; i < event.results.length; i += 1) {
        const result = event.results[i];
        combined += result?.[0]?.transcript ?? '';
        if (result?.isFinal) hasFinal = true;
      }
      const trimmed = combined.trim();
      transcriptRef.current = trimmed;
      if (trimmed) setQuestion(trimmed);

      if (hasFinal && trimmed.length >= 2 && !submittedFromVoiceRef.current) {
        submittedFromVoiceRef.current = true;
        setListening(false);
        rec.stop();
        void submitQuestion(trimmed, { fromVoice: true });
      }
    };

    rec.onerror = (event) => {
      setListening(false);
      if (event.error === 'not-allowed') {
        setVoiceHint('Microphone permission denied — allow mic access or type below.');
      } else if (event.error === 'no-speech') {
        setVoiceHint('No speech detected — tap the mic and try again.');
      } else if (event.error !== 'aborted') {
        setVoiceHint(`Voice input stopped (${event.error}).`);
      }
    };

    rec.onend = () => {
      setListening(false);
      const pending = transcriptRef.current.trim();
      if (pending.length >= 2 && !submittedFromVoiceRef.current) {
        submittedFromVoiceRef.current = true;
        void submitQuestion(pending, { fromVoice: true });
      } else if (!submittedFromVoiceRef.current) {
        setVoiceHint((prev) => (prev === 'Listening... speak your cricket question' ? null : prev));
      }
    };

    recognitionRef.current = rec;
    setListening(true);
    try {
      rec.start();
    } catch {
      setListening(false);
      setVoiceHint('Could not start microphone in this browser.');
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
            <p className="text-[11px] font-medium text-slate-500">Type or speak — backed by stored deliveries</p>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          {ttsSupported && (
            <button
              type="button"
              onClick={() => {
                const next = !speakReplies;
                setSpeakReplies(next);
                if (!next) window.speechSynthesis.cancel();
              }}
              aria-pressed={speakReplies}
              title={speakReplies ? 'Mute spoken answers' : 'Read answers aloud'}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold transition ${
                speakReplies
                  ? 'border-emerald-300 bg-emerald-100 text-emerald-800'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              {speakReplies ? <Volume2 className="h-3 w-3" /> : <VolumeX className="h-3 w-3" />}
              <span className="hidden sm:inline">{speakReplies ? 'Voice On' : 'Speak'}</span>
            </button>
          )}
          <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[10px] font-bold text-emerald-800">
            <Database className="h-3 w-3" /> DB-Grounded
          </span>
        </div>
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
          placeholder={listening ? 'Listening for your voice...' : 'Ask about scores, batters, sixes...'}
          className="flex-1 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-900 placeholder-slate-400 focus:bg-white focus:border-emerald-500 focus:outline-none"
        />
        <button
          type="button"
          onClick={toggleVoiceInput}
          disabled={asking}
          aria-pressed={listening}
          aria-label={listening ? 'Stop listening' : 'Ask with voice microphone'}
          title={
            speechSupported
              ? listening
                ? 'Tap to stop listening'
                : 'Ask the match by voice'
              : 'Voice input requires Chrome, Edge, or Safari'
          }
          className={`inline-flex items-center justify-center rounded-xl border px-2.5 py-2 text-xs font-bold transition focus:outline-none focus:ring-2 focus:ring-emerald-500 ${
            listening
              ? 'animate-pulse border-rose-300 bg-rose-50 text-rose-700'
              : 'border-slate-200 bg-white text-slate-700 hover:border-emerald-300 hover:bg-emerald-50 hover:text-emerald-700'
          }`}
        >
          {listening ? <MicOff className="h-4 w-4" aria-hidden="true" /> : <Mic className="h-4 w-4" aria-hidden="true" />}
        </button>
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

      {voiceHint && (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] font-medium text-emerald-800">
          {voiceHint}
        </div>
      )}

      {error && (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {error}
        </div>
      )}

      <div className="space-y-2.5 max-h-72 overflow-y-auto">
        {items.length === 0 ? (
          <p className="text-xs text-slate-400 py-4 text-center">
            Tap a question above, type, or use the mic to ask anything about this match.
          </p>
        ) : (
          items.map((item) => (
            <div key={item.id} className="animate-ball-enter rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-bold text-emerald-800">
                  {item.viaVoice ? '🎙️ ' : ''}Q: {item.question}
                </p>
                {ttsSupported && (
                  <button
                    type="button"
                    onClick={() => speakText(item.answer)}
                    aria-label="Read this answer aloud"
                    className="rounded-lg p-1 text-slate-400 hover:bg-emerald-50 hover:text-emerald-700"
                  >
                    <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
              <p className="text-xs text-slate-800 leading-relaxed">{item.answer}</p>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export type LlmPriority = 'user' | 'background';

export interface LlmRequest {
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  timeoutMs?: number;
  priority?: LlmPriority;
}

export interface LlmProvider {
  readonly enabled: boolean;
  generateText(req: LlmRequest): Promise<string | null>;
}

/**
 * Lightweight Google Gemini AI Studio REST client with built-in RPM/RPD quota
 * protection so background ball commentary never starves Ask-the-Match or moderation.
 */
export class GeminiClient implements LlmProvider {
  private readonly minuteTimestamps: number[] = [];
  private dayKey = '';
  private dayCount = 0;
  private cooldownUntil = 0;

  constructor(
    private readonly apiKey: string,
    private readonly model = 'gemini-3.5-flash-lite',
    private readonly maxRpm = 24,
    private readonly maxRpd = 900
  ) {}

  get enabled(): boolean {
    return Boolean(this.apiKey);
  }

  private canSpendQuota(priority: LlmPriority): boolean {
    const now = Date.now();
    if (!this.apiKey || now < this.cooldownUntil) return false;

    const today = new Date(now).toISOString().slice(0, 10);
    if (this.dayKey !== today) {
      this.dayKey = today;
      this.dayCount = 0;
    }

    while (this.minuteTimestamps.length > 0 && this.minuteTimestamps[0] <= now - 60_000) {
      this.minuteTimestamps.shift();
    }

    // Reserve headroom on free tier so background commentary yields to user requests.
    const rpmCap = priority === 'background' ? Math.max(2, Math.floor(this.maxRpm / 3)) : this.maxRpm;
    const rpdCap = priority === 'background' ? Math.floor(this.maxRpd * 0.45) : this.maxRpd;

    if (this.minuteTimestamps.length >= rpmCap || this.dayCount >= rpdCap) {
      return false;
    }

    this.minuteTimestamps.push(now);
    this.dayCount += 1;
    return true;
  }

  async generateText(req: LlmRequest): Promise<string | null> {
    if (!this.canSpendQuota(req.priority ?? 'user')) {
      return null;
    }

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent`;

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': this.apiKey,
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: req.systemPrompt }],
          },
          contents: [
            {
              role: 'user',
              parts: [{ text: req.userPrompt }],
            },
          ],
          generationConfig: {
            temperature: req.temperature ?? 0.2,
            maxOutputTokens: req.maxTokens ?? 220,
            ...(req.jsonMode ? { responseMimeType: 'application/json' } : {}),
          },
        }),
        signal: AbortSignal.timeout(req.timeoutMs ?? 5000),
      });

      if (response.status === 429) {
        this.cooldownUntil = Date.now() + 60_000;
        return null;
      }

      if (!response.ok) {
        return null;
      }

      const data = (await response.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
      };
      const text = data.candidates?.[0]?.content?.parts
        ?.filter((p) => !p.thought)
        .map((p) => p.text ?? '')
        .join('')
        .trim();
      return text || null;
    } catch {
      return null;
    }
  }
}

export class NoopLlmProvider implements LlmProvider {
  public readonly enabled = false;
  async generateText(): Promise<string | null> {
    return null;
  }
}

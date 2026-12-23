import type { LlmProvider } from './geminiClient.js';

const BLOCKED_PATTERNS: RegExp[] = [
  /\b(kill\s+yourself|kys)\b/i,
  /\b(hate\s+you\s+all|die\s+in\s+hell|go\s+die)\b/i,
  /\b(f+u+c+k+\s+you|b+i+t+c+h+|a+s+s+h+o+l+e+|s+l+u+t+|w+h+o+r+e+|c+u+n+t+)\b/i,
  /\b(idiot|stupid\s+moron|loser\s+trash|scumbag)\b/i,
];

export interface ModerationResult {
  allowed: boolean;
  reason?: string;
}

/**
 * Checks whether a fan chat message is safe to post.
 * Runs a fast local blocklist first, then calls Gemini classification when configured.
 */
export async function moderateChatMessage(text: string, llm?: LlmProvider): Promise<ModerationResult> {
  const trimmed = text.trim();
  for (const pattern of BLOCKED_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { allowed: false, reason: 'Message blocked by chat moderation policy' };
    }
  }

  if (llm?.enabled) {
    const raw = await llm.generateText({
      priority: 'user',
      temperature: 0,
      maxTokens: 100,
      jsonMode: true,
      timeoutMs: 2000,
      systemPrompt:
        'Moderate live cricket fan chat. Return JSON {"allowed": boolean, "reason": string}. ' +
        'Block harassment, slurs, threats, hate speech, or severe profanity. Allow normal sports excitement and banter.',
      userPrompt: `Message: ${JSON.stringify(trimmed)}`,
    });

    if (raw) {
      try {
        const cleaned = raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
        const parsed = JSON.parse(cleaned) as { allowed?: boolean; reason?: string };
        if (parsed.allowed === false) {
          return { allowed: false, reason: parsed.reason || 'Message blocked by AI moderation' };
        }
      } catch {
        // Ignore malformed classifier JSON and rely on local guard.
      }
    }
  }

  return { allowed: true };
}

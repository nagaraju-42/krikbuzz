const BLOCKED_PATTERNS: RegExp[] = [
  /\b(kill\s+yourself|kys)\b/i,
  /\b(hate\s+you\s+all|die\s+in\s+hell)\b/i,
  /\b(f+u+c+k+\s+you|b+i+t+c+h+|a+s+s+h+o+l+e+|s+l+u+t+|w+h+o+r+e+)\b/i,
  /\b(idiot|stupid\s+moron|loser\s+trash)\b/i,
];

export interface ModerationResult {
  allowed: boolean;
  reason?: string;
}

/**
 * Checks whether a fan chat message is safe to post.
 * Baseline rule check runs synchronously in <1ms; OpenRouter LLM classification
 * plugs in right here next without changing the chat route contract.
 */
export async function moderateChatMessage(text: string): Promise<ModerationResult> {
  const trimmed = text.trim();
  for (const pattern of BLOCKED_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { allowed: false, reason: 'Message blocked by chat moderation policy' };
    }
  }
  return { allowed: true };
}

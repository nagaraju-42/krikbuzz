interface BallIconProps {
  className?: string;
  spin?: boolean;
}

export function CricketBallIcon({ className = 'h-8 w-8', spin = false }: BallIconProps) {
  return (
    <svg
      viewBox="0 0 64 64"
      aria-hidden="true"
      className={`${className} ${spin ? 'animate-seam-spin' : ''}`}
    >
      <defs>
        <radialGradient id="leatherBallLight" cx="35%" cy="28%" r="72%">
          <stop offset="0%" stopColor="#fb7185" />
          <stop offset="42%" stopColor="#e11d48" />
          <stop offset="100%" stopColor="#881337" />
        </radialGradient>
      </defs>
      <circle cx="32" cy="32" r="29" fill="url(#leatherBallLight)" stroke="#be123c" strokeWidth="1.5" />
      <path
        d="M17 12c11 13 11 27 0 40M47 12c-11 13-11 27 0 40"
        fill="none"
        stroke="#fffbeb"
        strokeWidth="2.6"
        strokeLinecap="round"
        strokeDasharray="4 3.5"
      />
    </svg>
  );
}

export function WicketsIcon({ className = 'h-4 w-4' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path d="M7 5v15M12 5v15M17 5v15" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
      <path d="M6.5 5h5M12.5 5h5" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" />
    </svg>
  );
}

export function TeamCrest({ team, active = false }: { team: string; active?: boolean }) {
  const isMumbai = team.toLowerCase().includes('mumbai');
  const code = team
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  const style = isMumbai
    ? 'from-blue-600 to-indigo-800 text-white ring-blue-200'
    : 'from-rose-600 to-red-800 text-white ring-rose-200';

  return (
    <span
      className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br text-[11px] font-extrabold tracking-tight shadow-sm ${style} ${
        active ? 'ring-2 ring-offset-2 ring-offset-white' : ''
      }`}
    >
      {code}
    </span>
  );
}

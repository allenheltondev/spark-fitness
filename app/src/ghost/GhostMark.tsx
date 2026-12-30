/** Placeholder art, listed in docs/sprites-handoff.md. Takes the text colour. */
export function GhostMark({ className = 'ghost-mark' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        d="M4 22V11a8 8 0 0 1 16 0v11l-2.7-2-2.6 2-2.7-2-2.7 2-2.6-2z"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <circle cx="9.3" cy="11" r="1.5" fill="currentColor" />
      <circle cx="14.7" cy="11" r="1.5" fill="currentColor" />
    </svg>
  );
}

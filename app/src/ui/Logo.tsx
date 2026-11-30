/**
 * Dibs mark: a lowercase "d" on a lime tile, with a small flag at the top of the stem (calling dibs =
 * planting a flag first). Shapes are kept in sync with app/public/favicon.svg and scripts/make-icons.mjs.
 */
export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden className="logo">
      <rect x="1" y="1" width="30" height="30" rx="8" fill="var(--accent)" />
      <circle cx="13.5" cy="19.6" r="5.4" fill="none" stroke="var(--on-accent)" strokeWidth="3.6" />
      <rect x="18.3" y="6.6" width="3.6" height="20.2" rx="1.2" fill="var(--on-accent)" />
      <path d="M21.9 6.6 L27.2 9.3 L21.9 12 Z" fill="var(--on-accent)" />
    </svg>
  );
}

/** Logo + name, used in headers. */
export function Wordmark({ size = 24 }: { size?: number }) {
  return (
    <span className="wordmark">
      <Logo size={size} />
      <span className="wordmark__name">dibs</span>
    </span>
  );
}

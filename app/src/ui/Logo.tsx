export function Logo({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden className="logo">
      <circle cx="16" cy="16" r="15" fill="var(--accent)" />
      <path d="M9 18.5c2.5-6 8-8.5 14-7.5-2 1.2-3.2 2.8-3.6 4.6 1.4.2 2.6.8 3.6 1.9-4.5.6-8.8 2.4-12 5.5-.9-1.4-1.6-2.9-2-4.5z" fill="var(--on-accent)" />
      <circle cx="20.5" cy="13.2" r="1.1" fill="var(--accent)" />
    </svg>
  );
}

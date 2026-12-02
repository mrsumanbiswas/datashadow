import { useId } from 'react';

/**
 * The DataShadow mark: a solid disc (what you see) and an offset dashed ring (the
 * shadow a server gets). The disc cuts a clean gap out of the ring, so it works on
 * any background. Colours follow the design tokens.
 */
export function LogoMark({ size = 32 }: { size?: number }) {
  const cut = useId();
  return (
    <svg className="logo-mark" viewBox="0 0 64 64" width={size} height={size} aria-hidden="true" focusable="false">
      <mask id={cut}>
        <rect width="64" height="64" fill="#fff" />
        <circle cx="26" cy="26" r="19.5" fill="#000" />
      </mask>
      <circle
        cx="40" cy="40" r="16" fill="none" stroke="var(--logo-ring, var(--ds-local))" strokeWidth="4.5"
        strokeDasharray="4.4 3.978" transform="rotate(-8 40 40)" mask={`url(#${cut})`}
      />
      <circle cx="26" cy="26" r="16" fill="var(--logo-disc, var(--ds-ink))" />
    </svg>
  );
}

export function Wordmark({ size = 'm' }: { size?: 'm' | 's' }) {
  return (
    <span className={`wordmark wordmark--${size}`}>
      <LogoMark size={size === 'm' ? 34 : 22} />
      <span className={size === 'm' ? 't-display-m' : 't-heading'}>DataShadow</span>
    </span>
  );
}

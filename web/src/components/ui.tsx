import type { ButtonHTMLAttributes, ReactNode } from 'react';
import type { Decision, SensitivityClass } from '@shared/types.ts';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' };

export function Button({ variant = 'secondary', className = '', ...rest }: ButtonProps) {
  return <button type="button" className={`btn btn--${variant} ${className}`} {...rest} />;
}

const CLASS_LABEL: Record<SensitivityClass, string> = {
  direct_identifier: 'Direct ID',
  quasi_identifier: 'Quasi-ID',
  sensitive_attribute: 'Sensitive',
  non_sensitive: 'Safe',
};

export function ClassTag({ cls, label }: { cls: SensitivityClass; label?: string }) {
  return <span className={`tag tag--${cls}`}>{label ?? CLASS_LABEL[cls]}</span>;
}

const GLYPH: Record<Decision, ReactNode> = {
  LOCAL: <circle cx="5" cy="5" r="4.5" fill="currentColor" />,
  REMOTE_DERIVED: <path d="M5 .5 9.5 5 5 9.5.5 5Z" fill="currentColor" />,
  HYBRID: (
    <>
      <circle cx="5" cy="5" r="4.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d="M5 .8A4.2 4.2 0 0 1 5 9.2Z" fill="currentColor" />
    </>
  ),
  BLOCK: (
    <>
      <rect x=".6" y=".6" width="8.8" height="8.8" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path d="M2.5 2.5 7.5 7.5M7.5 2.5 2.5 7.5" stroke="currentColor" strokeWidth="1.2" />
    </>
  ),
};

const DECISION_LABEL: Record<Decision, string> = {
  LOCAL: 'LOCAL', REMOTE_DERIVED: 'DERIVED', HYBRID: 'HYBRID', BLOCK: 'BLOCK',
};

export function DecisionChip({ decision }: { decision: Decision }) {
  return (
    <span className={`chip chip--${decision}`}>
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">{GLYPH[decision]}</svg>
      {DECISION_LABEL[decision]}
    </span>
  );
}

/** Marker shown when a naive request carried raw sensitive data. */
export function RawChip({ children = 'SENT RAW' }: { children?: ReactNode }) {
  return <span className="verdict verdict--raw">{children}</span>;
}

export type VerdictKind = 'none' | 'raw' | 'ok' | 'derived' | 'noise';

export function Verdict({ kind, children }: { kind: VerdictKind; children: ReactNode }) {
  return <span className={`verdict verdict--${kind}`}>{children}</span>;
}

export function Card({ className = '', children }: { className?: string; children: ReactNode }) {
  return <section className={`card ${className}`}>{children}</section>;
}

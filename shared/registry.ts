import type { SensitivityClass } from './types.ts';

/**
 * Field catalog: every field the app handles, with its ground-truth class.
 * The detector is evaluated against this, and the policy engine reads classes from it
 * until the detector replaces the prior for free-text values.
 */
export interface FieldSpec {
  id: string;
  label: string;
  class: SensitivityClass;
  /** Free text can hide identifiers (names, phones, PANs), so it is treated as direct. */
  freeText?: boolean;
}

export const FIELDS: Record<string, FieldSpec> = {
  'profile.full_name': { id: 'profile.full_name', label: 'Full name', class: 'direct_identifier' },
  'profile.phone': { id: 'profile.phone', label: 'Mobile number', class: 'direct_identifier' },
  'profile.email': { id: 'profile.email', label: 'Email', class: 'direct_identifier' },
  'profile.aadhaar': { id: 'profile.aadhaar', label: 'Aadhaar', class: 'direct_identifier' },
  'profile.pan': { id: 'profile.pan', label: 'PAN', class: 'direct_identifier' },
  'profile.upi': { id: 'profile.upi', label: 'UPI ID', class: 'direct_identifier' },
  'profile.card': { id: 'profile.card', label: 'Card number', class: 'direct_identifier' },
  'profile.account_number': { id: 'profile.account_number', label: 'Account number', class: 'direct_identifier' },
  'profile.dob': { id: 'profile.dob', label: 'Date of birth', class: 'quasi_identifier' },
  'profile.pin': { id: 'profile.pin', label: 'PIN code', class: 'quasi_identifier' },
  'profile.city': { id: 'profile.city', label: 'City', class: 'quasi_identifier' },
  'profile.employer': { id: 'profile.employer', label: 'Employer', class: 'quasi_identifier' },
  'profile.ifsc': { id: 'profile.ifsc', label: 'IFSC', class: 'quasi_identifier' },
  'profile.monthly_income': { id: 'profile.monthly_income', label: 'Monthly income', class: 'sensitive_attribute' },
  'txn.date': { id: 'txn.date', label: 'Transaction date', class: 'quasi_identifier' },
  'txn.amount': { id: 'txn.amount', label: 'Amount', class: 'sensitive_attribute' },
  'txn.category': { id: 'txn.category', label: 'Category', class: 'non_sensitive' },
  'txn.narration': { id: 'txn.narration', label: 'Narration', class: 'direct_identifier', freeText: true },
};

export type FieldId = keyof typeof FIELDS;

export type OperationId = 'insights' | 'search' | 'summary' | 'share' | 'export' | 'benchmark';

export type ComputeKind = 'aggregate' | 'search' | 'text' | 'document' | 'export';

export interface OperationSpec {
  id: OperationId;
  label: string;
  description: string;
  compute: ComputeKind;
  /** Fields the operation reads. The policy engine decides what may leave per field. */
  fields: FieldId[];
  /** False means the operation can only ever run in the browser. */
  remoteCapable: boolean;
  /**
   * True when the work needs something only the server holds (cohort statistics, a
   * text-generation service, delivery to another party). Everything else is computable
   * on the device, so sending data for it would add risk and no benefit.
   */
  needsRemote: boolean;
  /**
   * When the server-held data is aggregate and public, its size. If it is small enough the
   * policy downloads it and computes on the device instead of uploading anything.
   */
  publicDataBytes?: number;
  /** Raw-data endpoint used by the naive baseline. */
  naivePath: string;
}

export const OPERATIONS: Record<OperationId, OperationSpec> = {
  insights: {
    id: 'insights',
    label: 'Spending insights',
    description: 'Totals by month and category.',
    compute: 'aggregate',
    fields: ['txn.date', 'txn.amount', 'txn.category'],
    remoteCapable: true,
    needsRemote: false,
    naivePath: '/v1/naive/insights',
  },
  search: {
    id: 'search',
    label: 'Search records',
    description: 'Find transactions by text.',
    compute: 'search',
    fields: ['txn.date', 'txn.amount', 'txn.category', 'txn.narration'],
    remoteCapable: false,
    needsRemote: false,
    naivePath: '/v1/naive/search',
  },
  summary: {
    id: 'summary',
    label: 'Monthly summary',
    description: 'A short written summary of the month.',
    compute: 'text',
    fields: ['txn.date', 'txn.amount', 'txn.category', 'txn.narration'],
    remoteCapable: true,
    needsRemote: true,
    naivePath: '/v1/naive/summary',
  },
  share: {
    id: 'share',
    label: 'Share with accountant',
    description: 'A report for an accountant with only what they need.',
    compute: 'document',
    fields: [
      'profile.full_name', 'profile.pan', 'profile.aadhaar', 'profile.phone', 'profile.dob', 'profile.pin',
      'profile.monthly_income', 'txn.date', 'txn.amount', 'txn.category',
    ],
    remoteCapable: true,
    needsRemote: true,
    naivePath: '/v1/naive/share',
  },
  export: {
    id: 'export',
    label: 'Export',
    description: 'Download your records as a file.',
    compute: 'export',
    fields: ['txn.date', 'txn.amount', 'txn.category', 'txn.narration'],
    remoteCapable: false,
    needsRemote: false,
    naivePath: '/v1/naive/export',
  },
  benchmark: {
    id: 'benchmark',
    label: 'Peer benchmark',
    description: 'How your spending compares with similar users.',
    compute: 'aggregate',
    fields: ['txn.date', 'txn.amount', 'txn.category'],
    remoteCapable: true,
    needsRemote: true,
    // The cohort table is about 5 KB of aggregate statistics, small enough to download.
    publicDataBytes: 5000,
    naivePath: '/v1/naive/benchmark',
  },
};

export const OPERATION_LIST: OperationSpec[] = Object.values(OPERATIONS);

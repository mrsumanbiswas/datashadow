/** Shared types for the web app, workers and evaluation scripts. */

export type SensitivityClass =
  | 'direct_identifier'
  | 'quasi_identifier'
  | 'sensitive_attribute'
  | 'non_sensitive';

export type Decision = 'LOCAL' | 'REMOTE_DERIVED' | 'HYBRID' | 'BLOCK';

export type PrivacyLevel = 'strict' | 'balanced' | 'open';

/** `naive` sends raw data and skips every transform; it exists to be measured against. */
export type PolicyMode = 'protected' | 'naive';

export type SpanLabel = 'PERSON' | 'ORG' | 'UPI_ID' | 'PHONE' | 'PAN' | 'ACCOUNT' | 'EMAIL' | 'AADHAAR' | 'CARD';

export interface Span {
  start: number;
  end: number;
  label: SpanLabel;
}

export interface Person {
  id: string;
  full_name: string;
  first_name: string;
  last_name: string;
  dob: string;
  phone: string;
  email: string;
  aadhaar: string;
  pan: string;
  upi: string;
  card: string;
  city: string;
  state: string;
  pin: string;
  employer: string;
  monthly_income: number;
  bank: string;
  ifsc: string;
  account_number: string;
}

export interface Txn {
  id: string;
  person_id: string;
  date: string;
  amount: number;
  category: string;
  channel: string;
  narration: string;
  spans: Span[];
}

export interface DemoVault {
  person: Person;
  transactions: Txn[];
  /** 'sample' is the built-in demo vault; 'imported' is the user's own statement, with a blank profile. */
  source?: 'sample' | 'imported';
  /** The statement the data came from, for the banner: its name, or how many there were. */
  fileName?: string;
  /** Every statement that has been added to this vault. */
  fileNames?: string[];
  /** ISO time the statement was saved on this device. */
  savedAt?: string;
}

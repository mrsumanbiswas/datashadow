import type { Txn } from '@shared/types.ts';

/** Shapes of server responses, matching the Go server. */
export interface InsightsResult {
  months: { month: string; spent: number; income: number }[];
  latest_month: string;
  categories: { name: string; spent: number }[];
}

export interface SearchResult {
  matches: Txn[];
  total: number;
}

export interface SummaryResult {
  text: string;
}

export interface ShareResult {
  report_id: string;
  name: string;
  pan: string;
  dob: string;
  pin: string;
  monthly_income: number;
  total_spent: number;
  total_income: number;
  transactions: number;
}

export interface ExportResult {
  csv: string;
}

export interface BenchmarkResult {
  month: string;
  cohort_size: number;
  /** Percentile (0-100) of the noised total within the cohort, per category. */
  percentiles: Record<string, number>;
}

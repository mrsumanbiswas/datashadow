/**
 * Privacy budget. Every noised release spends epsilon, and repeated releases of the same
 * quantity could be averaged to remove the noise. So a release is cached by key: asking
 * again returns the same noised value for free instead of drawing fresh noise.
 */
export class BudgetExceeded extends Error {
  readonly spent: number;
  readonly cost: number;
  readonly limit: number;

  constructor(spent: number, cost: number, limit: number) {
    super(`privacy budget exceeded: ${spent} used of ${limit}, release needs ${cost}`);
    this.spent = spent;
    this.cost = cost;
    this.limit = limit;
  }
}

export class BudgetTracker<T> {
  private cache = new Map<string, T>();
  private used = 0;
  readonly limit: number;

  constructor(limit: number) {
    this.limit = limit;
  }

  get spent(): number {
    return this.used;
  }

  has(key: string): boolean {
    return this.cache.has(key);
  }

  /** Returns the cached release, or makes one and charges `cost`. Throws if it would not fit. */
  release(key: string, cost: number, produce: () => T): T {
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    if (this.used + cost > this.limit) throw new BudgetExceeded(this.used, cost, this.limit);
    const value = produce();
    this.cache.set(key, value);
    this.used += cost;
    return value;
  }
}

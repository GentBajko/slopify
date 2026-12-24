import { dollars, plural } from "../../kernel/words.js";
import { type BudgetRoom, budgetWords } from "./budget.js";
import type { StudioRefusal } from "./model.js";

// Whether something may be spent at the price the person saw. Every paid press of Template
// Studio asks here, so the leeway and what is refused are the same for all of them.

// A sample may cost a little more than the person saw before it waits: a quarter more and five
// cents. Above that, or with any price unknown that wasn't accepted, it waits to be asked again.
export function exceedsAcknowledged(high: number, acknowledged: number): boolean {
  return high > acknowledged * 1.25 + 0.05;
}

export interface PriceQuote {
  readonly high: number;
  // Steps with no known price.
  readonly unknown: number;
  readonly usesPlan: boolean;
  readonly budget: BudgetRoom;
  // It fits what is left of today's budget.
  readonly fits: boolean;
}

export interface PriceWords {
  // "The sample" now costs about $1.20, ...
  readonly subject: string;
  // Press "Make sample" again.
  readonly press: string;
  // The whole sentence for steps with no known price.
  readonly unknown: string;
  // "This sample" costs about $1.20 and $0.40 of today's budget is left.
  readonly spender: string;
  // What to do instead of raising the budget: ", or try again tomorrow".
  readonly instead?: string;
}

// Why the press is refused, or undefined when it may go ahead.
export function priceRefusal<Quote extends PriceQuote>(
  quote: Quote,
  accepted: {
    readonly acknowledgedHigh: number;
    readonly acknowledgedUnknown?: boolean | undefined;
  },
  words: PriceWords,
):
  | {
      readonly ok: false;
      readonly reason: StudioRefusal;
      readonly message: string;
      readonly quote: Quote;
    }
  | undefined {
  if (exceedsAcknowledged(quote.high, accepted.acknowledgedHigh))
    return {
      ok: false,
      reason: "cost-changed",
      message: `${words.subject} now costs about ${dollars(quote.high)}, more than the ${dollars(accepted.acknowledgedHigh)} you saw. Press ${words.press} again to accept the new price.`,
      quote,
    };
  if (quote.unknown > 0 && accepted.acknowledgedUnknown !== true)
    return { ok: false, reason: "cost-changed", message: words.unknown, quote };
  if (!quote.fits)
    return {
      ok: false,
      reason: "over-budget",
      message: `${budgetWords(quote.budget, quote, words.spender)}${words.instead ?? ""}.`,
      quote,
    };
  return undefined;
}

// "1 step of this sample has no known price."
export function unpricedSteps(count: number): string {
  return `${plural(count, "step of this sample has", "steps of this sample have")} no known price.`;
}

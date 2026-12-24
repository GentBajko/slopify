// One way to write money, counts, dates and times everywhere a person compares them.

const cents = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const fractions = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 4,
});

// "$0", "$0.0032" for a fraction of a cent (an audition, one image call), "$1,234.50".
export function usd(value: number): string {
  if (value === 0) return "$0";
  return Math.abs(value) < 0.01 ? fractions.format(value) : cents.format(value);
}

export const fullDay = new Intl.DateTimeFormat(undefined, { dateStyle: "full" });
// "27 Sep 2026, 10:00".
export const dateAndTime = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});
export const shortTime = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
export const wholeNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
export const groupedNumber = new Intl.NumberFormat("en");

export { plural } from "@app/kernel/words.js";

// The same with thousands separators, for counts that can pass a thousand.
export function pluralGrouped(count: number, singular: string, many = `${singular}s`): string {
  return `${groupedNumber.format(count)} ${count === 1 ? singular : many}`;
}

export function capitalised(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

// "a" or "an", by the word's first letter.
export function articleFor(word: string): string {
  return /^[aeiou]/i.test(word) ? "an" : "a";
}

// Browser-safe: small pieces of the sentences the server and the page both write.

// "A, B and C".
export function listOf(words: readonly string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1) ?? ""}`;
}

// "$1.50": an amount to the cent.
export function dollars(value: number): string {
  return `$${value.toFixed(2)}`;
}

// Text matched as it is written, with nothing in it read as a pattern.
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// "3.0 GB", "120 MB": binary units, one decimal under ten.
export function byteSize(bytes: number): string {
  if (!Number.isFinite(bytes)) return "unknown";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unit]}`;
}

// "1 video", "3 videos"; pass the plural when it is not the singular plus "s".
export function plural(count: number, singular: string, many = `${singular}s`): string {
  return `${String(count)} ${count === 1 ? singular : many}`;
}

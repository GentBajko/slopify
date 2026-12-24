// Puts text on the clipboard; false when the browser won't. A page opened over plain HTTP from
// another device has no clipboard at all, so every Copy says how to copy by hand instead.
export async function copyText(text: string): Promise<boolean> {
  if (!navigator.clipboard) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export interface CopyStatus {
  readonly text: string;
  readonly tone: "success" | "error";
}

// The same, answering with the line a status slot shows: "Copied the article as Markdown.",
// where `as` is " as Markdown".
export async function copyWithStatus(text: string, what: string, as = ""): Promise<CopyStatus> {
  return (await copyText(text))
    ? { text: `Copied the ${what}${as}.`, tone: "success" }
    : { text: `Couldn't copy the ${what}. Select the text and copy it.`, tone: "error" };
}

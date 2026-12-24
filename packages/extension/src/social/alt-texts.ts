import type { SiteSelectors } from "./find.js";
import { findAllIn } from "./find.js";
import { type FillContext, type Note, setTextValue, until } from "./site.js";

// Each picture's alt text into its own box, in the pictures' order. `byHand` says how to do it
// when the site's boxes aren't where Slopify knows them.
export async function fillAltTexts(
  context: FillContext,
  boxes: SiteSelectors,
  alts: readonly string[],
  byHand: string,
): Promise<Note> {
  const shown = await until(context.waits, () => {
    const found = findAllIn(context.doc, boxes);
    return found.length > 0 ? found : null;
  });
  if (shown === null) return { ok: false, message: byHand, copy: alts.join("\n") };
  alts.forEach((alt, index) => {
    const box = shown[index];
    if (box !== undefined && alt !== "")
      setTextValue(box as HTMLInputElement | HTMLTextAreaElement, alt);
  });
  return { ok: true, message: "Alt text filled." };
}

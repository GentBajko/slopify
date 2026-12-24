// Text as libass draws it literally: braces and backslashes escaped rather than read as
// override tags; code keeps its spaces, prose has them collapsed. Shared by the figure cards
// and the designs' text layer, so a name, date or price is drawn exactly as typed.
export function assText(value: string, keepSpaces = false): string {
  const escaped = value.replace(/\\/g, "\\\\").replace(/\{/g, "\\{").replace(/\}/g, "\\}");
  return keepSpaces
    ? escaped.replace(/ {2,}/g, (run) => "\\h".repeat(run.length))
    : escaped.replace(/\s+/g, " ");
}

// #RRGGBB as ASS writes a colour: &HBBGGRR&. Anything else draws white.
export function assColour(hex: string): string {
  const match = /^#([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})([0-9A-Fa-f]{2})$/.exec(hex);
  if (match === null) return "&HFFFFFF&";
  const [, r, g, b] = match;
  return `&H${(b ?? "").toUpperCase()}${(g ?? "").toUpperCase()}${(r ?? "").toUpperCase()}&`;
}

// Caption text: full-width alternatives stay visible and cannot open an ASS override or escape.
export function captionAssText(text: string): string {
  return text.replaceAll("\\", "＼").replaceAll("{", "｛").replaceAll("}", "｝");
}

// Hundredths of a second as ASS counts them: h:mm:ss.cc.
export function assClock(hundredths: number): string {
  const two = (value: number): string => String(value).padStart(2, "0");
  return `${String(Math.floor(hundredths / 360_000))}:${two(Math.floor(hundredths / 6000) % 60)}:${two(Math.floor(hundredths / 100) % 60)}.${two(hundredths % 100)}`;
}

export function assTime(seconds: number): string {
  return assClock(Math.max(0, Math.round(seconds * 100)));
}

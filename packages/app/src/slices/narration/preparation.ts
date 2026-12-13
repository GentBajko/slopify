import { z } from "zod";
import { languageInfo } from "../../kernel/ports/languages.js";
import type { Message } from "../../kernel/ports/llm.js";
import type { AliasMatch } from "../../kernel/ports/narration-aliases.js";
import { aliasedSentences } from "./aliases.js";

export type NarrationSegment = "body" | "intro" | "outro";
export interface PreparationSource {
  readonly format: "inworld-tts-2";
  readonly version: 1;
  readonly source: string;
  readonly logicalKey: string;
  readonly segment: NarrationSegment;
}
// Who says the prepared text, in a multi-voice run: the speaker's name and role.
export interface PreparationSpeaker {
  readonly name: string;
  readonly role: string;
}
export interface SourceSentence {
  readonly sentence: number;
  readonly text: string;
}
const sentence = z.number().int().positive();
const instruction = z
  .string()
  .min(1)
  .max(240)
  .refine((text) => text.trim().length > 0 && !/[[\]<>*_`~#\p{Cc}]/u.test(text));
const cueSchema = z.discriminatedUnion("kind", [
  z.object({ sentence, kind: z.literal("instruction"), text: instruction }).strict(),
  z.object({ sentence, kind: z.literal("reset") }).strict(),
  z
    .object({
      sentence,
      kind: z.literal("sound"),
      sound: z.enum(["laugh", "breathe", "clear throat", "sigh", "cough", "yawn"]),
    })
    .strict(),
]);
const answerSchema = z.object({ cues: z.array(cueSchema) }).strict();
export type Cue = Readonly<z.infer<typeof cueSchema>>;
export type CueResult =
  | { readonly ok: true; readonly cues: readonly Cue[] }
  | { readonly ok: false; readonly reason: string };

export function sourceSentences(source: string): readonly SourceSentence[] {
  return Array.from(
    new Intl.Segmenter("en", { granularity: "sentence" }).segment(source),
    (part, index) => ({ sentence: index + 1, text: part.segment }),
  );
}

// A model sometimes answers with cues, a note to itself ("Wait, must not add extra fields."),
// then the cues again, corrected. Its last object is the answer it meant: that one is checked
// in full. Anything else around the objects - a code fence, prose before the first or after
// the last - is refused as before.
export function validatePreparation(answer: string, source: string): CueResult {
  const whole = validateAnswer(answer, source);
  if (whole.ok) return whole;
  const objects = topLevelObjects(answer);
  const last = objects.at(-1);
  if (objects.length < 2 || last === undefined) return whole;
  const corrected = validateAnswer(last, source);
  return corrected.ok ? corrected : whole;
}

// The answer's top-level JSON objects, in order, when it opens with one and closes with one;
// otherwise none.
function topLevelObjects(answer: string): readonly string[] {
  const text = answer.trim();
  if (!text.startsWith("{") || !text.endsWith("}")) return [];
  const objects: string[] = [];
  let depth = 0;
  let start = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
    } else if (depth > 0 && char === '"') inString = true;
    else if (char === "{") {
      if (depth === 0) start = index;
      depth++;
    } else if (char === "}" && depth > 0) {
      depth--;
      if (depth === 0) objects.push(text.slice(start, index + 1));
    }
  }
  return depth === 0 ? objects : [];
}

function validateAnswer(answer: string, source: string): CueResult {
  let raw: unknown;
  try {
    raw = JSON.parse(answer);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { ok: false, reason: "Return a JSON object containing only cues." };
  }
  const parsed = answerSchema.safeParse(raw);
  if (!parsed.success)
    return { ok: false, reason: "Use only the documented cue fields and values." };
  const count = sourceSentences(source).length;
  const persistent = new Set<number>();
  const sounds = new Set<string>();
  let previous = 0;
  for (const cue of parsed.data.cues) {
    if (cue.sentence > count || cue.sentence < previous)
      return { ok: false, reason: "Cue sentence numbers must be in source order and in range." };
    previous = cue.sentence;
    if (cue.kind !== "sound") {
      if (persistent.has(cue.sentence))
        return { ok: false, reason: "Use at most one instruction or reset per sentence." };
      persistent.add(cue.sentence);
    } else {
      const key = `${cue.sentence}:${cue.sound}`;
      if (sounds.has(key))
        return { ok: false, reason: "Do not repeat a sound at the same sentence." };
      sounds.add(key);
    }
  }
  return { ok: true, cues: parsed.data.cues };
}

const contract = [
  'Return JSON only: {"cues":[...]}.',
  "Each cue has sentence (a supplied 1-based index) and kind.",
  "instruction adds text: a short English delivery direction without brackets or markup.",
  "reset has no other fields. sound adds sound: laugh, breathe, clear throat, sigh, cough or yawn.",
  "Order cues by sentence. At most one instruction or reset per sentence.",
  "Never return or rewrite narration. Do not translate, correct, abbreviate or add dialogue.",
  "Use cues sparingly; an empty cues array is valid. Combine simultaneous directions.",
].join("\n");
// `aliases` are the narration aliases found in `source`: the model reads the sentences as
// they will be said. Without any, the request is exactly what it always was. A narration in
// another `language`: its directions still steer the voice in English, but the model has to
// know the sentences are not English and must stay as they are. English gets the contract
// alone, as it always did. A turn of a multi-voice script names its `speaker` too, so the
// directions suit a narrator, a host or the character saying the line; one voice names none.
export function preparationMessages(
  prompt: string,
  source: string,
  aliases: readonly AliasMatch[] = [],
  language?: string | undefined,
  speaker?: PreparationSpeaker | undefined,
): readonly Message[] {
  const name = language === undefined || language === "en" ? undefined : languageInfo(language);
  return [
    {
      role: "system",
      content:
        name === undefined
          ? contract
          : `${contract}\nThe narration is in ${name.name}; keep it in ${name.name}. Directions stay in English.`,
    },
    {
      role: "user",
      content: JSON.stringify({
        direction: prompt,
        ...(speaker === undefined ? {} : { speaker: `${speaker.name} (${speaker.role})` }),
        sentences: aliasedSentences(sourceSentences(source), aliases),
      }),
    },
  ];
}

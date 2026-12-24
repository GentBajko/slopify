// The provider catalogue and the settings domain types.

import type { HostCliId } from "../../kernel/ports/host-cli.js";
import type { ProviderFamily, Readiness } from "../../kernel/ports/model.js";
import {
  defaultEnglishSubtitleModel,
  type EnglishSubtitleModel,
} from "../../kernel/ports/subtitles.js";
import { defaultLoudness, type LoudnessDefault } from "../loudness/model.js";
import type { RenderSettings } from "../video/encoding.js";

export type { ProviderFamily } from "../../kernel/ports/model.js";
// The three families are the three ports, so the set is named beside them.
export { providerFamilies } from "../../kernel/ports/model.js";

// The supported set. OpenAI ships two adapters with two ids, one per family:
// `provider_keys.provider` is the primary key, and a row per family is what lets a user key TTS
// without keying image generation.
export const providerIds = [
  "openrouter",
  "claude-code",
  "codex",
  "gemini",
  "openai-tts",
  "elevenlabs",
  "cartesia",
  "inworld",
  "system-voice",
  "google-tts",
  "fal",
  "replicate",
  "openai-image",
  "google-image",
  "codex-image",
] as const;
export type ProviderId = (typeof providerIds)[number];

export function isLocalCliProvider(id: string): id is HostCliId {
  return id === "claude-code" || id === "codex" || id === "gemini" || id === "codex-image";
}

// How many calls to a command-line tool run at once. Each Codex image is its own job - its
// own folder and thread - so four are drawn side by side; the text CLIs keep three.
// SLOPIFY_CODEX_IMAGES_AT_ONCE (1 to 8) draws more or fewer when the account allows it.
export function localCliConcurrency(
  id: HostCliId,
  env: Readonly<Record<string, string | undefined>>,
): number {
  if (id !== "codex-image") return 3;
  const asked = env.SLOPIFY_CODEX_IMAGES_AT_ONCE ?? "";
  return /^[1-8]$/.test(asked) ? Number(asked) : 4;
}

interface ProviderBase {
  readonly id: ProviderId;
  readonly family: ProviderFamily;
  readonly displayName: string;
}

export interface KeyedProvider extends ProviderBase {
  readonly auth: "key";
}

// A local agent CLI has no key: the CLI's own login is used, so readiness is whether the
// configured executable or PATH binary answers.
export interface CliProvider extends ProviderBase {
  readonly auth: "cli";
  readonly binary: string;
  readonly versionArgs: readonly string[];
}

// The computer's own speech (`kernel/system-speech.ts`): no key, no login, no charge, and no row
// in the model list. Ready when a speech program answers.
export interface LocalProvider extends ProviderBase {
  readonly auth: "local";
}

export type Provider = KeyedProvider | CliProvider | LocalProvider;

export const systemVoiceProvider = "system-voice";

// A provider Slopify's model list (models.yaml) does not carry: an agent CLI lists its own
// models, and the system voice's "models" are the speech programs found on this computer.
export function isUncataloguedProvider(id: string): boolean {
  return isLocalCliProvider(id) || id === systemVoiceProvider;
}

// The local stand-ins the bundled samples were made with (`src/sample-build/`): no catalogue
// lists them, they cost nothing, and they exist only while the sample archives are built, so
// a sample project names them but nothing new can run on them.
export const sampleStandInProviders = ["sample-writer", "sample-artist", "sample-voice"] as const;
export function isSampleStandIn(id: string): boolean {
  return (sampleStandInProviders as readonly string[]).includes(id);
}

export const providers: readonly Provider[] = [
  { id: "openrouter", family: "llm", displayName: "OpenRouter", auth: "key" },
  {
    id: "claude-code",
    family: "llm",
    displayName: "Claude Code CLI",
    auth: "cli",
    binary: "claude",
    versionArgs: ["--version"],
  },
  {
    id: "codex",
    family: "llm",
    displayName: "Codex CLI",
    auth: "cli",
    binary: "codex",
    versionArgs: ["--version"],
  },
  {
    id: "gemini",
    family: "llm",
    displayName: "Antigravity CLI",
    auth: "cli",
    binary: "agy",
    versionArgs: ["--version"],
  },
  // OpenAI first among the voices: the voices Slopify sets up are OpenAI's, so its key narrates
  // at once, while ElevenLabs, Cartesia and Inworld also need a voice saved under Voices.
  { id: "openai-tts", family: "tts", displayName: "OpenAI", auth: "key" },
  { id: "elevenlabs", family: "tts", displayName: "ElevenLabs", auth: "key" },
  { id: "cartesia", family: "tts", displayName: "Cartesia", auth: "key" },
  { id: "inworld", family: "tts", displayName: "Inworld", auth: "key" },
  { id: "system-voice", family: "tts", displayName: "System voice", auth: "local" },
  { id: "google-tts", family: "tts", displayName: "Google Gemini", auth: "key" },
  { id: "fal", family: "image", displayName: "fal.ai", auth: "key" },
  { id: "replicate", family: "image", displayName: "Replicate", auth: "key" },
  { id: "openai-image", family: "image", displayName: "OpenAI", auth: "key" },
  { id: "google-image", family: "image", displayName: "Google", auth: "key" },
  {
    id: "codex-image",
    family: "image",
    displayName: "Codex CLI",
    auth: "cli",
    binary: "codex",
    versionArgs: ["--version"],
  },
];

// One Gemini API key pays for Google's speech and its images, so Gemini TTS uses the key saved
// for Google images until one of its own is saved.
export const sharedKeyOf: Readonly<Partial<Record<ProviderId, ProviderId>>> = {
  "google-tts": "google-image",
};

// The 30 prebuilt voices Gemini TTS speaks with (https://ai.google.dev/gemini-api/docs/speech-generation#voices),
// each with the style Google gives it. Settings → Voices offers them for Google Gemini.
export const geminiVoices: readonly { readonly name: string; readonly style: string }[] = [
  { name: "Zephyr", style: "Bright" },
  { name: "Puck", style: "Upbeat" },
  { name: "Charon", style: "Informative" },
  { name: "Kore", style: "Firm" },
  { name: "Fenrir", style: "Excitable" },
  { name: "Leda", style: "Youthful" },
  { name: "Orus", style: "Firm" },
  { name: "Aoede", style: "Breezy" },
  { name: "Callirrhoe", style: "Easy-going" },
  { name: "Autonoe", style: "Bright" },
  { name: "Enceladus", style: "Breathy" },
  { name: "Iapetus", style: "Clear" },
  { name: "Umbriel", style: "Easy-going" },
  { name: "Algieba", style: "Smooth" },
  { name: "Despina", style: "Smooth" },
  { name: "Erinome", style: "Clear" },
  { name: "Algenib", style: "Gravelly" },
  { name: "Rasalgethi", style: "Informative" },
  { name: "Laomedeia", style: "Upbeat" },
  { name: "Achernar", style: "Soft" },
  { name: "Alnilam", style: "Firm" },
  { name: "Schedar", style: "Even" },
  { name: "Gacrux", style: "Mature" },
  { name: "Pulcherrima", style: "Forward" },
  { name: "Achird", style: "Friendly" },
  { name: "Zubenelgenubi", style: "Casual" },
  { name: "Vindemiatrix", style: "Gentle" },
  { name: "Sadachbia", style: "Lively" },
  { name: "Sadaltager", style: "Knowledgeable" },
  { name: "Sulafat", style: "Warm" },
];

export function providerById(id: ProviderId): Provider {
  const found = providers.find((provider) => provider.id === id);
  if (found === undefined) {
    // Unreachable while ProviderId is derived from the catalogue; a new id added to one
    // and not the other is a bug, not a user error.
    throw new Error(`the provider catalogue has no entry for ${id}`);
  }
  return found;
}

// The registry lists a provider's readiness, so the type is the kernel's.
export type { Readiness } from "../../kernel/ports/model.js";

export interface ProviderStatus {
  readonly id: ProviderId;
  readonly family: ProviderFamily;
  readonly displayName: string;
  readonly readiness: Readiness;
  readonly cliPath?: {
    readonly configured: string | null;
    readonly command: string;
    readonly managedOnHost?: boolean;
  };
}

export interface Voice {
  readonly id: string;
  readonly provider: ProviderId;
  readonly name: string;
  readonly voiceId: string;
  // The languages it speaks, as primary codes ("es"); absent is unknown, which Play offers for
  // every language (`slices/voices/languages.ts`).
  readonly languages?: readonly string[] | undefined;
  // Ticked in Settings → Voices for a voice cloned from, or made to sound like, a real person.
  // Narration in such a voice is YouTube's first AI use case (`slices/studio/disclosure.ts`).
  // Absent is off.
  readonly imitatesRealPerson?: true | undefined;
}

// The theme override the Appearance control writes.
export const appearances = ["system", "light", "dark"] as const;
export type Appearance = (typeof appearances)[number];

// The render settings (`video/encoding.ts`) are this computer's, like the subtitle model: how
// a video is made, never what it is, so no project copies them and no fingerprint carries them.
export interface AppSettings extends RenderSettings {
  // The silence beside a segment that exists, default 3 s.
  readonly silenceGapSeconds: number;
  readonly appearance: Appearance;
  // Level the volume for new runs: on at the recommended targets unless changed here
  // (`loudness/model.ts`). A project keeps what it was started with.
  readonly loudness: LoudnessDefault;
  // Which English model times the captions on this computer. It is the install's, not a
  // project's, and no fingerprint carries it (`kernel/ports/subtitles.ts`).
  readonly subtitleModel: EnglishSubtitleModel;
}

export const defaultSettings: AppSettings = {
  silenceGapSeconds: 3,
  appearance: "system",
  loudness: defaultLoudness,
  subtitleModel: defaultEnglishSubtitleModel,
  videoEncoder: "cpu",
  clipEncodeSpeed: "thorough",
  renderPriority: "background",
  videoRenderConcurrency: 1,
};

export function isProviderId(id: string): id is ProviderId {
  return (providerIds as readonly string[]).includes(id);
}

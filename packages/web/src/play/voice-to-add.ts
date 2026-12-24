import type { ProviderStatus } from "@app/slices/settings/model.js";
import type { SetupProblem } from "@/play/problems";

// A voice service with no voice saved here has nothing to pick from: the next thing to do
// is to add one (the link under the Voice select), not to pick.
export function voiceToAdd(
  one: SetupProblem,
  provider: string,
  providers: readonly ProviderStatus[],
  // Undefined until the saved voices are read.
  voices: readonly { readonly provider: string }[] | undefined,
): SetupProblem {
  const service = providers.find((known) => known.id === provider);
  const none =
    one.field === "audio.voice" &&
    service !== undefined &&
    voices !== undefined &&
    !voices.some((voice) => voice.provider === service.id);
  return none
    ? {
        ...one,
        text: `Add a voice for ${service.displayName} in Settings`,
        hint: `Add a voice for ${service.displayName} first`,
      }
    : one;
}

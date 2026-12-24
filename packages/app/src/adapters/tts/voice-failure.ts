import { redact } from "../../kernel/log.js";
import { httpFailure, voiceFix } from "../explain.js";
import { httpProviderError, kindOfStatus } from "../http-failure.js";
import { modelAccessOf } from "../model-access.js";

// A narration request the provider refused. `detail` is the provider's own words and goes
// through the redactor, as an error body may quote the key back; `body` is the whole answer.
// A rejected voice has to be named: it is the one part of the request the user chose, and it is
// not secret. `next` replaces the advice for a request that isn't about a voice.
export function voiceFailure(
  response: Response,
  provider: string,
  failed: {
    readonly body: string;
    readonly detail: string;
    readonly voiceId?: string | undefined;
    readonly next?: string | undefined;
  },
): Error {
  const { body, detail, voiceId, next } = failed;
  return httpProviderError(
    response,
    kindOfStatus(response.status),
    httpFailure({
      provider,
      status: response.status,
      detail: redact(detail || response.statusText),
      next,
      ...(voiceId === undefined
        ? {}
        : { subject: `narration request for voice "${voiceId}"`, fix: voiceFix(voiceId) }),
    }),
    undefined,
    modelAccessOf(response.status, body),
  );
}

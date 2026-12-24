import { redact } from "../../kernel/log.js";
import { providerError } from "../../kernel/ports/model.js";
import { httpFailure, unreadable, voiceFix } from "../explain.js";
import { failureText } from "../http-failure.js";
import { accessField } from "../model-access.js";
import { retryAfter } from "../retry-after.js";

// What Inworld's streamed and asynchronous narration say when a request fails.

// Inworld's own words, without the key they may quote back.
export function withoutKey(message: string, key: string): string {
  return redact(message.replaceAll(key, "[redacted]"));
}

export function unreadableInworld(): Error {
  return providerError({ kind: "other", message: unreadable("Inworld") });
}

export async function inworldFailure(
  response: Response,
  key: string,
  voiceId: string,
): Promise<Error> {
  const { status } = response;
  const detail = withoutKey(await failureText(response), key);
  const retryAfterMs = retryAfter(response.headers.get("retry-after"));
  return providerError({
    ...accessField(status, detail),
    kind:
      status === 401 || status === 403
        ? "auth"
        : status === 429
          ? "rate_limit"
          : status === 400 || status === 404
            ? "unsupported"
            : status >= 500
              ? "dropped"
              : "other",
    message: withoutKey(
      httpFailure({
        provider: "Inworld",
        status,
        detail: detail || response.statusText,
        subject: `narration request for voice "${voiceId}"`,
        fix: voiceFix(voiceId),
      }),
      key,
    ),
    ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
  });
}

import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { quoteAuditions, speakAudition } from "@/api";
import { useApp } from "@/app-context";
import { usd } from "@/lib/format";

// One voice reading a few words aloud: what it would cost, and the press that makes and plays it.
export function useAudition(
  voice: { readonly provider: string; readonly model: string; readonly voice: string },
  text: string,
  speaker: string,
  wanted = true,
) {
  const { api } = useApp();
  const { provider, model } = voice;
  const ready = provider !== "" && model !== "" && voice.voice !== "";
  const quote = useQuery({
    queryKey: ["audition-quote", provider, model, text],
    queryFn: () => quoteAuditions(api, [{ speaker, provider, model, text }]),
    enabled: ready && wanted,
    staleTime: 60_000,
  });
  const [url, setUrl] = useState<string | undefined>(undefined);
  useEffect(
    () => () => {
      if (url !== undefined) URL.revokeObjectURL(url);
    },
    [url],
  );
  const speak = useMutation({
    mutationFn: () => speakAudition(api, { provider, model, voice: voice.voice, text }),
    onSuccess: (blob) => {
      const next = URL.createObjectURL(blob);
      setUrl(next);
      void new Audio(next).play().catch(() => {});
    },
  });
  const estimate = quote.data?.estimate;
  const price =
    estimate === undefined || estimate === null
      ? undefined
      : estimate.unknown > 0
        ? "price unknown"
        : `about ${usd(estimate.high)}`;
  return { ready, speak, url, price };
}

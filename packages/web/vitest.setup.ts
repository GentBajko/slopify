import { configure } from "@testing-library/react";
import { afterAll, beforeAll, vi } from "vitest";

// The first page a worker draws also loads what it is made of, which can pass the default second.
configure({ asyncUtilTimeout: 3000 });

// Test files share one process and its browser globals, so each file leaves them as it found
// them: storage a test replaced is put back and emptied, and stubbed globals are undone.
const replaced = [
  [window, "localStorage"],
  [window, "sessionStorage"],
  [navigator, "clipboard"],
] as const;

beforeAll(() => {
  const before = replaced.map(([on, name]) => Object.getOwnPropertyDescriptor(on, name));
  return () => {
    vi.unstubAllGlobals();
    replaced.forEach(([on, name], at) => {
      const was = before[at];
      if (was === undefined) Reflect.deleteProperty(on, name);
      else Object.defineProperty(on, name, was);
    });
  };
});
afterAll(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
  window.localStorage?.clear?.();
  window.sessionStorage?.clear?.();
});

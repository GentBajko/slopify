// An on/off choice kept in this browser, and heard by every open tab. Storage can be missing or
// throw (private windows, blocked site data); the choice then reads as its default.
export interface BrowserChoice {
  readonly on: () => boolean;
  readonly set: (on: boolean) => void;
  // Fires on this tab's own changes and on another tab's (the `storage` event).
  readonly onChange: (listener: () => void) => () => void;
}

export function browserChoice(key: string, byDefault: boolean): BrowserChoice {
  const listeners = new Set<() => void>();
  // Only a choice away from the default is stored.
  const changed = byDefault ? "off" : "on";
  return {
    on: () => {
      try {
        return (window.localStorage.getItem(key) === changed) !== byDefault;
      } catch {
        return byDefault;
      }
    },
    set: (on) => {
      try {
        if (on === byDefault) window.localStorage.removeItem(key);
        else window.localStorage.setItem(key, changed);
      } catch {
        // Without storage the choice can't be kept; the switch reads back as its default.
      }
      for (const listener of listeners) listener();
    },
    onChange: (listener) => {
      listeners.add(listener);
      const fromOtherTab = (event: StorageEvent): void => {
        if (event.key === key) listener();
      };
      window.addEventListener("storage", fromOtherTab);
      return () => {
        listeners.delete(listener);
        window.removeEventListener("storage", fromOtherTab);
      };
    },
  };
}

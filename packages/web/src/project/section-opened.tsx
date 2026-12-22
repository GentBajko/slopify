import { createContext, type ReactElement, type ReactNode, useContext, useState } from "react";

// Whether a section of the project page has been opened since the page was: what it shows is
// loaded on its first opening, and stays from then on, so half-typed text, an upload or a
// player's place survives a switch. A hidden player, waveform or picture grid would otherwise
// load beside the section the person is waiting for.
export function useOpened(active: boolean): boolean {
  const [opened, setOpened] = useState(active);
  if (active && !opened) setOpened(true);
  return opened || active;
}

const SectionOpenedContext = createContext(true);

// Read by a section that is mounted from the start, because something outside it needs it (a
// command, a copy button), to hold back only what is costly.
export function useSectionOpened(): boolean {
  return useContext(SectionOpenedContext);
}

export function OpenedSection({
  active,
  keep = false,
  children,
}: {
  readonly active: boolean;
  // Mounted before it is opened; it asks `useSectionOpened` itself.
  readonly keep?: boolean;
  readonly children: ReactNode;
}): ReactElement | null {
  const opened = useOpened(active);
  if (!opened && !keep) return null;
  return <SectionOpenedContext value={opened}>{children}</SectionOpenedContext>;
}

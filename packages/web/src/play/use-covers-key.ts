import type { RefObject } from "react";
import { useLayoutEffect, useState } from "react";

// Whether the open summary drawer covers the rail's Make button: a window too narrow for
// both side by side. Then the drawer carries the button in its foot, as on a phone.
export function useCoversKey(
  root: RefObject<HTMLElement | null>,
  drawerHeading: RefObject<HTMLElement | null>,
  drawerOpen: boolean,
): boolean {
  const [coversKey, setCoversKey] = useState(false);
  useLayoutEffect(() => {
    if (!drawerOpen) return;
    const measure = (): void => {
      const drawer = drawerHeading.current?.closest('[data-slot="drawer"]');
      const key = root.current?.querySelector('[data-tour="play-start"]');
      const panel = drawer?.getBoundingClientRect();
      const button = key?.getBoundingClientRect();
      setCoversKey(
        panel !== undefined &&
          button !== undefined &&
          panel.left < button.right &&
          panel.right > button.left,
      );
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [root, drawerHeading, drawerOpen]);
  return coversKey;
}

import { useState } from "react";

// A select can hold hundreds of models or fonts; past a short list a filter box narrows it to
// the names typed, keeping the picked one in it.
export function useNameFilter<Item>(
  items: readonly Item[],
  nameOf: (item: Item) => string,
  picked: (item: Item) => boolean,
): {
  readonly filter: string;
  readonly setFilter: (filter: string) => void;
  readonly shown: readonly Item[];
  readonly noMatch: boolean;
} {
  const [filter, setFilter] = useState("");
  const words = filter.trim().toLowerCase();
  const matches = (item: Item): boolean => nameOf(item).toLowerCase().includes(words);
  return {
    filter,
    setFilter,
    shown: words === "" ? items : items.filter((item) => picked(item) || matches(item)),
    noMatch: words !== "" && !items.some(matches),
  };
}

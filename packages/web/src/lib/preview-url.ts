// A picture's small copy, for a grid (`edge/http/preview.ts`): the original's own address asked
// for `?preview=1`. Full size and downloads use the address as it is.
export function previewUrl(url: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}preview=1`;
}

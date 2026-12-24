// "Sun 5 Oct, 20:00" in this browser's time zone, as Studio's schedule shows it to you.
export function slotTime(iso: string): string {
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));
}

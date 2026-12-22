const dateOnly = /^\d{4}-\d{2}-\d{2}$/;

export function formatCalendarDate(
  value: Date | string,
  options?: Intl.DateTimeFormatOptions,
): string {
  if (typeof value === "string" && dateOnly.test(value)) {
    return new Date(value).toLocaleDateString("en-GB", { ...options, timeZone: "UTC" });
  }
  return new Date(value).toLocaleDateString("en-GB", options);
}

export function localDateString(date = new Date()): string {
  const year = String(date.getFullYear()).padStart(4, "0");
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function localDateOffsetString(daysOffset: number, baseDate = new Date()): string {
  const target = new Date(
    baseDate.getFullYear(),
    baseDate.getMonth(),
    baseDate.getDate() + daysOffset,
  );
  return localDateString(target);
}

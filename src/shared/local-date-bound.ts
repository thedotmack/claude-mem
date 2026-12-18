export const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function localDateBound(day: string, boundary: 'start' | 'end'): Date {
  const date = new Date(`${day}T00:00:00.000`);
  if (date.getDate() !== Number(day.slice(-2))) return new Date(NaN);
  // The last hour can repeat. Stop just before the next local midnight.
  return boundary === 'start' ? date : new Date(date.setHours(24, 0, 0, 0) - 1);
}

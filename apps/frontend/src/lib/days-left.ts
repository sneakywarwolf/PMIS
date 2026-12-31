/** Calendar days from today to a project's end date (stored as a date; negative once it has passed). */
export function daysLeft(endDate: string, now = new Date()): number {
  const [y, m, d] = endDate.slice(0, 10).split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86_400_000);
}

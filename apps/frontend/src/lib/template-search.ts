/** Whether every word typed is found in what a template is called or shown as: name, types, format and status. */
export function matchesSearch(search: string, shown: (string | null | undefined)[]): boolean {
  // Separators count as spaces, so "cert in web" finds "Cert-In" and "VAPT_Web".
  const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
  const text = plain(shown.filter(Boolean).join(' '));
  return plain(search).split(' ').every((word) => text.includes(word));
}

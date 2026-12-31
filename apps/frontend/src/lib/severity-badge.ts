// A severity badge is a solid block of the Admin's colour with black or white text, whichever reads better on it.
// Tinted text on a dark page could not be read for the darker colours (Critical's default among them).
const channel = (hex: string, at: number) => {
  const c = parseInt(hex.slice(at, at + 2), 16) / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
export const luminance = (hex: string) => 0.2126 * channel(hex, 1) + 0.7152 * channel(hex, 3) + 0.0722 * channel(hex, 5);
export const textOn = (hex: string) => (1.05 / (luminance(hex) + 0.05) >= (luminance(hex) + 0.05) / 0.05 ? '#ffffff' : '#000000');

export function solidBadge(colour: string) {
  const hex = /^#[0-9a-f]{6}$/i.test(colour) ? colour : '#6b7280';
  return { backgroundColor: hex, color: textOn(hex), borderColor: hex };
}

/** Text size for people who read small text with difficulty; kept on this phone only. */
export const textSizes = [
  { id: "normal", label: "Normal", px: 16 },
  { id: "large", label: "Büyük", px: 18 },
  { id: "xlarge", label: "Çok büyük", px: 20 },
] as const;
export type TextSize = (typeof textSizes)[number]["id"];
const KEY = "kb.textsize";

export function savedTextSize(): TextSize {
  try {
    const v = localStorage.getItem(KEY);
    return textSizes.some((t) => t.id === v) ? (v as TextSize) : "normal";
  } catch {
    return "normal";
  }
}

export function applyTextSize(size: TextSize = savedTextSize()) {
  document.documentElement.style.fontSize = `${textSizes.find((t) => t.id === size)!.px}px`;
  try {
    localStorage.setItem(KEY, size);
  } catch {
    /* only a convenience */
  }
}

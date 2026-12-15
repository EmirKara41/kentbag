import { Accessibility, Construction, Droplets, Footprints, Lamp, Snowflake, Trash, Trees, Zap, type LucideIcon } from "lucide-react";

/** One icon per category, used wherever a category is named (buttons, cards, the crew's job). */
export const categoryIcon: Record<string, LucideIcon> = {
  electricity: Zap,
  water: Droplets,
  waste: Trash,
  road: Construction,
  ice: Snowflake,
  lighting: Lamp,
  pavement: Footprints,
  accessibility: Accessibility,
  park: Trees,
};

export function CategoryIcon({ id, size = 22 }: { id: string; size?: number }) {
  const Icon = categoryIcon[id] ?? Construction;
  return <Icon size={size} strokeWidth={2.2} aria-hidden="true" />;
}

/**
 * The signature: a request number or a place name drawn as a blue enamel plate,
 * like the street and door-number plates on every Turkish building.
 */
export function Plate({ children, small = false }: { children: React.ReactNode; small?: boolean }) {
  return <span className={`plate ${small ? "small" : ""}`}>{children}</span>;
}

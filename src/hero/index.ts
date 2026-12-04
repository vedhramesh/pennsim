// Registry of hand-built landmarks and statues. Filled in by the individual builder modules.
import type { QuadData } from '../../shared/format';
import type { HeroBuilder, PlacementBuilder } from './types';

export const HERO_BUILDERS: Record<string, HeroBuilder> = {};
export const PLACEMENT_BUILDERS: Record<string, PlacementBuilder> = {};
/** Data the game hands to hero builders before chunks load (e.g. Franklin Field's turf center). */
export const heroHints: { fieldCenter?: [number, number]; quad?: QuadData; glbHeroes: Set<string>; glbStatues: Set<string> } = {
  glbHeroes: new Set(),
  glbStatues: new Set(),
};

export function registerHero(slug: string, b: HeroBuilder): void {
  HERO_BUILDERS[slug] = b;
}
export function registerPlacement(kind: string, b: PlacementBuilder): void {
  PLACEMENT_BUILDERS[kind] = b;
}

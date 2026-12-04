import type * as THREE from 'three';
import type { BuildingPart, ChunkData } from '../world/chunkData';
import type { ColBuilder, GeoBuilder } from '../world/GeoBuilder';
import type { LitBuilder } from '../world/LitBuilder';

export interface HeroContext {
  slug: string;
  name: string;
  chunk: ChunkData;
  parts: BuildingPart[];
  /** building-material geometry (walls with shader windows) */
  geo: GeoBuilder;
  /** vertex-colored geometry (roofs, towers, trim) */
  lit: LitBuilder;
  /** collision triangles */
  col: ColBuilder;
  seed: number;
  /** world y of local y = 0 (everything the builder makes is lifted by this): the lowest ground under the footprint */
  base: number;
  /** facade textures, if the asset pipeline produced any for this slug */
  facades: FacadeInfo[];
  /** extra objects (textured facade meshes etc.) added to the chunk */
  extras: THREE.Object3D[];
}

export interface FacadeInfo {
  url: string;
  /** compass direction the facade faces: 0 = north, 90 = east ... */
  facing: number;
  width: number;
  height: number;
  credit?: { author: string; license: string; licenseUrl?: string; source: string; title?: string };
}

export type HeroBuilder = (ctx: HeroContext) => void;

export interface PlacementContext {
  x: number;
  z: number;
  rot: number;
  label?: string;
  poly?: [number, number][];
  /** optional height profile (every 2 m along the length) */
  profile?: number[];
  /** optional openings, [from, to, side] triples (e.g. the bridge railing at a door) */
  gaps?: number[];
  lit: LitBuilder;
  col: ColBuilder;
  /** extra objects (e.g. textured meshes) */
  extras: THREE.Object3D[];
}

export type PlacementBuilder = (ctx: PlacementContext) => void;

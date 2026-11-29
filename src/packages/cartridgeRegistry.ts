import type { Project, SkillCartridge } from '../types/studio';
import { DRAMA_CARTRIDGE } from './skill-drama-package';
import { SHORT_DRAMA_CARTRIDGE } from './skill-short-drama-package';
import { COMMERCIAL_CARTRIDGE } from './skill-commercial-package';

export const OFFICIAL_CARTRIDGES: SkillCartridge[] = [
  DRAMA_CARTRIDGE,
  SHORT_DRAMA_CARTRIDGE,
  COMMERCIAL_CARTRIDGE,
];

/** Backward-compatible alias for all built-in official cartridges */
export const REGISTERED_CARTRIDGES: SkillCartridge[] = OFFICIAL_CARTRIDGES;

export function getCartridgeById(
  cartridgeId: string,
  extraPouchCartridges: SkillCartridge[] = []
): SkillCartridge {
  const all = [...OFFICIAL_CARTRIDGES, ...extraPouchCartridges];
  return (
    all.find((c) => c.manifest.id === cartridgeId) ??
    OFFICIAL_CARTRIDGES[0]
  );
}

/**
 * Resolves the exact cartridge active for a project (PRD 5.1, 5.7 & 6.1):
 * - Returns `null` when the project is in Bare Machine Mode (`cartridgeId === null`).
 * - Prefers the project's immutable `pinnedCartridgeSnapshot` so Pouch updates / new versions
 *   NEVER mutate an in-production project!
 * - Otherwise looks up matching `(cartridgeId, cartridgeVersion)` in official + user Pouch.
 */
export function resolveProjectCartridge(
  project: Project,
  pouchCartridges: SkillCartridge[] = OFFICIAL_CARTRIDGES
): SkillCartridge | null {
  if (!project.cartridgeId) return null;
  if (project.pinnedCartridgeSnapshot) {
    return project.pinnedCartridgeSnapshot;
  }
  const exact = pouchCartridges.find(
    (c) =>
      c.manifest.id === project.cartridgeId &&
      (!project.cartridgeVersion || c.manifest.version === project.cartridgeVersion)
  );
  if (exact) return exact;
  return (
    pouchCartridges.find((c) => c.manifest.id === project.cartridgeId) ??
    OFFICIAL_CARTRIDGES.find((c) => c.manifest.id === project.cartridgeId) ??
    null
  );
}

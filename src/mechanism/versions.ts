/**
 * INK-R79: the SolidCraft versions this systemiragian release was tested with (SolidCraftTestedVersions).
 * Only a tested systemiragian release changes these lists: no tool input, flag or environment variable reaches them.
 * Matching is exact, never a range.
 */
export interface TestedVersions {
  readonly cliVersions: readonly string[];
  readonly scFormatVersions: readonly string[];
}

export const TESTED_VERSIONS: TestedVersions = Object.freeze({
  cliVersions: Object.freeze(["0.77.0"]),
  scFormatVersions: Object.freeze(["solidcraft/107"]),
});

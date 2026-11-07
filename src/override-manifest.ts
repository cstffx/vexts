import type { ParseResult } from './parser.ts';

export type OverrideManifest = Record<string, string[]>;

/**
 * Construye un manifest de overrides agrupado por target.
 * Solo incluye overrides que están en el bundle.
 */
export function buildOverrideManifest(
  overridesByTarget: Map<string, string[]>,
  classNameToRecord: Map<string, ParseResult | null>
): OverrideManifest {
  const manifest: OverrideManifest = {};

  for (const [target, overrides] of overridesByTarget) {
    const includedOverrides = overrides.filter((ovr) => classNameToRecord.has(ovr));

    if (includedOverrides.length > 0) {
      manifest[target] = includedOverrides;
    }
  }

  return manifest;
}

/**
 * Información de manifest para desarrollo.
 */
export function formatManifestInfo(manifest: OverrideManifest): string {
  const entries = Object.entries(manifest);
  const totalTargets = entries.length;
  const totalOverrides = entries.reduce((sum, [, overrides]) => sum + overrides.length, 0);

  let info = `\n[bootstrap] Override Manifest:\n`;
  info += `  Targets: ${totalTargets}\n`;
  info += `  Total overrides: ${totalOverrides}\n`;

  for (const [target, overrides] of entries.slice(0, 5)) {
    info += `  ${target}: [${overrides.join(', ')}]\n`;
  }

  if (entries.length > 5) {
    info += `  ... y ${entries.length - 5} más\n`;
  }

  return info;
}

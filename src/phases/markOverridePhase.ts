import { logPhase } from './pipelinePhases.ts';
import { sep } from 'path';
import type { ParseResult } from '../parser.ts';

const overridesPattern = `${sep}overrides${sep}`;

function isOverrideFile(path: string): boolean {
  return path.indexOf(overridesPattern) >= 0;
}

/**
 * Marca archivos como overrides basado en ruta.
 */
export function markOverridePhase(fileRecords: (ParseResult | null)[], verbose = false): void {
  if (verbose) logPhase('mark-override', 'Marcando archivos de overrides...');
  for (const rec of fileRecords) {
    if (rec) {
      rec.isOverrides = isOverrideFile(rec.file);
    }
  }
}

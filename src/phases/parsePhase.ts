import { logPhase } from './pipelinePhases.ts';
import { parseFiles } from '../parser.ts';
import type { ParseResult } from '../parser.ts';
import { dumpRecords } from '../debug.ts';

export interface ParsePhaseResult {
  fileRecords: (ParseResult | null)[];
  astCount: number;
  pragmaCount: number;
}

/**
 * Fase 1: Parse
 * Lee todos los archivos del SDK y extrae metadata AST + pragma.
 */
export function parsePhase(allFiles: string[], verbose: boolean): ParsePhaseResult {
  if (verbose) logPhase('parse', 'Parseando archivos...');

  const fileRecords = parseFiles(allFiles);
  dumpRecords('parse', fileRecords);
  const astCount = fileRecords.filter((r) => r?.ast).length;
  const pragmaCount = fileRecords.filter((r) => r?.pragma).length;

  if (verbose) {
    console.log(`  ${astCount} archivos parseados (AST)`);
    console.log(`  ${pragmaCount} archivos parseados (pragmas)`);
  }

  return { fileRecords, astCount, pragmaCount };
}

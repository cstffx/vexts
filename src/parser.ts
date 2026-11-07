import fs from 'fs';
import { parseExtDefineFileAll, type ExtDefineConfig } from './ast.ts';
import { parsePragmaFile, type PragmaResult } from './pragma.ts';

export interface ParseResult {
  file: string;
  /**
   * Texto del archivo. Es el atributo más pesado del registro (~8 MB entre los ~700 archivos del SDK) y se libera
   * (`null`) en cuanto deja de hacer falta; ver `phases/enrichAndClean.ts`. Léelo con `sourceOf`, que falla con un
   * mensaje claro si ya se liberó.
   */
  source: string | null;
  /** Define principal (el primero de nivel superior). */
  ast: ExtDefineConfig | null;
  /** Defines adicionales de nivel superior en el mismo archivo. */
  extraAsts: ExtDefineConfig[];
  /** Clases de `Ext.require`/`syncRequire` literales del archivo (dependencias blandas). */
  runtimeRequires: string[];
  pragma: PragmaResult | null;
  /** Posición en el orden final del bundle; `null` si quedó fuera. Lo fija `assignOrderIndex` (filterPhase). */
  orderIndex: number | null;
  /*
   * Ciclo de vida de los campos de grafo (se crean vacíos en `parseFile` y se rellenan después; no hay un tipo
   * aparte porque el registro es el mismo objeto de principio a fin):
   *   - `hardDeps`/`softDeps`: los rellena `graphPhase` (AST + pragma + comodines + namespaces de alias). Desde ahí
   *     son de solo lectura; el grafo (`buildGraph`) y `PrimaryClassManager` los comparten sin copiarlos.
   *   - `isOverrides`: lo fija `markOverridePhase` según la ruta.
   *   - `overrides`: lo fija `graphPhase` en el registro de la clase objetivo.
   */
  hardDeps: Set<string>;
  softDeps: Set<string>;
  isOverrides: boolean;
  overrides?: (ParseResult | null)[];
}

/** `rec.source`, o error si ya se liberó: leerlo tarde es un bug de orden de fases, no un caso a tolerar. */
export function sourceOf(rec: ParseResult): string {
  if (rec.source === null) {
    throw new Error(`[parser] source ya liberado: ${rec.file} (se leyó después de su liberación)`);
  }
  return rec.source;
}

/** Todos los defines del archivo (principal + adicionales). */
export const allAsts = (rec: ParseResult): ExtDefineConfig[] => (rec.ast ? [rec.ast, ...rec.extraAsts] : []);

/**
 * Parsea un archivo JS/TS y extrae AST + pragmas.
 */
export function parseFile(filePath: string): ParseResult | null {
  let source: string;
  try {
    source = fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    console.warn(`[extjs-parser] Error leyendo ${filePath}:`, (e as Error).message);
    return null;
  }

  const { defines, runtimeRequires } = parseExtDefineFileAll(filePath, source);
  const pragma = parsePragmaFile(filePath, source);

  return {
    file: filePath,
    source,
    ast: defines[0] ?? null,
    extraAsts: defines.slice(1),
    runtimeRequires,
    pragma,
    orderIndex: null,
    hardDeps: new Set(),
    softDeps: new Set(),
    isOverrides: false,
  };
}

/**
 * Parsea múltiples archivos en paralelo.
 */
export function parseFiles(filePaths: string[]): (ParseResult | null)[] {
  return filePaths.map(parseFile);
}

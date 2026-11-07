import type { ParseResult } from '../parser.ts';

/**
 * Liberación de memoria del registro (`ParseResult`) del pipeline.
 *
 * Cada atributo pesado se anula en la etapa en que deja de ser necesario. Todas las etapas viven aquí para que el
 * "quién anula qué y cuándo" tenga un único sitio; el tipo de `source` (`string | null`) obliga a los lectores a
 * pasar por `sourceOf`, que falla con un error claro si se lee tras la liberación.
 *
 *   etapa                       anula                         por qué es seguro
 *   --------------------------  ----------------------------  ---------------------------------------------------
 *   releaseAfterGraph           ast, extraAsts, pragma        graphPhase ya volcó nombres y deps en el registro
 *   releaseAfterFilter          source de los descartados     orderIndex === null: nunca se concatenarán
 *   releaseAfterOrderedSources  source de los incluidos       orderedSourcesOf ya los copió a `orderedSources`
 *
 * No se anulan `hardDeps`/`softDeps`/`overrides` (plan 06, punto 4): medido, pesan ~0,3 MB frente a ~8 MB de
 * `source`, y los `dump*` de depuración los leen.
 */

/** Tras `graphPhase`: descarta ast y pragma, ya volcados al grafo. */
export function releaseAfterGraph(fileRecords: (ParseResult | null)[]): void {
  for (const rec of fileRecords) {
    if (!rec) continue;
    rec.ast = null;
    rec.extraAsts = [];
    rec.pragma = null;
  }
}

/**
 * Tras `filterPhase` (que ya leyó `source` en `collectSdkXtypeClosure` y `hardDeps` en los `dump*`): los registros
 * sin `orderIndex` quedaron fuera del bundle (tree-shaking o sin clase), así que su texto no se usará más.
 *
 * @returns cuántos registros liberó
 */
export function releaseAfterFilter(fileRecords: (ParseResult | null)[]): number {
  let released = 0;
  for (const rec of fileRecords) {
    if (!rec || rec.orderIndex !== null || rec.source === null) continue;
    rec.source = null;
    released++;
  }
  return released;
}

/**
 * Tras `orderedSourcesOf`: los registros incluidos ya tienen su texto en `orderedSources`, que es lo que usan
 * `concatPhase` y `saveCache`. Debe ejecutarse DESPUÉS de `orderedSourcesOf`, que falla si encuentra `source` nulo.
 *
 * @returns cuántos registros liberó
 */
export function releaseAfterOrderedSources(fileRecords: (ParseResult | null)[]): number {
  let released = 0;
  for (const rec of fileRecords) {
    if (!rec || rec.source === null) continue;
    rec.source = null;
    released++;
  }
  return released;
}

/** Nombre histórico de `releaseAfterGraph`. */
export const enrichAndClean = releaseAfterGraph;

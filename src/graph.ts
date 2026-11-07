import type { ParseResult } from './parser.ts';

export interface GraphNode {
  className: string;
  file: string;
  hardDeps: Set<string>;
  softDeps: Set<string>;
  override: string | null;
  alias?: string[];
  alternateClassName?: string[];
}

/**
 * Construye el grafo className → nodo a partir del índice de registros. Los nodos comparten (no copian) los
 * `hardDeps`/`softDeps` del registro, y `override`/`alias`/`alternateClassName` salen de su `ast`: si el registro ya
 * pasó por `releaseAfterGraph` (ast nulo), esos tres campos quedan vacíos, y las dependencias siguen intactas.
 */
export function buildGraph(classNameToRecord: Map<string, ParseResult | null>): Map<string, GraphNode> {
  const graph = new Map<string, GraphNode>();
  for (const [className, rec] of classNameToRecord) {
    if (!rec) continue;
    graph.set(className, {
      className,
      file: rec.file,
      hardDeps: rec.hardDeps,
      softDeps: rec.softDeps,
      override: rec.ast?.override || null,
      alias: rec.ast?.alias,
      alternateClassName: rec.ast?.alternateClassName,
    });
  }
  return graph;
}

/**
 * Valida que todas las dependencias en el grafo están definidas.
 */
export function validateGraph(graph: Map<string, GraphNode>): string[] {
  const warnings: string[] = [];

  for (const [className, node] of graph) {
    for (const dep of node.hardDeps) {
      if (!graph.has(dep)) {
        warnings.push(`[graph] Hard-dep "${dep}" de "${className}" no está definida en el SDK`);
      }
    }

    for (const dep of node.softDeps) {
      if (!graph.has(dep)) {
        warnings.push(`[graph] Soft-dep "${dep}" de "${className}" no está definida en el SDK`);
      }
    }
  }

  return warnings;
}

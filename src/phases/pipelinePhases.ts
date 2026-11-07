/**
 * Fases numeradas del pipeline, en orden de ejecución. Los logs `[n/N]` salen de esta lista, así que añadir o
 * reordenar una fase no deja la numeración inconsistente. Las liberaciones de memoria (`enrichAndClean.ts`) no son
 * fases: son limpieza entre ellas.
 */
export const PIPELINE_PHASES = ['parse', 'mark-override', 'graph', 'filter', 'concat'] as const;

export type PipelinePhase = (typeof PIPELINE_PHASES)[number];

/** `[bundle] [n/N] <mensaje>` con la posición de la fase en {@link PIPELINE_PHASES}. */
export function logPhase(phase: PipelinePhase, message: string): void {
  console.log(`[bundle] [${PIPELINE_PHASES.indexOf(phase) + 1}/${PIPELINE_PHASES.length}] ${message}`);
}

/**
 * Mapa de posiciones para el bundle (plan 08, sourcemap).
 *
 * Las etapas que borran texto (`stripDebugBlocks`, `stripAllComments`) no conservan posiciones. En vez de
 * reconstruir el texto con una librería de edición, cada etapa describe lo que hizo como una lista de
 * "runs": tramos de texto conservado, `{out, src, len}` (el tramo `[out, out+len)` del resultado es
 * idéntico a `[src, src+len)` de la entrada). El texto insertado (p. ej. el espacio que sustituye a un
 * comentario de bloque) no pertenece a ningún run, así que queda sin mapear. Los runs de varias etapas se
 * componen, y de ahí sale el mapa V3 "concatenado → archivos originales".
 */

export interface Run {
  /** Inicio del tramo en el texto resultante. */
  out: number;
  /** Inicio del mismo tramo en el texto de entrada. */
  src: number;
  len: number;
}

/** Edición sobre el texto de entrada: se reemplaza `[start, end)` por `insertLength` caracteres nuevos. */
export interface Edit {
  start: number;
  end: number;
  insertLength: number;
}

export interface SourceMapV3 {
  version: 3;
  file?: string;
  sources: string[];
  sourcesContent?: string[];
  names: string[];
  mappings: string;
}

/** Texto sin cambios: un único run que cubre todo. */
export function identityRuns(length: number): Run[] {
  return length === 0 ? [] : [{ out: 0, src: 0, len: length }];
}

/** Runs resultantes de aplicar ediciones ordenadas y sin solaparse a un texto de `length` caracteres. */
export function runsAfterEdits(length: number, edits: Edit[]): Run[] {
  const runs: Run[] = [];
  let cursorIn = 0;
  let cursorOut = 0;
  for (const edit of edits) {
    const kept = edit.start - cursorIn;
    if (kept > 0) runs.push({ out: cursorOut, src: cursorIn, len: kept });
    cursorOut += Math.max(kept, 0) + edit.insertLength;
    cursorIn = edit.end;
  }
  if (length > cursorIn) runs.push({ out: cursorOut, src: cursorIn, len: length - cursorIn });
  return runs;
}

/**
 * Compone dos transformaciones consecutivas: `first` lleva del texto intermedio al original y `second`
 * del resultado final al intermedio. Devuelve final → original.
 */
export function composeRuns(first: Run[], second: Run[]): Run[] {
  const composed: Run[] = [];
  let i = 0;
  for (const run of second) {
    const midEnd = run.src + run.len;
    while (i < first.length && first[i].out + first[i].len <= run.src) i++;
    for (let j = i; j < first.length && first[j].out < midEnd; j++) {
      const from = Math.max(run.src, first[j].out);
      const to = Math.min(midEnd, first[j].out + first[j].len);
      if (to <= from) continue;
      composed.push({ out: run.out + (from - run.src), src: first[j].src + (from - first[j].out), len: to - from });
    }
  }
  return composed;
}

/** Posición inicial de cada línea (la primera siempre es 0). */
export function lineStarts(text: string): number[] {
  const starts = [0];
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) starts.push(i + 1);
  return starts;
}

/** Índice de la línea que contiene `pos` (búsqueda binaria sobre `lineStarts`). */
function lineOf(starts: number[], pos: number): number {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= pos) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encodeVlq(value: number): string {
  let v = value < 0 ? ((-value) << 1) | 1 : value << 1;
  let encoded = '';
  do {
    let digit = v & 31;
    v >>>= 5;
    if (v > 0) digit |= 32;
    encoded += BASE64[digit];
  } while (v > 0);
  return encoded;
}

/** Un archivo ya concatenado: su texto original, el texto tras las etapas de limpieza y cómo se corresponden. */
export interface MappedFile {
  /** Nombre que verá DevTools (ruta relativa con `/`). */
  name: string;
  original: string;
  /** Texto del archivo tal como entró en el bundle. */
  emitted: string;
  /** Runs emitted → original. */
  runs: Run[];
  /** Línea (base 0) del bundle donde empieza `emitted`. */
  firstLine: number;
}

/**
 * Construye el mapa V3 "concatenado → originales". Granularidad: un segmento al inicio de cada tramo
 * conservado y al inicio de cada línea dentro de él. Las columnas de una línea editada (un comentario de
 * bloque quitado a mitad de línea) quedan exactas en el borde de la edición; dentro de un tramo continuo
 * el consumidor resuelve al segmento anterior, así que la línea es siempre exacta y la columna aproximada.
 */
export function buildConcatMap(files: MappedFile[], file?: string): SourceMapV3 {
  const lines: string[][] = [];
  let prevSource = 0;
  let prevLine = 0;
  let prevCol = 0;

  files.forEach((f, sourceIndex) => {
    const originalStarts = lineStarts(f.original);
    const emittedStarts = lineStarts(f.emitted);

    const lastGenCol = new Map<number, number>();
    const emit = (out: number, src: number): void => {
      const genLineInFile = lineOf(emittedStarts, out);
      const genLine = f.firstLine + genLineInFile;
      const genCol = out - emittedStarts[genLineInFile];
      const origLine = lineOf(originalStarts, src);
      const origCol = src - originalStarts[origLine];
      while (lines.length <= genLine) lines.push([]);
      const segments = lines[genLine];
      const lastCol = lastGenCol.get(genLine) ?? 0;
      segments.push(
        encodeVlq(genCol - lastCol) +
          encodeVlq(sourceIndex - prevSource) +
          encodeVlq(origLine - prevLine) +
          encodeVlq(origCol - prevCol),
      );
      lastGenCol.set(genLine, genCol);
      prevSource = sourceIndex;
      prevLine = origLine;
      prevCol = origCol;
    };

    for (const run of f.runs) {
      emit(run.out, run.src);
      // Inicio de cada línea que empieza estrictamente dentro del tramo.
      for (let l = lineOf(emittedStarts, run.out) + 1; l < emittedStarts.length && emittedStarts[l] < run.out + run.len; l++) {
        emit(emittedStarts[l], run.src + (emittedStarts[l] - run.out));
      }
    }
  });

  const map: SourceMapV3 = {
    version: 3,
    sources: files.map((f) => f.name),
    names: [],
    mappings: lines.map((segments) => segments.join(',')).join(';'),
  };
  if (file) map.file = file;
  return map;
}

/**
 * Añade `sourcesContent` (el texto original de cada archivo), buscándolo por nombre: tras componer con esbuild
 * el orden de `sources` no tiene por qué coincidir con el de entrada. Se hace al final porque meter el contenido
 * en la entrada de esbuild encarece la minificación (~+500 ms con el SDK completo).
 */
export function withSourcesContent(map: SourceMapV3, files: MappedFile[]): SourceMapV3 {
  const byName = new Map(files.map((f) => [f.name, f.original]));
  return { ...map, sourcesContent: map.sources.map((name) => byName.get(name) ?? '') };
}

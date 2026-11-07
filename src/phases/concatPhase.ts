import {transformSync} from 'esbuild';
import { logPhase } from './pipelinePhases.ts';
import { parse } from 'acorn';
import { sourceOf, type ParseResult } from '../parser.ts';
import { buildConcatMap, composeRuns, identityRuns, runsAfterEdits, withSourcesContent, type MappedFile, type Run, type SourceMapV3 } from '../sourcemap.ts';

export interface ConcatPhaseResult {
  code: string;
  /** Mapa V3 del código emitido hacia los archivos originales del SDK; `null` si no se pidió. */
  map: SourceMapV3 | null;
}

/** Modos de salida soportados. Hoy solo 'eval'; 'module' queda para una fase posterior. */
export type OutputMode = 'eval';

/**
 * Emisor: convierte el código concatenado del SDK en el módulo ESM final.
 * Cada modo de salida implementa esta interfaz, así el resto del pipeline no cambia.
 */
export interface Emitter {
  readonly mode: OutputMode;
  /** `withSourceMap`: añade al código evaluado una referencia a `__EXTJS_SOURCEMAP_URL__` (la declara quien incrusta el módulo). */
  emit(bundle: string, withSourceMap?: boolean): string;
}

/** Nombre de la constante que el plugin declara antes del módulo con la URL del mapa (ver `index.ts`). */
export const SOURCEMAP_URL_VAR = '__EXTJS_SOURCEMAP_URL__';

const evalEmitter: Emitter = {
  mode: 'eval',
  emit(bundle: string, withSourceMap: boolean = false): string {
    const serializedCode = JSON.stringify(bundle);
    // Sin la declaración externa de la constante, `typeof` evita el ReferenceError y no se añade el comentario.
    const mapComment = withSourceMap
      ? ` + (typeof ${SOURCEMAP_URL_VAR} === "string" ? "\\n//# sourceMappingURL=" + ${SOURCEMAP_URL_VAR} : "")`
      : '';
    return `
const __EXTJS_BUNDLE__ = ${serializedCode};

(0, eval)(__EXTJS_BUNDLE__ + "\\n//# sourceURL=virtual-extjs-bundle.js"${mapComment});

export default typeof window !== 'undefined' ? window.Ext : globalThis.Ext;
`.trim();
  },
};

const EMITTERS: Record<OutputMode, Emitter> = {
  eval: evalEmitter,
};

export function getEmitter(mode: OutputMode): Emitter {
  const emitter = EMITTERS[mode];
  if (!emitter) throw new Error(`[bundle] output no soportado: ${mode}`);
  return emitter;
}

export function orderedSourcesOf(fileRecords: (ParseResult | null)[]): Array<[string, string]> {
  const ordered = fileRecords
    .filter((r): r is ParseResult => r !== null && r.orderIndex !== null)
    .sort((a, b) => (a.orderIndex as number) - (b.orderIndex as number));

  const seen = new Set<string>();
  const sources: Array<[string, string]> = [];
  for (const rec of ordered) {
    if (seen.has(rec.file)) continue;
    seen.add(rec.file);
    sources.push([rec.file, sourceOf(rec)]);
  }
  return sources;
}

interface Comment {
  type: string;
  value: string;
  start: number;
  end: number;
}

const ACORN_OPTIONS = { ecmaVersion: 2020 as const, sourceType: 'script' as const, locations: false };

/**
 * Devuelve el rango [inicio, fin) de la línea donde está un comentario,
 * incluyendo el salto de línea final. Solo se aceptan comentarios que ocupan
 * su propia línea (sin código antes ni después).
 */
function lineRangeOf(source: string, c: Comment): [number, number] | null {
  const lineStart = source.lastIndexOf('\n', c.start - 1) + 1;
  const before = source.slice(lineStart, c.start);
  if (before.trim() !== '') return null;
  let lineEnd = source.indexOf('\n', c.end);
  if (lineEnd === -1) lineEnd = source.length;
  else lineEnd += 1;
  const after = source.slice(c.end, lineEnd).trim();
  if (after !== '') return null;
  return [lineStart, lineEnd];
}

/**
 * Elimina los bloques `//<debug>` ... `//</debug>` del SDK.
 *
 * Los marcadores son comentarios, así que se localizan con acorn (`onComment`)
 * y no con búsqueda de texto. El resultado se vuelve a parsear: si el corte
 * deja el archivo inválido, o los marcadores están desbalanceados, se devuelve
 * el contenido original sin cambios.
 */
export function stripDebugBlocks(content: string): string {
  return stripDebugBlocksMapped(content).code;
}

/** Texto de una etapa de limpieza y los tramos de la entrada que conserva (ver `sourcemap.ts`). */
export interface Stripped {
  code: string;
  /** Runs resultado → entrada. */
  runs: Run[];
}

/** Como {@link stripDebugBlocks}, pero devuelve además qué tramos de la entrada se conservaron. */
export function stripDebugBlocksMapped(content: string): Stripped {
  const unchanged: Stripped = { code: content, runs: identityRuns(content.length) };
  if (!content.includes('<debug>')) return unchanged;

  const comments: Comment[] = [];
  try {
    parse(content, {
      ...ACORN_OPTIONS,
      onComment: (_block: boolean, text: string, start: number, end: number) => {
        comments.push({ type: 'Line', value: text, start, end });
      },
    } as any);
  } catch {
    return unchanged;
  }

  const ranges: Array<[number, number]> = [];
  let open: [number, number] | null = null;

  for (const c of comments) {
    const marker = c.value.trim();
    if (marker !== '<debug>' && marker !== '</debug>') continue;
    const range = lineRangeOf(content, c);
    if (!range) continue;

    if (marker === '<debug>') {
      if (open) return unchanged; // apertura anidada: no se arriesga
      open = range;
    } else {
      if (!open) return unchanged; // cierre sin apertura
      ranges.push([open[0], range[1]]);
      open = null;
    }
  }
  if (open) return unchanged; // apertura sin cierre
  if (ranges.length === 0) return unchanged;

  let result = '';
  let cursor = 0;
  for (const [from, to] of ranges) {
    result += content.slice(cursor, from);
    cursor = to;
  }
  result += content.slice(cursor);

  try {
    parse(result, ACORN_OPTIONS as any);
  } catch {
    return unchanged; // el corte rompió la sintaxis: conservar el original
  }
  const runs = runsAfterEdits(content.length, ranges.map(([start, end]) => ({ start, end, insertLength: 0 })));
  return { code: result, runs };
}

const ALL_COMMENTS_OPTIONS = { ecmaVersion: 'latest' as const, sourceType: 'script' as const, locations: false };

/**
 * Elimina todos los comentarios (`//` y `/* *\/`) de un archivo del SDK.
 *
 * Los comentarios se localizan con acorn, así que no se confunde contenido de
 * strings, template literals o expresiones regulares que parezca comentario.
 * Un comentario de bloque se reemplaza por un espacio (o por un salto de línea
 * si contenía uno) para no unir tokens que estaban separados. El resultado se
 * vuelve a parsear: si queda inválido, se devuelve el contenido original.
 */
export function stripAllComments(content: string): string {
  return stripAllCommentsMapped(content).code;
}

/** Como {@link stripAllComments}, pero devuelve además qué tramos de la entrada se conservaron. */
export function stripAllCommentsMapped(content: string): Stripped {
  const unchanged: Stripped = { code: content, runs: identityRuns(content.length) };
  const comments: Array<Comment & { block: boolean }> = [];
  try {
    parse(content, {
      ...ALL_COMMENTS_OPTIONS,
      onComment: (block: boolean, text: string, start: number, end: number) => {
        comments.push({ type: block ? 'Block' : 'Line', value: text, start, end, block });
      },
    } as any);
  } catch {
    console.warn('[bundle] stripComments: no se pudo parsear un archivo; se conserva sin cambios');
    return unchanged;
  }
  if (comments.length === 0) return unchanged;

  let result = '';
  let cursor = 0;
  for (const c of comments) {
    result += content.slice(cursor, c.start);
    if (c.block) result += /\n/.test(c.value) ? '\n' : ' ';
    cursor = c.end;
  }
  result += content.slice(cursor);

  try {
    parse(result, ALL_COMMENTS_OPTIONS as any);
  } catch {
    console.warn('[bundle] stripComments: el resultado no es válido; se conserva sin cambios');
    return unchanged;
  }
  const runs = runsAfterEdits(
    content.length,
    comments.map((c) => ({ start: c.start, end: c.end, insertLength: c.block ? 1 : 0 })),
  );
  return { code: result, runs };
}

/**
 * Minifica el script concatenado (camino B del plan 08): solo espacios y sintaxis.
 * Por defecto no se renombran identificadores (ver `minifyIdentifiers`): Ext resuelve nombres de clases, métodos y configs como strings.
 * Sin `format`, esbuild trata la entrada como script (modo sloppy), igual que el eval indirecto.
 */
function minifyScript(
  code: string,
  verbose: boolean,
  minifyIdentifiers: boolean,
  inputMap: SourceMapV3 | null
): { code: string; map: SourceMapV3 | null } {
  // esbuild compone solo: si la entrada termina en un `sourceMappingURL` inline, su mapa de salida ya apunta a los originales.
  const input = inputMap ? `${code}\n//# sourceMappingURL=data:application/json;base64,${Buffer.from(JSON.stringify(inputMap)).toString('base64')}` : code;
  const result = transformSync(input, {
    minifyWhitespace: true,
    minifySyntax: true,
    // Solo renombra variables locales: los globales (Ext, Ext.*) y las propiedades no se tocan.
    minifyIdentifiers,
    target: 'es2020',
    legalComments: 'none',
    ...(inputMap ? { sourcemap: 'external' as const, sourcefile: 'virtual-extjs-bundle.js' } : {}),
  });
  if (verbose) {
    console.log(`[bundle] ✓ Minificado: ${Math.round(code.length / 1024)} KB → ${Math.round(result.code.length / 1024)} KB`);
  }
  return { code: result.code, map: inputMap ? (JSON.parse(result.map) as SourceMapV3) : null };
}

/** Nombre estable para DevTools: ruta desde `node_modules/` (sin la ruta absoluta de la máquina). */
export function sourceNameOf(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const marker = normalized.lastIndexOf('node_modules/');
  if (marker !== -1) return normalized.slice(marker + 'node_modules/'.length);
  return normalized.split('/').slice(-2).join('/');
}

function concatenateSources(
  sources: Array<[string, string]>,
  verbose: boolean,
  stripDebug: boolean,
  stripComments: boolean,
  track: boolean
): { code: string; files: MappedFile[] | null } {
  let concatenated = '';
  let totalBytes = 0;
  let linesSoFar = 0;
  const files: MappedFile[] | null = track ? [] : null;

  for (const [filePath, rawContent] of sources) {
    let content = rawContent;
    let runs: Run[] | null = null;
    if (stripDebug) {
      const stripped = stripDebugBlocksMapped(content);
      content = stripped.code;
      runs = stripped.runs;
    }
    if (stripComments) {
      const stripped = stripAllCommentsMapped(content);
      content = stripped.code;
      runs = runs ? composeRuns(runs, stripped.runs) : stripped.runs;
    }
    if (files) {
      files.push({
        name: sourceNameOf(filePath),
        original: rawContent,
        emitted: content,
        runs: runs ?? identityRuns(content.length),
        firstLine: linesSoFar,
      });
    }
    const piece = content + (!content.endsWith(';') && !content.endsWith('\n') ? ';\n' : '\n');
    concatenated += piece;
    if (files) for (let i = piece.indexOf('\n'); i !== -1; i = piece.indexOf('\n', i + 1)) linesSoFar++;
    totalBytes += content.length;
  }

  if (verbose) {
    console.log(`[bundle] ✓ Concatenado: ${sources.length} archivos, ${Math.round(totalBytes / 1024)} KB`);
  }

  return { code: concatenated, files };
}

/**
 * Fase 5: Concatena archivos del SDK en orden final y genera módulo ESM.
 * Incluye overrides inmediatamente después de su target.
 */
export function concatPhase(
  sources: Array<[string, string]>,
  verbose: boolean,
  stripDebug: boolean = true,
  output: OutputMode = 'eval',
  stripComments: boolean = false,
  minify: boolean = false,
  minifyIdentifiers: boolean = false,
  sourcemap: boolean = false
): ConcatPhaseResult {
  if (verbose) {
    logPhase('concat', `Concatenando archivos (stripDebug=${stripDebug}, stripComments=${stripComments}, output=${output})...`);
  }

  const concat = concatenateSources(sources, verbose, stripDebug, stripComments, sourcemap);
  let concatenated = concat.code;
  let map: SourceMapV3 | null = concat.files ? buildConcatMap(concat.files, 'virtual-extjs-bundle.js') : null;
  if (minify) {
    const minified = minifyScript(concatenated, verbose, minifyIdentifiers, map);
    concatenated = minified.code;
    map = minified.map;
  }
  if (map && concat.files) map = withSourcesContent(map, concat.files);
  const moduleCode = getEmitter(output).emit(concatenated, map !== null);

  if (verbose) {
    console.log(`[bundle] ✓ Módulo ESM generado`);
    console.log(`[bundle] Tamaño final (módulo): ${Math.round(moduleCode.length / 1024)} KB`);
  }

  return { code: moduleCode, map };
}

// Fase 04 del plan de estilos: orden de los ficheros de `etc` (como Cmd: solo lo alcanzable desde `all.scss`)
// y compilación con Dart Sass. El ensamblado es: prólogo de Cmd y Fashion → definiciones de todos los ficheros →
// bloque hoisted de `dynamic()` → resto de cada fichero. La selección por clases y la caché llegan en la fase 05.
import fs from 'node:fs';
import path from 'node:path';
import { maskComments, scanScss } from './scss-scan.ts';
import { createCompassImporter } from './compass-importer.ts';
import { cmdFunctions } from './cmd.ts';
import { FashionRuntime, FASHION_PROLOGUE, type SassApi } from './fashion.ts';
import { hoistDynamics, type StyleSource } from './dynamic.ts';

export interface ImportOrder {
    /** Ficheros SCSS en orden de carga (dependencias antes que quien las importa). */
    files: string[];
    /** Extensiones `.js` de Fashion que se importan. */
    js: string[];
    /** Imports `compass/...` (los sirve el importador de la fase 03). */
    compass: string[];
}

/** Resuelve `@import` relativos como Sass (`x.scss`, `_x.scss`, `x`) desde el fichero que importa. */
function resolveRelative(from: string, url: string): string | null {
    const base = path.resolve(path.dirname(from), url);
    const dir = path.dirname(base);
    const name = path.basename(base);
    const candidates = [base, base + '.scss', path.join(dir, '_' + name + '.scss')];
    for (const c of candidates) {
        if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    }
    return null;
}

/** Orden de carga de `entry` siguiendo sus `@import` (post-orden, sin repetir). */
export function importOrder(entry: string): ImportOrder {
    const files: string[] = [];
    const js: string[] = [];
    const compass: string[] = [];
    const seen = new Set<string>();
    const visit = (file: string) => {
        if (seen.has(file)) return;
        seen.add(file);
        const text = fs.readFileSync(file, 'utf8');
        // Solo imports de nivel de fichero y fuera de comentarios (el mismo escáner que usa el ensamblado).
        for (const item of scanScss(maskComments(text), file)) {
            if (item.kind !== 'import') continue;
            for (const u of item.urls) {
                if (u === 'compass' || u.startsWith('compass/')) {
                    if (!compass.includes(u)) compass.push(u);
                } else if (u.endsWith('.js')) {
                    const f = resolveRelative(file, u);
                    if (!f) throw new Error(`[styles] ${file}: no encuentro el módulo '${u}'`);
                    if (!js.includes(f)) js.push(f);
                } else {
                    const f = resolveRelative(file, u);
                    if (!f) throw new Error(`[styles] ${file}: no encuentro el fichero '${u}'`);
                    visit(f);
                }
            }
        }
        files.push(file);
    };
    visit(path.resolve(entry));
    return { files, js, compass };
}

export interface CompileOptions {
    /** Módulo `sass` (o `sass-embedded`): se pasa desde fuera para no depender de él al cargar vext. */
    sass: any;
    /** Ficheros en orden de cascada (`importOrder` de cada paquete, luego `var` y `src`). */
    sources: StyleSource[];
    /** Módulos `.js` de Fashion que el SDK importa (se cargan antes de compilar). */
    jsFiles: string[];
    /** Directorios `resources` de la cadena de paquetes (para `theme_image_exists`). */
    resourceDirs?: string[];
    /** Valores de Cmd por defecto (`$current-resource-root`, `$output-paths`…), en SCSS. */
    prologue?: string;
    /** Motivo de inclusión de un fichero (p. ej. la clase que lo seleccionó); se añade a los mensajes de error. */
    describe?: (file: string) => string | undefined;
}

export interface CompileResult {
    css: string;
    warnings: string[];
    /** Entrada generada (útil para depurar). */
    entry: string;
}

/** Tramo de la entrada generada y fichero del que procede (para mapear errores de Sass al fichero real). */
export interface EntrySegment {
    /** Línea (1-based) en la que empieza el tramo dentro de la entrada. */
    line: number;
    lines: number;
    /** Fichero de origen; `null` para el prólogo y el bloque hoisted. */
    path: string | null;
    /** `rest` conserva las líneas del original (línea real = línea del tramo); `defs` no. */
    kind: 'prologue' | 'defs' | 'hoisted' | 'rest';
}

/** Ensambla la entrada SCSS a partir de las fuentes ya ordenadas. */
export function assembleEntry(
    sources: StyleSource[],
    opts: { prologue?: string } = {},
): { entry: string; compass: string[]; warnings: string[]; segments: EntrySegment[] } {
    const hoisted = hoistDynamics(sources);
    const compass = [...new Set(hoisted.sources.flatMap((s) => s.imports.flatMap((i) => i.urls)).filter((u) => u === 'compass' || u.startsWith('compass/')))];
    const head = compass.map((u) => `@import '${u}';`).join('\n');
    const prologue = opts.prologue ?? "$current-resource-root: '' !default;\n$output-paths: null !default;\n";
    const parts: Array<{ text: string; path: string | null; kind: EntrySegment['kind'] }> = [
        { text: head, path: null, kind: 'prologue' },
        { text: prologue, path: null, kind: 'prologue' },
        { text: FASHION_PROLOGUE, path: null, kind: 'prologue' },
        ...hoisted.sources.map((s) => ({ text: s.defs, path: s.path, kind: 'defs' as const })),
        { text: hoisted.hoisted, path: null, kind: 'hoisted' },
        // Un fichero puede acabar sin `;` (Sass lo admite al final de fichero, no al concatenar): el `;` suelto es inocuo.
        ...hoisted.sources.map((s) => ({ text: s.rest + '\n;', path: s.path, kind: 'rest' as const })),
    ];
    const segments: EntrySegment[] = [];
    let line = 1;
    for (const p of parts) {
        const lines = p.text.split('\n').length;
        segments.push({ line, lines, path: p.path, kind: p.kind });
        line += lines;
    }
    return { entry: parts.map((p) => p.text).join('\n'), compass, warnings: hoisted.warnings, segments };
}

/** Traduce un error de Sass (línea de la entrada generada) al fichero real y a su línea cuando se conoce. */
export function locateError(e: any, segments: EntrySegment[], describe?: (file: string) => string | undefined): Error {
    const msg = String(e?.sassMessage ?? e?.message ?? e).split('\n')[0];
    const line: number | undefined = e?.span?.start?.line !== undefined ? e.span.start.line + 1 : undefined;
    const seg = line === undefined ? undefined : segments.find((s) => line >= s.line && line < s.line + s.lines);
    let where = '';
    if (seg?.path) {
        where = seg.kind === 'rest' ? `${seg.path}:${line! - seg.line + 1}` : `${seg.path} (definición de función/mixin)`;
    } else if (seg?.kind === 'hoisted') where = 'bloque de variables dynamic()';
    else if (seg) where = 'prólogo';
    const why = seg?.path ? describe?.(seg.path) : undefined;
    const err = new Error(`[styles] ${msg}${where ? `\n  en ${where}` : ''}${why ? `\n  incluido por ${why}` : ''}`);
    (err as any).cause = e;
    return err;
}

/** Compila las fuentes con Dart Sass, con las funciones de Fashion y de Cmd. */
export async function compileStyles(opts: CompileOptions): Promise<CompileResult> {
    const sass = opts.sass as SassApi & { compileStringAsync: (src: string, o: object) => Promise<{ css: string }> };
    const { entry, warnings, segments } = assembleEntry(opts.sources, { prologue: opts.prologue });

    const runtime = new FashionRuntime();
    for (const file of opts.jsFiles) runtime.load(fs.readFileSync(file, 'utf8'), file);
    const functions = {
        ...runtime.sassFunctions(sass),
        ...cmdFunctions(sass, opts.resourceDirs ?? []),
    };
    const log: string[] = [...warnings];
    try {
        const result = await sass.compileStringAsync(entry, {
            importers: [createCompassImporter()],
            functions,
            logger: {
                warn: (msg: string) => log.push(msg.split('\n')[0]),
                debug: () => {},
            },
            silenceDeprecations: ['import', 'global-builtin', 'slash-div', 'color-functions', 'function-units', 'if-function'],
        });
        return { css: result.css, warnings: log, entry };
    } catch (e) {
        throw locateError(e, segments, opts.describe);
    }
}

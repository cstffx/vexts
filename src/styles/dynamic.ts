// Fase 04 del plan de estilos: emulación de `dynamic()` de Fashion sobre Dart Sass.
// Semántica (documentación oficial de Sencha, ver plan): las variables dynamic se asignan en orden de cascada
// (gana la última declaración), se evalúan con enlace tardío según sus dependencias y Fashion las eleva al
// principio. Aquí: se elige el valor final de cada variable, se promueven las normales que una dynamic usa,
// se ordenan topológicamente y se emiten en un bloque único que el ensamblado coloca tras las funciones.
import { blankRanges, matchParen, maskComments, normName, scanScss, type AssignItem, type BlockItem, type ImportItem, type ScssItem } from './scss-scan.ts';

export interface StyleSource {
    path: string;
    text: string;
}

export interface HoistedSource {
    path: string;
    /** Solo `@function` y `@mixin` del fichero (van primero en el ensamblado). */
    defs: string;
    /** Resto del fichero, sin definiciones, sin imports y sin las asignaciones hoisted (mismas líneas). */
    rest: string;
    /** Imports de nivel de fichero (`@import`), por si el ensamblado los necesita. */
    imports: ImportItem[];
}

export interface HoistResult {
    /** Bloque ordenado de asignaciones `$x: expr;` (dynamic y promovidas). */
    hoisted: string;
    sources: HoistedSource[];
    /** Variables dynamic declaradas en el código. */
    dynamic: string[];
    /** Variables normales promovidas porque una dynamic las usa. */
    promoted: string[];
    /** Avisos (equivalen al `@warn` de Fashion sobre promociones). */
    warnings: string[];
}

interface Resolved {
    expr: string;
    dynamic: boolean;
    from: string;
}

/** Quita el contenido literal de las cadenas, pero conserva el de las interpolaciones `#{...}` (que sí leen variables). */
export function stripStrings(expr: string): string {
    let out = '';
    let i = 0;
    while (i < expr.length) {
        const c = expr[i];
        if (c !== '"' && c !== "'") {
            out += c;
            i++;
            continue;
        }
        i++;
        while (i < expr.length && expr[i] !== c) {
            if (expr[i] === '\\') {
                i += 2;
            } else if (expr[i] === '#' && expr[i + 1] === '{') {
                let depth = 0;
                let j = i + 1;
                for (; j < expr.length; j++) {
                    if (expr[j] === '{') depth++;
                    else if (expr[j] === '}' && --depth === 0) break;
                }
                out += ' ' + stripStrings(expr.slice(i + 2, j)) + ' ';
                i = j + 1;
            } else {
                i++;
            }
        }
        i++;
    }
    return out;
}

/** Divide por comas de nivel 0 (respeta paréntesis y cadenas). */
function splitTop(text: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let last = 0;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (c === '"' || c === "'") {
            for (i++; i < text.length && text[i] !== c; i++) if (text[i] === '\\') i++;
        } else if (c === '(') depth++;
        else if (c === ')') depth--;
        else if (c === ',' && depth === 0) {
            parts.push(text.slice(last, i));
            last = i + 1;
        }
    }
    parts.push(text.slice(last));
    return parts;
}

/**
 * Expresiones de un `@function` que leen variables globales y nombres que son locales (parámetros, asignaciones
 * y variables de `@each`/`@for`). Los valores por defecto de los parámetros son expresiones que sí cuentan.
 */
function fnParts(fnText: string): { exprs: string[]; locals: Set<string> } {
    const masked = maskComments(fnText);
    const open = masked.indexOf('(');
    const brace = masked.indexOf('{');
    const locals = new Set<string>();
    const exprs: string[] = [];
    let body = masked;
    if (open >= 0 && (brace < 0 || open < brace)) {
        const close = matchParen(masked, open);
        if (close > 0) {
            for (const p of splitTop(masked.slice(open + 1, close))) {
                const m = /^\s*\$([\w-]+)\s*(:([\s\S]*))?$/.exec(p.replace(/\.\.\.\s*$/, ''));
                if (!m) continue;
                locals.add(normName(m[1]));
                if (m[3]) exprs.push(m[3]);
            }
            body = masked.slice(close + 1);
        }
    }
    for (const m of body.matchAll(/\$([\w-]+)\s*:/g)) locals.add(normName(m[1]));
    for (const m of body.matchAll(/@(?:each|for)\s+((?:\$[\w-]+\s*,?\s*)+)/g)) {
        for (const v of m[1].matchAll(/\$([\w-]+)/g)) locals.add(normName(v[1]));
    }
    exprs.push(body);
    return { exprs, locals };
}

/** Nombres de variables globales referenciados en una expresión; incluye los de los `@function` que llama (transitivo). */
function varsOf(expr: string, fnBodies: Map<string, string>, seen = new Set<string>(), exclude: Set<string> = new Set()): Set<string> {
    const out = new Set<string>();
    const text = stripStrings(maskComments(expr));
    for (const x of text.matchAll(/\$([\w-]+)/g)) {
        const n = normName(x[1]);
        if (!exclude.has(n)) out.add(n);
    }
    for (const x of text.matchAll(/(?<![\w$-])([\w-]+)\s*\(/g)) {
        const fn = normName(x[1]);
        if (!fnBodies.has(fn) || seen.has(fn)) continue;
        seen.add(fn);
        const { exprs, locals } = fnParts(fnBodies.get(fn)!);
        for (const e of exprs) for (const v of varsOf(e, fnBodies, seen, locals)) out.add(v);
    }
    return out;
}

/**
 * Resuelve las asignaciones de nivel de fichero de `sources` (en orden de cascada: temas primero, app al final).
 * Lanza error ante ciclos y ante dynamic() dentro de bloques (lo reporta el escáner).
 */
export function hoistDynamics(sources: StyleSource[]): HoistResult {
    const scanned = sources.map((s) => ({ ...s, items: scanScss(s.text, s.path) }));
    const warnings: string[] = [];

    // 1) Cuerpos de funciones (para seguir las variables que llaman) y valor final de cada variable.
    const fnBodies = new Map<string, string>();
    for (const f of scanned) {
        for (const it of f.items) {
            if (it.kind === 'function') fnBodies.set(it.name, f.text.slice(it.start, it.end));
        }
    }
    const values = new Map<string, Resolved>();
    for (const f of scanned) {
        for (const it of f.items) {
            if (it.kind !== 'assign') continue;
            const prev = values.get(it.name);
            if (it.def && prev && prev.expr !== 'null') continue; // !default: solo asigna si no hay valor (o es null)
            values.set(it.name, { expr: it.expr, dynamic: it.dynamic || !!prev?.dynamic, from: f.path });
        }
    }

    // 2) Conjunto a hoistear: las dynamic más las normales que alcanzan (promoción, transitiva).
    const dynamicNames = [...values].filter(([, v]) => v.dynamic).map(([k]) => k);
    const hoist = new Set<string>(dynamicNames);
    const promoted: string[] = [];
    const queue = [...dynamicNames];
    while (queue.length) {
        const name = queue.shift()!;
        for (const v of varsOf(values.get(name)!.expr, fnBodies)) {
            const val = values.get(v);
            if (!val || hoist.has(v)) continue;
            hoist.add(v);
            promoted.push(v);
            warnings.push(`[styles] $${v} es normal pero la usa una dynamic() (${values.get(name)!.from}): se promueve; Fashion lo marca como obsoleto`);
            queue.push(v);
        }
    }

    // 3) Orden topológico por dependencias (enlace tardío). Un ciclo es un error.
    const deps = new Map<string, string[]>();
    for (const n of hoist) deps.set(n, [...varsOf(values.get(n)!.expr, fnBodies)].filter((v) => hoist.has(v)));
    const order: string[] = [];
    const state = new Map<string, 'visiting' | 'done'>();
    const visit = (n: string, path: string[]) => {
        if (state.get(n) === 'done') return;
        if (state.get(n) === 'visiting') {
            const cycle = [...path.slice(path.indexOf(n)), n].map((x) => `$${x}`).join(' → ');
            throw new Error(`[styles] dynamic() cíclico: ${cycle}`);
        }
        state.set(n, 'visiting');
        for (const d of deps.get(n)!) visit(d, [...path, n]);
        state.set(n, 'done');
        order.push(n);
    };
    for (const n of hoist) visit(n, []);
    const hoisted = order.map((n) => `$${n}: ${values.get(n)!.expr};`).join('\n');

    // 4) Por fichero: definiciones aparte; el resto sin las asignaciones hoisted ni imports.
    const sources2: HoistedSource[] = scanned.map((f) => {
        const defs: BlockItem[] = f.items.filter((it): it is BlockItem => it.kind === 'function' || it.kind === 'mixin');
        const imports = f.items.filter((it): it is ImportItem => it.kind === 'import');
        const hoistedHere = f.items.filter((it): it is AssignItem => it.kind === 'assign' && hoist.has(it.name));
        const ranges = (items: ScssItem[]) => items.map((it): [number, number] => [it.start, it.end]);
        return {
            path: f.path,
            defs: defs.map((d) => f.text.slice(d.start, d.end)).join('\n'),
            rest: blankRanges(f.text, [...ranges(defs), ...ranges(imports), ...ranges(hoistedHere)]),
            imports,
        };
    });

    return { hoisted, sources: sources2, dynamic: dynamicNames, promoted, warnings };
}

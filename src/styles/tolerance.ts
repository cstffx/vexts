// Fase 05 del plan de estilos: tolerancias de Fashion (Ruby-Sass) que Dart Sass rechaza, emuladas como transformaciones
// de texto sobre las fuentes antes del hoisting. Se medieron en el SDK 7.0 (fase 01):
//  - parámetros sin valor por defecto ⇒ `: null` (Fashion admite argumentos ausentes);
//  - argumentos con nombre desconocidos ⇒ se ignoran (resto `$__x...` + `keywords()`);
//  - argumento con nombre repetido ⇒ gana el último; posicional tras nombrado ⇒ se enlaza por posición;
//  - `@function` dentro de `@mixin` ⇒ se eleva pasando las variables libres como parámetros;
//  - `intersect-arguments(a, b)` ⇒ mapa estático con la intersección de parámetros de los mixins;
//  - dos defectos puntuales del SDK (tabla `SDK_PATCHES`).
import { maskComments, matchParen, normName, scanScss, type BlockItem } from './scss-scan.ts';
import type { StyleSource } from './dynamic.ts';

/** Defectos conocidos del SDK que Ruby-Sass toleraba. */
const SDK_PATCHES: Array<[RegExp, string]> = [
    [/content:\s*@include\s+ext-declare-fa-var/g, '@include ext-declare-fa-var'],
    [/^(\s*)\$border-radius-big \$border-radius-big\s*$/gm, '$1$border-radius-big: $border-radius-big'],
];

/** `@function` anidadas en `@mixin` (Ruby-Sass lo permite): nombre → variables libres que hay que pasarle. */
const NESTED_FUNCTIONS: Record<string, string[]> = {
    calcPos: ['cell-width'],
    calcOffset: ['focused-cell-outline-offset'],
};

/** Divide por comas de nivel superior (respeta paréntesis, corchetes, llaves y cadenas). */
function splitTop(text: string): string[] {
    const parts: string[] = [];
    let cur = '';
    let depth = 0;
    let quote: string | null = null;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (quote) {
            cur += c;
            if (c === '\\') cur += text[++i] ?? '';
            else if (c === quote) quote = null;
            continue;
        }
        if (c === '"' || c === "'") quote = c;
        else if ('([{'.includes(c)) depth++;
        else if (')]}'.includes(c)) depth--;
        if (c === ',' && depth === 0) {
            parts.push(cur);
            cur = '';
        } else cur += c;
    }
    parts.push(cur);
    return parts;
}

/** Eleva una `@function` anidada a nivel de fichero, con las variables libres como parámetros (`$x: null`). */
function liftNested(text: string, name: string, free: string[]): string {
    const at = text.search(new RegExp('^[ \\t]*@function ' + name + '\\(', 'm'));
    if (at < 0) return text;
    const close = matchBraceAfter(text, at);
    const lifted = text
        .slice(at, close)
        .replace(new RegExp('@function ' + name + '\\(([^)]*)\\)'), (_, p) => `@function lifted-${name}(${p}, ${free.map((v) => `$${v}: null`).join(', ')})`);
    const rest = text.slice(0, at) + text.slice(close);
    // Las llamadas pasan a `lifted-name(args, $libres)`.
    return liftCalls(rest, name, free.map((v) => `$${v}`).join(', ')) + '\n' + lifted + '\n';
}

function liftCalls(text: string, name: string, extra: string): string {
    const re = new RegExp('(?<![\\w$-])' + name + '\\(', 'g');
    let out = '';
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
        const open = re.lastIndex - 1;
        const close = matchParen(text, open);
        if (close < 0) break;
        out += text.slice(last, m.index) + `lifted-${name}(${text.slice(open + 1, close)}, ${extra})`;
        last = close + 1;
        re.lastIndex = last;
    }
    return out + text.slice(last);
}

function matchBraceAfter(text: string, from: number): number {
    const open = text.indexOf('{', from);
    let depth = 0;
    for (let i = open; i < text.length; i++) {
        if (text[i] === '{') depth++;
        else if (text[i] === '}' && --depth === 0) return i + 1;
    }
    throw new Error('[styles] llaves desbalanceadas al elevar una @function');
}

/** Parámetros (sin `$`) de cada `@mixin` de las fuentes. */
export function mixinParams(sources: StyleSource[]): Map<string, string[]> {
    const params = new Map<string, string[]>();
    for (const s of sources) {
        for (const it of scanScss(s.text, s.path)) {
            if (it.kind !== 'mixin') continue;
            const head = headOf(s.text.slice(it.start, it.end));
            params.set(it.name, head ? splitTop(head.inner).map((p) => /^\s*\$([\w-]+)/.exec(p)?.[1]).filter((n): n is string => !!n).map(normName) : []);
        }
    }
    return params;
}

/** Lista de parámetros de una definición: `@mixin nombre(inner) {`; `null` si no tiene paréntesis antes de `{`. */
function headOf(def: string): { open: number; close: number; inner: string } | null {
    const open = def.indexOf('(');
    const brace = def.indexOf('{');
    if (open < 0 || open > brace) return null;
    const close = matchParen(def, open);
    return { open, close, inner: def.slice(open + 1, close) };
}

/** Parámetros sin valor ⇒ `: null`; y se absorben los argumentos con nombre desconocidos. */
export function nullifyParams(def: string): string {
    const head = headOf(def);
    if (!head) return def;
    const parts = splitTop(head.inner);
    const hasRest = parts.some((p) => p.trim().endsWith('...'));
    const next = parts.map((p) => (p.includes(':') || p.trim().endsWith('...') || !p.trim() ? p : p + ': null')).join(',');
    if (hasRest || !head.inner.trim()) return def.slice(0, head.open + 1) + next + def.slice(head.close);
    const rest = def.slice(head.close);
    const brace = rest.indexOf('{');
    return def.slice(0, head.open + 1) + next + ', $__x...' + rest.slice(0, brace + 1) + ' $__k: keywords($__x);' + rest.slice(brace + 1);
}

/** `intersect-arguments(a, b)` dentro del mixin `own`: mapa estático con los parámetros comunes a `own`, `a` y `b`. */
export function resolveIntersect(def: string, own: string, params: Map<string, string[]>): string {
    return def.replace(/intersect[-_]arguments\(\s*([\w-]+)\s*,\s*([\w-]+)\s*\)/g, (_, a: string, b: string) => {
        const A = params.get(normName(a));
        const B = params.get(normName(b));
        if (!A || !B) throw new Error(`[styles] intersect-arguments(${a}, ${b}) en @mixin ${own}: mixin desconocido`);
        const common = (params.get(normName(own)) ?? []).filter((n) => A.includes(n) && B.includes(n));
        return common.length ? '(' + common.map((n) => `${n}: $${n}`).join(', ') + ')' : '()';
    });
}

/** `@include` con argumentos con nombre repetidos (gana el último) o posicionales tras nombrados (por posición). */
export function normalizeIncludes(text: string, params: Map<string, string[]>): string {
    const masked = maskComments(text);
    const re = /@include\s+([\w-]+)\s*\(/g;
    let out = '';
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
        const open = re.lastIndex - 1;
        const close = matchParen(masked, open);
        if (close < 0) break;
        const inner = text.slice(open + 1, close);
        // Los comentarios entre argumentos no cuentan para clasificarlos; el texto original se conserva al reconstruir.
        const maskedParts = splitTop(masked.slice(open + 1, close));
        if (!/\$[\w-]+\s*:/.test(maskedParts.join(',')) || maskedParts.length < 2) continue;
        let pos = 0;
        const parts = maskedParts.map((p) => {
            const orig = inner.slice(pos, pos + p.length);
            pos += p.length + 1;
            return orig;
        });
        const known = params.get(normName(m[1]));
        const result: Array<string | null> = [];
        const named = new Map<string, number>();
        let seenNamed = false;
        let changed = false;
        parts.forEach((arg, i) => {
            const kw = /^\s*\$([\w-]+)\s*:/.exec(maskedParts[i]);
            if (kw) {
                seenNamed = true;
                const key = normName(kw[1]);
                if (named.has(key)) {
                    changed = true;
                    result[named.get(key)!] = null;
                }
                named.set(key, result.length);
                result.push(arg);
            } else if (seenNamed && maskedParts[i].trim() && known?.[i]) {
                changed = true;
                result.push(` $${known[i]}: ${arg.trim()}`);
            } else result.push(arg);
        });
        if (!changed) continue;
        out += text.slice(last, open + 1) + result.filter((x) => x !== null).join(',') + ')';
        last = close + 1;
        re.lastIndex = last;
    }
    return out + text.slice(last);
}

/** Aplica todas las tolerancias a las fuentes (en orden de cascada). No cambia el número de ficheros ni sus rutas. */
export function applyFashionTolerances(sources: StyleSource[]): StyleSource[] {
    // 1) Defectos del SDK y funciones anidadas.
    let work = sources.map((s) => {
        let text = SDK_PATCHES.reduce((t, [re, to]) => t.replace(re, to), s.text);
        for (const [name, free] of Object.entries(NESTED_FUNCTIONS)) {
            if (text.includes(`@function ${name}(`)) text = liftNested(text, name, free);
        }
        return { ...s, text };
    });
    // 2) Argumentos de `@include` (necesita los parámetros de todos los mixins).
    const params = mixinParams(work);
    work = work.map((s) => (/@include\s+[\w-]+\s*\(/.test(s.text) ? { ...s, text: normalizeIncludes(s.text, params) } : s));
    // 3) Definiciones: parámetros nulos e `intersect-arguments`.
    return work.map((s) => {
        const blocks = scanScss(s.text, s.path).filter((it): it is BlockItem => it.kind === 'function' || it.kind === 'mixin');
        let text = s.text;
        for (const b of blocks.sort((x, y) => y.start - x.start)) {
            let def = nullifyParams(text.slice(b.start, b.end));
            if (b.kind === 'mixin') def = resolveIntersect(def, b.name, params);
            text = text.slice(0, b.start) + def + text.slice(b.end);
        }
        return { ...s, text };
    });
}

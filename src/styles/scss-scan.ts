// Fase 04 del plan de estilos: tokenizador mínimo de SCSS para `dynamic()` y para los imports.
// No es un parser de Sass: solo reconoce lo que el hoisting necesita (comentarios, cadenas,
// interpolación `#{}`, `url()` sin comillas, paréntesis y llaves) y las sentencias de nivel de fichero.

export interface AssignItem {
    kind: 'assign';
    /** Nombre normalizado (`_` ⇒ `-`, como hace Sass). */
    name: string;
    /** Expresión sin flags (`!default`, `!global`) y, si era `dynamic(x)`, sin el envoltorio. */
    expr: string;
    dynamic: boolean;
    /** Lleva `!default`. */
    def: boolean;
    start: number;
    end: number;
}

export interface BlockItem {
    kind: 'function' | 'mixin';
    name: string;
    start: number;
    end: number;
}

export interface ImportItem {
    kind: 'import';
    urls: string[];
    start: number;
    end: number;
}

export type ScssItem = AssignItem | BlockItem | ImportItem;

export const normName = (name: string): string => name.replace(/_/g, '-');

/** Sustituye los comentarios por espacios (conservando saltos de línea). Respeta cadenas y `url(...)`. */
export function maskComments(src: string): string {
    let out = '';
    let i = 0;
    while (i < src.length) {
        const c = src[i];
        const n = src[i + 1];
        if (c === '"' || c === "'") {
            const end = skipString(src, i);
            out += src.slice(i, end);
            i = end;
            continue;
        }
        if ((c === 'u' || c === 'U') && !/[\w$-]/.test(src[i - 1] ?? '') && /^url\(/i.test(src.slice(i, i + 4))) {
            // `url(` sin comillas: su contenido es opaco (`//` no es comentario). Con comillas se trata como cadena.
            let k = i + 4;
            while (k < src.length && /\s/.test(src[k])) k++;
            if (src[k] !== '"' && src[k] !== "'") {
                const end = src.indexOf(')', i);
                const stop = end < 0 ? src.length : end + 1;
                out += src.slice(i, stop);
                i = stop;
                continue;
            }
        }
        if (c === '/' && n === '/') {
            while (i < src.length && src[i] !== '\n') {
                out += ' ';
                i++;
            }
            continue;
        }
        if (c === '/' && n === '*') {
            const close = src.indexOf('*/', i + 2);
            const end = close < 0 ? src.length : close + 2;
            out += src.slice(i, end).replace(/[^\n]/g, ' ');
            i = end;
            continue;
        }
        out += c;
        i++;
    }
    return out;
}

/** Índice justo después de la cadena que empieza en `i` (comillas simples o dobles, con escapes). */
function skipString(m: string, i: number): number {
    const q = m[i];
    let j = i + 1;
    while (j < m.length && m[j] !== q) {
        if (m[j] === '\\') j++;
        j++;
    }
    return Math.min(j + 1, m.length);
}

/** Índice de la `}` que cierra la `{` en `open` (ignora cadenas y anidamiento). */
function matchBrace(m: string, open: number, file: string): number {
    let depth = 0;
    for (let i = open; i < m.length; i++) {
        const c = m[i];
        if (c === '"' || c === "'") {
            i = skipString(m, i) - 1;
        } else if (c === '{') {
            depth++;
        } else if (c === '}' && --depth === 0) {
            return i;
        }
    }
    throw new Error(`[styles] ${file}: llave sin cerrar en la posición ${open}`);
}

/** Índice del `)` que cierra el `(` en `open`. */
export function matchParen(m: string, open: number): number {
    let depth = 0;
    for (let i = open; i < m.length; i++) {
        const c = m[i];
        if (c === '"' || c === "'") {
            i = skipString(m, i) - 1;
        } else if (c === '(') {
            depth++;
        } else if (c === ')' && --depth === 0) {
            return i;
        }
    }
    return -1;
}

/**
 * Fin de una asignación: `;` de nivel 0, `}` que cierra el bloque (no se consume) o fin de fichero (Sass lo admite).
 * `next` es la posición desde la que sigue el escáner.
 */
function findStatementEnd(m: string, from: number, file: string): { stop: number; next: number } {
    let paren = 0;
    for (let i = from; i < m.length; i++) {
        const c = m[i];
        if (c === '"' || c === "'") {
            i = skipString(m, i) - 1;
        } else if (c === '#' && m[i + 1] === '{') {
            i = matchBrace(m, i + 1, file);
        } else if (c === '(') {
            paren++;
        } else if (c === ')') {
            paren--;
        } else if (c === ';' && paren === 0) {
            return { stop: i, next: i + 1 };
        } else if (c === '}' && paren === 0) {
            return { stop: i, next: i };
        }
    }
    return { stop: m.length, next: m.length };
}

const FLAGS = /(\s*!(default|global))+\s*$/;
const RE_ASSIGN = /\$([\w-]+)\s*:/y;
const RE_BLOCK = /@(function|mixin)\s+([\w-]+)/y;
const RE_IMPORT = /@import\s+((?:'[^']*'|"[^"]*")(?:\s*,\s*(?:'[^']*'|"[^"]*"))*)\s*;/y;
const RE_DYNAMIC = /^dynamic\s*\(/;

/** Analiza un fichero SCSS. Devuelve sus asignaciones, bloques @function/@mixin e @import de NIVEL DE FICHERO. */
export function scanScss(src: string, file: string): ScssItem[] {
    const m = maskComments(src);
    const items: ScssItem[] = [];
    let brace = 0;
    let paren = 0;
    let i = 0;
    const atStatementStart = (j: number): boolean => {
        let k = j - 1;
        while (k >= 0 && /\s/.test(m[k])) k--;
        return k < 0 || ';{}'.includes(m[k]);
    };
    while (i < m.length) {
        const c = m[i];
        if (c === '"' || c === "'") {
            i = skipString(m, i);
            continue;
        }
        if (c === '#' && m[i + 1] === '{') {
            i = matchBrace(m, i + 1, file) + 1;
            continue;
        }
        if (c === '(') paren++;
        else if (c === ')') paren--;
        else if (c === '{') brace++;
        else if (c === '}') brace--;
        if (brace < 0) throw new Error(`[styles] ${file}: llave de cierre sobrante en la posición ${i}`);

        if ((c === '$' || c === '@') && paren === 0 && atStatementStart(i)) {
            if (c === '$') {
                RE_ASSIGN.lastIndex = i;
                const r = RE_ASSIGN.exec(m);
                if (r) {
                    const valueStart = RE_ASSIGN.lastIndex;
                    const stmt = findStatementEnd(m, valueStart, file);
                    let expr = m.slice(valueStart, stmt.stop);
                    const flags = FLAGS.exec(expr);
                    const def = !!flags && /default/.test(flags[0]);
                    if (flags) expr = expr.slice(0, flags.index);
                    expr = expr.trim();
                    let dynamic = false;
                    const dm = RE_DYNAMIC.exec(expr);
                    if (dm) {
                        const open = dm[0].length - 1;
                        const close = matchParen(expr, open);
                        if (close === expr.length - 1) {
                            dynamic = true;
                            expr = expr.slice(open + 1, close).trim();
                        }
                    }
                    if (dynamic && brace > 0) {
                        throw new Error(`[styles] ${file}: $${r[1]}: dynamic() solo se permite a nivel de fichero (no dentro de bloques)`);
                    }
                    if (brace === 0) {
                        items.push({ kind: 'assign', name: normName(r[1]), expr, dynamic, def, start: i, end: stmt.stop + (stmt.next > stmt.stop ? 1 : 0) });
                    }
                    i = stmt.next;
                    continue;
                }
            } else if (brace === 0) {
                RE_BLOCK.lastIndex = i;
                const r = RE_BLOCK.exec(m);
                if (r) {
                    const open = m.indexOf('{', RE_BLOCK.lastIndex);
                    if (open < 0) throw new Error(`[styles] ${file}: @${r[1]} ${r[2]} sin cuerpo`);
                    const end = matchBrace(m, open, file) + 1;
                    items.push({ kind: r[1] as 'function' | 'mixin', name: normName(r[2]), start: i, end });
                    i = end;
                    continue;
                }
                RE_IMPORT.lastIndex = i;
                const im = RE_IMPORT.exec(m);
                if (im) {
                    const urls = [...im[1].matchAll(/['"]([^'"]*)['"]/g)].map((x) => x[1]);
                    items.push({ kind: 'import', urls, start: i, end: RE_IMPORT.lastIndex });
                    i = RE_IMPORT.lastIndex;
                    continue;
                }
            }
        }
        i++;
    }
    if (brace !== 0) throw new Error(`[styles] ${file}: llaves desbalanceadas (${brace})`);
    return items;
}

/** Copia `src` poniendo espacios en los rangos indicados (los saltos de línea se conservan para sourcemaps y errores). */
export function blankRanges(src: string, ranges: Array<[number, number]>): string {
    let out = '';
    let last = 0;
    for (const [start, end] of [...ranges].sort((a, b) => a[0] - b[0])) {
        out += src.slice(last, start) + src.slice(start, end).replace(/[^\n]/g, ' ');
        last = end;
    }
    return out + src.slice(last);
}

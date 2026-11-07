// Fase 06 del plan de estilos: retoques del CSS compilado antes de entregarlo a Vite.
//  1. `url()` relativas (fuentes e imágenes del tema) → ruta absoluta del fichero real, que Vite resuelve, copia y cifra en build.
//  2. Colores `rgb(22%, 57.33%, 83%)` de Dart Sass → hex (como Ruby/Fashion), también dentro de gradientes.
//  3. Comentarios `/** … */` del SDK (solo con `stripComments`; los `/*! … */` se conservan).
import fs from 'node:fs';
import path from 'node:path';

export interface PostprocessOptions {
    /** Raíces de recursos de la cadena de paquetes, en orden de cascada (la última gana). */
    resourceDirs: string[];
    stripComments?: boolean;
}

export interface PostprocessResult {
    css: string;
    /** `url()` sin fichero en ninguna raíz de recursos (se dejan tal cual). */
    missing: string[];
}

const EXTERNAL = /^(?:[a-z][a-z0-9+.-]*:|\/|#)/i;
const URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s][^)]*?))\s*\)/g;

const isFile = (file: string): boolean => {
    try {
        return fs.statSync(file).isFile();
    } catch {
        return false;
    }
};

/**
 * Busca el fichero de una `url()` relativa: `<recursos>/<ruta>` (fuentes: `fonts/…`) y `<recursos>/images/<ruta>` (imágenes de tema),
 * de la raíz más específica (la última de la cadena) a la más general.
 */
export function resolveResource(rel: string, resourceDirs: string[]): string | null {
    for (let i = resourceDirs.length - 1; i >= 0; i--) {
        for (const candidate of [path.join(resourceDirs[i], rel), path.join(resourceDirs[i], 'images', rel)]) {
            if (isFile(candidate)) return candidate;
        }
    }
    return null;
}

/** Reescribe las `url()` relativas a rutas absolutas (con `/`), conservando `?query` y `#fragmento`. */
export function rewriteUrls(css: string, resourceDirs: string[]): PostprocessResult {
    const missing = new Set<string>();
    const out = css.replace(URL_RE, (whole, dq, sq, bare) => {
        const raw: string = dq ?? sq ?? bare;
        if (!raw || EXTERNAL.test(raw)) return whole;
        const cut = raw.search(/[?#]/);
        const rel = cut === -1 ? raw : raw.slice(0, cut);
        const suffix = cut === -1 ? '' : raw.slice(cut);
        const file = resolveResource(rel, resourceDirs);
        if (!file) {
            missing.add(raw);
            return whole;
        }
        return `url("${file.split(path.sep).join('/').replace(/"/g, '\\"')}${suffix}")`;
    });
    return { css: out, missing: [...missing] };
}

const hex2 = (n: number): string => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');

/** `rgb(a%, b%, c%)` (sin alfa) → `#rrggbb`. Las demás formas de color no se tocan. */
export function normalizeColors(css: string): string {
    return css.replace(/rgb\(\s*([\d.]+)%\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*\)/g, (_m, r, g, b) => `#${hex2((+r * 255) / 100)}${hex2((+g * 255) / 100)}${hex2((+b * 255) / 100)}`);
}

// Quita los comentarios de bloque salvo los que empiezan por `/*!`, respetando cadenas y `url()` sin comillas.
export function stripCssComments(css: string): string {
    let out = '';
    let i = 0;
    while (i < css.length) {
        const c = css[i];
        if (c === '"' || c === "'") {
            let j = i + 1;
            while (j < css.length && css[j] !== c) j += css[j] === '\\' ? 2 : 1;
            out += css.slice(i, j + 1);
            i = j + 1;
        } else if (c === 'u' && /^url\(\s*[^"'\s)]/i.test(css.slice(i, i + 40)) && !/[\w-]/.test(css[i - 1] ?? '')) {
            // `url(sin-comillas)`: su contenido no es un comentario aunque contenga `/*`.
            const end = css.indexOf(')', i);
            const stop = end === -1 ? css.length : end + 1;
            out += css.slice(i, stop);
            i = stop;
        } else if (c === '/' && css[i + 1] === '*') {
            const end = css.indexOf('*/', i + 2);
            const stop = end === -1 ? css.length : end + 2;
            if (css[i + 2] === '!') out += css.slice(i, stop);
            i = stop;
        } else {
            out += c;
            i++;
        }
    }
    return out;
}

export function postprocessCss(css: string, opts: PostprocessOptions): PostprocessResult {
    let text = normalizeColors(css);
    if (opts.stripComments) text = stripCssComments(text).replace(/\n{3,}/g, '\n\n');
    return rewriteUrls(text, opts.resourceDirs);
}

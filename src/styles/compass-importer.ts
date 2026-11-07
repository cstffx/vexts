import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Subconjunto mínimo de la interfaz `Importer` de Dart Sass (vext no depende de los tipos de `sass`). */
export interface ScssImporter {
    canonicalize(url: string, context: { containingUrl?: URL | null }): URL | null;
    load(canonicalUrl: URL): { contents: string; syntax: 'scss'; sourceMapUrl?: URL } | null;
}

const SCHEME = 'vext-compass:';

/** Módulo de Compass → fichero SCSS propio (en `compass/`, junto a este archivo, tanto en `src/` como en `dist/`). */
const MODULES: Record<string, string> = {
    'compass/support': '_support.scss',
    'compass/css3': '_css3.scss',
    'compass/css3/images': '_images.scss',
};

const DIR = new URL('./compass/', import.meta.url);

/**
 * Importador de Dart Sass que sirve `@import 'compass/…'` desde el subconjunto propio.
 * Cualquier otro módulo `compass/…` falla citando el módulo y quién lo pidió (nunca en silencio).
 */
export function createCompassImporter(): ScssImporter {
    return {
        canonicalize(url, context) {
            if (url !== 'compass' && !url.startsWith('compass/')) return null;
            const key = url.replace(/\/+$/, '');
            if (!(key in MODULES)) {
                const from = context.containingUrl ? context.containingUrl.toString() : '(entrada)';
                throw new Error(
                    `[styles] vext no implementa el módulo de Compass "${url}" (pedido desde ${from}). Admitidos: ${Object.keys(MODULES).join(', ')}`,
                );
            }
            return new URL(SCHEME + key);
        },
        load(canonicalUrl) {
            if (canonicalUrl.protocol !== SCHEME) return null;
            const file = new URL(MODULES[canonicalUrl.pathname], DIR);
            return { contents: fs.readFileSync(file, 'utf8'), syntax: 'scss', sourceMapUrl: file };
        },
    };
}

/** Ruta del directorio con los `.scss` de Compass (para el empaquetado y los tests). */
export const COMPASS_DIR = fileURLToPath(DIR);

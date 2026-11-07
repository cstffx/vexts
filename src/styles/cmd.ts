// Fase 04 del plan de estilos: funciones que Sencha Cmd inyecta en Fashion y que el SDK llama desde SCSS.
import fs from 'node:fs';
import path from 'node:path';
import type { SassApi } from './fashion.ts';

/** Texto de un argumento de Sass (`null` y valores no textuales ⇒ ''). */
const textOf = (sass: SassApi, v: any): string => (v instanceof sass.SassString ? v.text : '');

/**
 * `theme_image_exists($search-path, $path)`: busca `images/<search-path>/<path>` dentro de los `resources` de la cadena
 * de paquetes. Cmd busca en las mismas raíces de recursos; aquí se declara la raíz `images/` de cada paquete.
 */
export function cmdFunctions(sass: SassApi, resourceDirs: string[]): Record<string, (args: any[]) => any> {
    return {
        // Función interna de Fashion: n-ésimo lado (1 arriba, 2 derecha, 3 abajo, 4 izquierda) de un valor de caja CSS.
        'parsebox($box: null, $n: null)': (args: any[]) => {
            if (args[0] === sass.sassNull) return sass.sassNull;
            const items = args[0].asList.toArray();
            const [a, b, c, d] = items.length === 1 ? [items[0], items[0], items[0], items[0]] : items.length === 2 ? [items[0], items[1], items[0], items[1]] : items.length === 3 ? [items[0], items[1], items[2], items[1]] : items;
            return [a, b, c, d][args[1].assertNumber().value - 1] ?? sass.sassNull;
        },
        'theme_image_exists($a0: null, $a1: null)': (args: any[]) => {
            const search = textOf(sass, args[0]) || '.';
            const rel = textOf(sass, args[1]);
            if (!rel) return sass.sassFalse;
            for (const dir of resourceDirs) {
                const file = path.join(dir, 'images', search, rel);
                if (fs.existsSync(file) && fs.statSync(file).isFile()) return sass.sassTrue;
            }
            return sass.sassFalse;
        },
    };
}

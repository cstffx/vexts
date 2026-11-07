// Fase 07 del plan de estilos: `sass/{etc,var,src}` de la aplicación del usuario (contrato de Sencha Cmd).
// `etc/all.scss` entra tras los `etc` de los paquetes, `var` tras los de los temas (la app gana) y `src` al final de la cascada.
import fs from 'node:fs';
import path from 'node:path';
import { importOrder } from './compile.ts';
import { listJs } from './packages.ts';
import { walkScss, classNamesFromSources, type StyleFile } from './select.ts';

export interface AppStylesOptions {
    root: string;
    /** Directorio `sass` de la app (relativo a `root` o absoluto); por defecto `<root>/sass`. */
    sassDir?: string;
    /** Directorio con el código de la app (para conocer sus clases); por defecto `<root>/src`. */
    appSrcDir?: string;
    /**
     * `sass.namespace` de Cmd. Por defecto se infiere de las clases de `src/` (el prefijo más frecuente).
     * Cadena vacía: el `src` de la app casa con todos los namespaces.
     */
    namespace?: string;
    /** Clases extra cuyo `src` debe entrar aunque `src/` no las defina. */
    include?: string[];
}

export interface AppStyleFiles {
    sassDir: string;
    /** Namespace aplicado (`null`: no hay clases de la app de las que inferirlo). */
    namespace: string | null;
    etc: StyleFile[];
    var: StyleFile[];
    /** `src` cuya clase está definida en `src/`, en orden alfabético. */
    src: StyleFile[];
    /** `src` sin clase de la app asociada: no entran (como en Cmd), pero se vigilan y se avisa en `verbose`. */
    excluded: StyleFile[];
    jsFiles: string[];
    /** `resources/` de la app, si existe (imágenes y fuentes propias). */
    resourceDirs: string[];
}

/** Prefijo (primer segmento) más frecuente entre las clases; el primero en aparecer desempata. */
export function inferNamespace(classes: string[]): string | null {
    const count = new Map<string, number>();
    for (const c of classes) {
        const head = c.split('.')[0];
        count.set(head, (count.get(head) ?? 0) + 1);
    }
    let best: string | null = null;
    for (const [head, n] of count) if (best === null || n > count.get(best)!) best = head;
    return best;
}

const appClassNames = (appSrcDir: string): string[] => {
    if (!fs.existsSync(appSrcDir)) return [];
    const files = (fs.readdirSync(appSrcDir, { recursive: true }) as string[]).filter((f) => /\.jsx?$/.test(f)).sort();
    return classNamesFromSources(files.map((f) => [f, fs.readFileSync(path.join(appSrcDir, f), 'utf8')] as [string, string]));
};

/**
 * Ficheros de estilos de la app, o `null` si no hay directorio `sass`.
 * `sass/src/Tienda/view/main/Main.scss` ↔ `Tienda.view.main.Main`; con namespace vacío también casa `sass/src/view/main/Main.scss`
 * con cualquier clase que acabe en `.view.main.Main`.
 */
export function collectAppStyles(opts: AppStylesOptions): AppStyleFiles | null {
    const sassDir = path.resolve(opts.root, opts.sassDir ?? 'sass');
    if (!fs.existsSync(sassDir) || !fs.statSync(sassDir).isDirectory()) return null;
    const appSrcDir = path.resolve(opts.root, opts.appSrcDir ?? 'src');
    const classes = new Set([...appClassNames(appSrcDir), ...(opts.include ?? [])]);
    const namespace = opts.namespace ?? inferNamespace([...classes]);
    const file = (p: string, band: StyleFile['band'], className: string | null): StyleFile => ({ path: p, pkg: 'app', band, className });

    const out: AppStyleFiles = { sassDir, namespace, etc: [], var: [], src: [], excluded: [], jsFiles: [], resourceDirs: [] };

    const etcDir = path.join(sassDir, 'etc');
    const all = path.join(etcDir, 'all.scss');
    if (fs.existsSync(all)) for (const f of importOrder(all).files) out.etc.push(file(f, 'etc', null));
    if (fs.existsSync(etcDir)) out.jsFiles.push(...listJs(etcDir));

    const varDir = path.join(sassDir, 'var');
    if (fs.existsSync(varDir)) {
        // `all.scss` (variables globales) primero: las de una clase concreta se declaran después y ganan.
        const files = walkScss(varDir).sort((a, b) => Number(b === path.join(varDir, 'all.scss')) - Number(a === path.join(varDir, 'all.scss')));
        for (const f of files) out.var.push(file(f, 'var', null));
    }

    const srcDir = path.join(sassDir, 'src');
    if (fs.existsSync(srcDir)) {
        for (const f of walkScss(srcDir)) {
            const rel = path.relative(srcDir, f).replace(/\.scss$/, '').split(path.sep).join('.');
            const matched = (ns: string | null): string | null => {
                if (ns === null) return null;
                if (ns === '') return [...classes].find((c) => c === rel || c.endsWith('.' + rel)) ?? null;
                return rel.startsWith(ns + '.') && classes.has(rel) ? rel : null;
            };
            const className = matched(namespace);
            if (className) out.src.push(file(f, 'src', className));
            else out.excluded.push(file(f, 'src', null));
        }
    }

    const resources = path.resolve(opts.root, 'resources');
    if (fs.existsSync(resources)) out.resourceDirs.push(resources);
    return out;
}

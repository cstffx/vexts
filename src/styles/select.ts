// Fase 05 del plan de estilos: qué ficheros Sass entran en la compilación.
// Todos los `etc` (solo lo alcanzable desde `all.scss`) y todos los `var` entran siempre; un `src` solo si su clase está en el bundle.
import fs from 'node:fs';
import path from 'node:path';
import { importOrder } from './compile.ts';
import type { StylePackage } from './packages.ts';
import type { AppStyleFiles } from './app.ts';

export interface StyleFile {
    path: string;
    /** Paquete de origen. */
    pkg: string;
    band: 'etc' | 'var' | 'src';
    /** Clase JS asociada (`sass/src/a/B.scss` ↔ `Ext.a.B`); `null` si no tiene (o el fichero es una raíz de imports). */
    className: string | null;
}

export interface StyleSelection {
    /** Ficheros en orden de cascada: etc, luego var, luego src. */
    files: StyleFile[];
    /** `src` omitidos porque su clase no está en el bundle. */
    excluded: StyleFile[];
    /** `src` sin clase asociada: se incluyen siempre. */
    withoutClass: StyleFile[];
    /** Extensiones `.js` de Fashion de toda la cadena. */
    jsFiles: string[];
    resourceDirs: string[];
}

export interface SelectOptions {
    /** Clases del bundle en orden de carga. `null`/ausente = sin selección (entran todos los `src`). */
    classes?: Iterable<string> | null;
    /** Clases extra cuyo `src` debe entrar aunque el bundle no las incluya. */
    include?: string[];
    /** Namespace de las clases de los paquetes del SDK (`sass.namespace`); por defecto `Ext`. */
    namespace?: string;
    /**
     * ¿Existe esa clase en el SDK (aunque el tree-shaking la haya quitado)? Un `src` cuya clase no existe (p. ej.
     * `Ext.util.Translatable`) se incluye siempre. Sin esta función se asume que todas existen.
     */
    knownClass?: (className: string) => boolean;
    /** Estilos de la app (`sass/` del usuario): `etc` tras los de los paquetes, `var` tras los del tema y `src` al final de la cascada. */
    app?: AppStyleFiles | null;
}

/** Ficheros `.scss` de un directorio, recursivo y en orden alfabético estable (sin parciales con guion bajo repetidos). */
export function walkScss(dir: string): string[] {
    const out: string[] = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) out.push(...walkScss(full));
        else if (e.name.endsWith('.scss')) out.push(full);
    }
    return out;
}

/** `Ext.panel.Panel` para `<srcDir>/panel/Panel.scss`. */
export function classOf(srcDir: string, file: string, namespace: string): string {
    const rel = path.relative(srcDir, file).replace(/\.scss$/, '').split(path.sep).join('.');
    return namespace ? `${namespace}.${rel}` : rel;
}

/** Elige los ficheros de la cadena (ver cabecera). El orden de los `src` sigue el de carga de las clases y, a igualdad, el de la cadena. */
export function selectStyleFiles(chain: StylePackage[], opts: SelectOptions = {}): StyleSelection {
    const namespace = opts.namespace ?? 'Ext';
    const wanted = opts.classes == null ? null : [...opts.classes];
    const rank = new Map<string, number>((wanted ?? []).map((c, i) => [c, i]));
    const extra = new Set(opts.include ?? []);

    const etc: StyleFile[] = [];
    const vars: StyleFile[] = [];
    const src: Array<StyleFile & { chain: number }> = [];
    const jsFiles = new Set<string>();
    const resourceDirs: string[] = [];

    chain.forEach((p, chainIndex) => {
        p.jsExtensions.forEach((f) => jsFiles.add(f));
        resourceDirs.push(...p.resources);
        if (p.etc) for (const f of importOrder(p.etc).files) etc.push({ path: f, pkg: p.name, band: 'etc', className: null });
        if (p.var) for (const f of walkScss(p.var)) vars.push({ path: f, pkg: p.name, band: 'var', className: classOf(p.var, f, namespace) });
        for (const s of p.src) {
            if (fs.statSync(s).isFile()) {
                // Raíz de imports (p. ej. `font-awesome/sass/src/all.scss`): se sigue como Cmd y no tiene clase.
                for (const f of importOrder(s).files) src.push({ path: f, pkg: p.name, band: 'src', className: null, chain: chainIndex });
            } else {
                for (const f of walkScss(s)) src.push({ path: f, pkg: p.name, band: 'src', className: classOf(s, f, namespace), chain: chainIndex });
            }
        }
    });

    if (opts.app) {
        etc.push(...opts.app.etc);
        vars.push(...opts.app.var);
        opts.app.resourceDirs.forEach((d) => resourceDirs.push(d));
        opts.app.jsFiles.forEach((f) => jsFiles.add(f));
    }
    const files: StyleFile[] = [...etc, ...vars];
    const excluded: StyleFile[] = [];
    const withoutClass: StyleFile[] = [];
    const chosen: Array<StyleFile & { chain: number }> = [];
    for (const f of src) {
        // Sin clase (la ruta no corresponde a ninguna clase del SDK) ⇒ siempre. Con clase ⇒ si está en el bundle o en `include`.
        if (f.className !== null && opts.knownClass && !opts.knownClass(f.className)) f.className = null;
        if (f.className === null) chosen.push(f);
        else if (wanted === null || rank.has(f.className) || extra.has(f.className)) chosen.push(f);
        else excluded.push(f);
    }
    // Orden: ficheros sin clase primero (alfabético estable, ya vienen así), luego por orden de carga de la clase y cadena.
    const order = (f: StyleFile & { chain: number }) => (f.className === null ? -1 : (rank.get(f.className) ?? Number.MAX_SAFE_INTEGER));
    chosen.sort((a, b) => order(a) - order(b) || a.chain - b.chain);
    for (const f of chosen) {
        files.push(f);
        if (f.className === null) withoutClass.push(f);
    }
    // `src` de la app: siempre los últimos, para que sus reglas cascaden sobre las del tema.
    if (opts.app) {
        files.push(...opts.app.src);
        excluded.push(...opts.app.excluded);
    }
    return { files, excluded, withoutClass, jsFiles: [...jsFiles], resourceDirs };
}

/** Nombres de clase definidos (`Ext.define('Nombre', …)`) en las fuentes ordenadas del bundle, en orden de carga. */
export function classNamesFromSources(sources: Array<[string, string]>): string[] {
    const names = new Set<string>();
    const re = /Ext\.define\(\s*(['"])([\w.$]+)\1/g;
    for (const [, text] of sources) {
        let m: RegExpExecArray | null;
        while ((m = re.exec(text))) names.add(m[2]);
    }
    return [...names];
}

/**
 * Clases del SDK deducidas de las rutas `<paquete>/src/a/B.js` ↔ `Ext.a.B` (para `knownClass`). Recorre todos los
 * paquetes instalados (también los que no tienen Sass, como el toolkit `modern`), no solo la cadena del tema.
 */
export function sdkClassSet(packageDirs: Iterable<string>, namespace = 'Ext'): Set<string> {
    const out = new Set<string>();
    const walkJs = (dir: string, base: string) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, e.name);
            if (e.isDirectory()) walkJs(full, base);
            else if (e.name.endsWith('.js')) out.add(`${namespace}.${path.relative(base, full).replace(/\.js$/, '').split(path.sep).join('.')}`);
        }
    };
    for (const pkg of new Set(packageDirs)) {
        const dir = path.join(pkg, 'src');
        if (fs.existsSync(dir)) walkJs(dir, dir);
    }
    return out;
}

// Fase 05 del plan de estilos: `compileThemeStyles` produce el CSS completo del tema (sin Vite todavía; la integración es la fase 06).
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { discoverPackages, resolveThemeChain, type ResolveThemeOptions } from './packages.ts';
import { selectStyleFiles, sdkClassSet, type SelectOptions } from './select.ts';
import { compileStyles } from './compile.ts';
import { applyFashionTolerances } from './tolerance.ts';
import { collectAppStyles, type AppStylesOptions } from './app.ts';
import { loadStylesCache, saveStylesCache, stylesCacheKey } from './cache-styles.ts';

export interface ThemeStylesOptions extends ResolveThemeOptions, Pick<SelectOptions, 'classes' | 'include'>, Pick<AppStylesOptions, 'sassDir' | 'appSrcDir' | 'namespace'> {
    /** Módulo de Sass ya cargado (tests); por defecto `sass-embedded` y, si falta, `sass`, resueltos desde `root`. */
    sass?: any;
    /** Directorio de la caché; sin él no se usa caché. */
    cacheDir?: string;
    verbose?: boolean;
}

export interface ThemeStylesResult {
    css: string;
    warnings: string[];
    /** `true` si el CSS salió de la caché (no se invocó a Sass). */
    cached: boolean;
    /** `src` omitidos por no estar su clase en el bundle. */
    excluded: string[];
    /** `src` sin clase, incluidos siempre. */
    withoutClass: string[];
    /** `sass/src` de la app sin clase asociada en `src/` (no entran; sirve para avisar de un namespace mal puesto). */
    appExcluded: string[];
    /** Namespace aplicado a `sass/src` de la app (`null`: sin directorio `sass` o sin clases de las que inferirlo). */
    appNamespace: string | null;
    /** Ficheros `.scss`/`.js` que intervienen en la compilación (para vigilarlos en desarrollo). */
    files: string[];
    /** Raíces de recursos de la cadena (fuentes e imágenes), para resolver las `url()`. */
    resourceDirs: string[];
}

/** Carga Dart Sass desde el proyecto: `sass-embedded` (binario nativo) y, si no está, `sass` (JS puro). */
/**
 * Valor por defecto de la opción `styles`: activo solo si el proyecto tiene un tema resoluble (SDK + tema modern) y Sass instalado.
 * Nunca lanza: sin tema o sin Sass devuelve `false` y el proyecto se comporta como sin estilos.
 */
export function detectStyles(root: string): boolean {
    try {
        const req = createRequire(path.join(root, 'package.json'));
        const hasSass = ['sass-embedded', 'sass'].some((name) => {
            try {
                req.resolve(name);
                return true;
            } catch {
                return false;
            }
        });
        return hasSass && resolveThemeChain({root}).length > 0;
    } catch {
        return false;
    }
}

export async function loadSass(root: string): Promise<any> {
    const req = createRequire(path.join(root, 'package.json'));
    const errors: string[] = [];
    for (const name of ['sass-embedded', 'sass']) {
        try {
            return await import(pathToFileURL(req.resolve(name)).href);
        } catch (e) {
            errors.push(`${name}: ${(e as Error).message.split('\n')[0]}`);
        }
    }
    throw new Error(`[styles] No hay Sass instalado (instala "sass-embedded" o "sass" con bun add -d). ${errors.join(' | ')}`);
}

const sdkVersion = (dir: string): string => {
    try {
        return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version ?? '?';
    } catch {
        return '?';
    }
};

export async function compileThemeStyles(opts: ThemeStylesOptions): Promise<ThemeStylesResult> {
    const chain = resolveThemeChain(opts);
    const known = sdkClassSet([...discoverPackages(opts.root, opts.packages).values()].map((p) => p.dir));
    const app = collectAppStyles({ root: opts.root, sassDir: opts.sassDir, appSrcDir: opts.appSrcDir, namespace: opts.namespace, include: opts.include });
    const sel = selectStyleFiles(chain, { classes: opts.classes, include: opts.include, knownClass: (c) => known.has(c), app });
    if (opts.verbose && app?.excluded.length) {
        const ns = app.namespace === null ? '(sin clases en src/)' : app.namespace === '' ? '(cualquiera)' : app.namespace;
        console.log(`[styles] ${app.excluded.length} .scss de sass/src sin clase en src/ (namespace ${ns}), no entran: ${app.excluded.map((f) => path.relative(app.sassDir, f.path)).join(', ')}`);
    }
    if (opts.verbose && sel.withoutClass.length) {
        console.log(`[styles] ${sel.withoutClass.length} src sin clase asociada, incluidos siempre: ${sel.withoutClass.map((f) => path.basename(f.path)).join(', ')}`);
    }
    const sass = opts.sass ?? (await loadSass(opts.root));
    const result = (css: string, warnings: string[], cached: boolean): ThemeStylesResult => ({
        css,
        warnings,
        cached,
        excluded: sel.excluded.map((f) => f.path),
        withoutClass: sel.withoutClass.map((f) => f.path),
        appExcluded: (app?.excluded ?? []).map((f) => f.path),
        appNamespace: app?.namespace ?? null,
        // Los `src` omitidos de la app también se vigilan: guardarlos con el nombre bien puesto los activa.
        files: [...sel.files.map((f) => f.path), ...sel.jsFiles, ...(app?.excluded ?? []).map((f) => f.path)],
        resourceDirs: sel.resourceDirs,
    });

    let key = '';
    if (opts.cacheDir) {
        key = stylesCacheKey({
            files: [...sel.files.map((f) => f.path), ...sel.jsFiles],
            // Clases seleccionadas: la lista de ficheros ya las refleja; el orden también (cambia la cascada).
            extra: [],
            salt: ['styles-v2', String(sass.info ?? 'sass'), ...chain.map((p) => `${p.name}@${sdkVersion(p.dir)}`)],
        });
        const hit = loadStylesCache(key, opts.cacheDir);
        if (hit) return result(hit.css, hit.warnings, true);
    }

    const sources = applyFashionTolerances(sel.files.map((f) => ({ path: f.path, text: fs.readFileSync(f.path, 'utf8') })));
    const byPath = new Map(sel.files.map((f) => [f.path, f]));
    const compiled = await compileStyles({
        sass,
        sources,
        jsFiles: sel.jsFiles,
        resourceDirs: sel.resourceDirs,
        describe: (file) => {
            const f = byPath.get(file);
            return f ? `${f.band}/${f.pkg}${f.className ? ` (clase ${f.className})` : ''}` : undefined;
        },
    });
    if (opts.cacheDir) saveStylesCache(key, { css: compiled.css, warnings: compiled.warnings }, opts.cacheDir);
    return result(compiled.css, compiled.warnings, false);
}

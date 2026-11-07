import path from 'path';
import {scanExtSDK, type ScanResult} from './scanner.ts';
import {clearCacheDir, computeFilesHash, loadCache, saveCache} from './cache.ts';
import {parsePhase} from './phases/parsePhase.ts';
import {graphPhase} from './phases/graphPhase.ts';
import {releaseAfterGraph, releaseAfterFilter, releaseAfterOrderedSources} from './phases/enrichAndClean.ts';
import {markOverridePhase} from './phases/markOverridePhase.ts';
import {filterPhase} from './phases/filterPhase.ts';
import {concatPhase, orderedSourcesOf, type OutputMode} from './phases/concatPhase.ts';
import {listAppSourceFiles} from './analyzer.ts';
import {resolveProjectPaths, type ProjectPaths} from './constants.ts';
import {dumpOrder} from './debug.ts';
import {buildOverrideManifest, formatManifestInfo} from './override-manifest.ts';
import {classNamesFromSources} from './styles/select.ts';
import {detectStyles} from './styles/index.ts';
import type {ParseResult} from './parser.ts';

/** Opciones de los estilos del framework (módulo virtual `virtual:extjs.css`). */
export interface StylesOptions {
    /** Tema (`sencha.name` o nombre npm); por defecto el único `@sencha/*-theme-*` de package.json. */
    theme?: string;
    /** Directorios de paquetes locales extra donde buscar paquetes y temas. */
    packages?: string[];
    /** Clases cuyo `src` debe entrar aunque el tree-shaking no las incluya. */
    include?: string[];
    /** Con `false`, `virtual:extjs` no importa el CSS: hay que importar `virtual:extjs.css` a mano. Por defecto `true`. */
    inject?: boolean;
    /** Directorio `sass` de la app (relativo a la raíz): `etc/all.scss`, `var/**` y `src/**` estándar de Cmd. Por defecto `sass`; si no existe, se ignora. */
    sassDir?: string;
    /** `sass.namespace` de Cmd para `sass/src` de la app. Por defecto, el prefijo más frecuente de las clases de `src/`; `''` casa con todos. */
    namespace?: string;
}

export interface BuildOptions {
    verbose?: boolean;
    /** @deprecated Sin efecto: el orden del bundle solo depende de hardDeps, que no admiten ciclos. Se conserva por compatibilidad. */
    strictCycles?: boolean;
    treeShake?: boolean;
    forceRebuildCache?: boolean;
    stripDebug?: boolean;
    stripComments?: boolean;
    /** Minifica el SDK concatenado (espacios y sintaxis; sin renombrar identificadores). */
    minify?: boolean;
    /** Con `minify`, renombra además las variables locales (nunca globales ni propiedades). Experimental. */
    minifyIdentifiers?: boolean;
    /**
     * Genera un mapa de fuentes del bundle hacia los archivos originales del SDK (`BuildResult.sourceMap`, JSON V3 con
     * `sourcesContent`). Con `false` (default) el resultado es idéntico al de siempre.
     */
    sourcemap?: boolean;
    /**
     * Compila los estilos del tema con Dart Sass (sin Sencha Cmd) y los sirve como `virtual:extjs.css`. Por defecto se activa solo si el proyecto tiene un tema modern y `sass-embedded`/`sass`; `false` lo desactiva.
     * `true` usa el tema de package.json; un objeto permite elegir tema y otras opciones. Requiere `sass-embedded` o `sass` en el proyecto.
     */
    styles?: boolean | StylesOptions;
    output?: OutputMode;
    /** Raíz del proyecto (SDK en `node_modules`, `src/` de la app y caché). Por defecto `process.cwd()`; el plugin usa `config.root` de Vite. */
    root?: string;
}

export type ResolvedBuildOptions = Required<BuildOptions>;

export interface BuildResult {
    code: string;
    /** Mapa V3 serializado del bundle evaluado hacia los archivos del SDK; `null` sin la opción `sourcemap`. */
    sourceMap: string | null;
    /** Clases `Ext.define` del bundle en orden de carga (solo con la opción `styles`; si no, `[]`): los estilos eligen con ellas qué `src` compilar. */
    classes: string[];
}

/** Única fuente de verdad de los valores por defecto del plugin. */
export function resolveOptions(options: BuildOptions = {}): ResolvedBuildOptions {
    // Una opción con valor `undefined` no debe pisar su default (con el spread, `treeShake: undefined` apagaba el tree-shaking).
    const defined = Object.fromEntries(Object.entries(options).filter(([, value]) => value !== undefined));
    return {
        verbose: false,
        strictCycles: false,
        treeShake: true,
        forceRebuildCache: false,
        stripDebug: true,
        stripComments: false,
        minify: false,
        minifyIdentifiers: false,
        sourcemap: false,
        output: 'eval',
        root: process.cwd(),
        ...defined,
        // Default de `styles`: activo si hay tema y Sass en la raíz (ya resuelta); `false`/`true`/objeto explícitos mandan.
        styles: defined.styles ?? detectStyles((defined.root as string | undefined) ?? process.cwd()),
    };
}

/**
 * Clave de caché: el resultado depende del SDK, de los boot files (ambos en `scan.allFiles`)
 * y, con tree-shaking, del código de la aplicación que decide qué clases sobreviven.
 */
function computeCacheKey(scan: ScanResult, treeShake: boolean, paths: ProjectPaths): string {
    const appFiles = treeShake ? listAppSourceFiles(paths.appSrcDir) : [];
    return computeFilesHash([...scan.allFiles, ...appFiles], `treeShake=${treeShake}`, paths.root);
}

function logScanSummary(scan: ScanResult): void {
    console.log(`  Core: ${scan.srcFiles.core.length} archivos`);
    console.log(`  Modern: ${scan.srcFiles.modern.length} archivos`);
    console.log(`  Treegrid: ${scan.srcFiles.treegrid.length} archivos`);
    console.log(`  Core overrides: ${scan.overridesFiles.core.length} archivos`);
    console.log(`  Modern overrides: ${scan.overridesFiles.modern.length} archivos`);
    console.log(`  Total: ${scan.allFiles.length} archivos`);
}

interface OrderedSourcesOptions {
    verbose?: boolean;
    treeShake?: boolean;
    /** Directorio de la app que decide qué clases sobreviven al tree-shaking (por defecto `src/`). */
    appSrcDir?: string;
    /**
     * Diagnóstico/tests: recibe los registros al terminar cada etapa de liberación ('filter' y 'ordered-sources'). No se devuelven en el
     * resultado a propósito: un objeto devuelto que contiene los registros queda referenciado por el llamador
     * (el registro del intérprete lo retiene) y mantendría todo el grafo vivo durante `concatPhase`.
     */
    inspectRecords?: (fileRecords: (ParseResult | null)[], stage: 'filter' | 'ordered-sources') => void;
}

/**
 * Fases parse → mark-override → graph → enrich → filter (que fija el orden) y extracción del texto ordenado.
 * Libera la memoria de los registros en cada etapa (ver `phases/enrichAndClean.ts`). Al estar en su propia función,
 * los registros y el grafo quedan inalcanzables al retornar, antes de que `concatPhase` cree sus copias del bundle.
 *
 * @param files - archivos del SDK a procesar
 */
export function collectOrderedSources(files: string[], options: OrderedSourcesOptions = {}): Array<[string, string]> {
    const {verbose = false, treeShake = true, appSrcDir, inspectRecords} = options;

    const parseResult = parsePhase(files, verbose);
    markOverridePhase(parseResult.fileRecords, verbose);

    const graphResult = graphPhase(parseResult.fileRecords, verbose);

    const {overrideNamesByTarget} = graphResult;

    releaseAfterGraph(parseResult.fileRecords);

    filterPhase(
        graphResult.primaryClassNames,
        graphResult.classNameToRecord,
        treeShake,
        verbose,
        graphResult.xtypeToClass,
        overrideNamesByTarget,
        graphResult.aliasToClass,
        appSrcDir
    );
    // filterPhase ya leyó source (collectSdkXtypeClosure) y hardDeps (dump*): ahora sí se puede liberar
    releaseAfterFilter(parseResult.fileRecords);
    inspectRecords?.(parseResult.fileRecords, 'filter');

    if (verbose) logOverrideManifest(overrideNamesByTarget, graphResult.classNameToRecord);

    const orderedSources = orderedSourcesOf(parseResult.fileRecords);
    releaseAfterOrderedSources(parseResult.fileRecords);
    inspectRecords?.(parseResult.fileRecords, 'ordered-sources');
    return orderedSources;
}

/**
 * Ejecuta el pipeline completo: {@link collectOrderedSources} y concat.
 * Al terminar guarda en caché las fuentes ya ordenadas.
 *
 * @param scan - resultado del escaneo del SDK
 * @param options - opciones ya resueltas
 * @param cacheKey - clave bajo la que se guarda el resultado
 * @param paths - rutas del proyecto (app y caché)
 */
function executeBuildPipeline(scan: ScanResult, options: ResolvedBuildOptions, cacheKey: string, paths: ProjectPaths): BuildResult {
    const {verbose, treeShake, stripDebug, stripComments, minify, minifyIdentifiers, sourcemap, output} = options;
    if (verbose) console.log('[bundle] Caché miss, construyendo...');

    const orderedSources = collectOrderedSources(scan.allFiles, {verbose, treeShake, appSrcDir: paths.appSrcDir});
    dumpOrder('concat', orderedSources.map(([file]) => path.basename(file)));
    const {code, map} = concatPhase(orderedSources, verbose, stripDebug, output, stripComments, minify, minifyIdentifiers, sourcemap);

    saveCache(cacheKey, {orderedSources}, paths.cacheDir);

    return {code, sourceMap: map ? JSON.stringify(map) : null, classes: options.styles ? classNamesFromSources(orderedSources) : []};
}

function logOverrideManifest(
    overrideNamesByTarget: Map<string, string[]>,
    classNameToRecord: Map<string, ParseResult | null>
): void {
    const manifest = buildOverrideManifest(overrideNamesByTarget, classNameToRecord);
    if (Object.keys(manifest).length > 0) {
        console.log(formatManifestInfo(manifest));
    }
}

/**
 * Orquestador principal del bundling de Ext JS.
 * Escanea el SDK, consulta la caché de disco y, si falla, ejecuta el pipeline completo.
 *
 * @param options - opciones del plugin (ver {@link resolveOptions} para los defaults)
 * @returns {code, sourceMap} bundle compilado
 */
export async function buildExtjsBundle(options: BuildOptions = {}): Promise<BuildResult> {
    const resolved = resolveOptions(options);
    const {verbose, forceRebuildCache, treeShake, stripDebug, stripComments, minify, minifyIdentifiers, sourcemap, output, root} = resolved;
    const paths = resolveProjectPaths(root);

    if (forceRebuildCache) {
        if (verbose) console.log('[bundle] Limpiando caché debido a forceRebuildCache...');
        clearCacheDir(paths.cacheDir);
    }

    if (verbose) console.log('[bundle] Escaneando archivos del SDK...');
    const scan = scanExtSDK(paths);
    if (verbose) logScanSummary(scan);

    const cacheKey = computeCacheKey(scan, treeShake, paths);
    const cached = loadCache(cacheKey, paths.cacheDir);
    if (cached) {
        const {code, map} = concatPhase(cached.orderedSources, verbose, stripDebug, output, stripComments, minify, minifyIdentifiers, sourcemap);
        return {code, sourceMap: map ? JSON.stringify(map) : null, classes: resolved.styles ? classNamesFromSources(cached.orderedSources) : []};
    }

    return executeBuildPipeline(scan, resolved, cacheKey, paths);
}

import { logPhase } from './pipelinePhases.ts';
import {
  APP_SRC_DIR,
  analyzeAppDependencies,
  ensureOverrideTargetsIncluded,
  collectSdkXtypeClosure,
} from '../analyzer.ts';
import { validateXtypes, formatXtypeErrorsForVite } from '../xtype-validator.ts';
import { buildGraph, type GraphNode } from '../graph.ts';
import PrimaryClassManager from '../primary-classes.ts';
import { dumpOrder, dumpRecords } from '../debug.ts';
import type { ParseResult } from '../parser.ts';

const IMPLICIT_DEPS = [
  'Ext',
  'Ext.lang.Error',
  'Ext.lang.Date',
  'Ext.lang.Object',
  'Ext.lang.Assert',
  'Ext.Object',
  'Ext.Date',
  'Ext.Error',
  'Ext.Assert',
  'Ext.Boot',
  'Ext.platformTags',
  'Ext.ClassManager',
  'Ext.Loader',
  // Element.animate (núcleo) usa Ext.fx.Animation y Ext.Animator (alternateClassName de CssTransition) sin
  // declararlos en `requires`: Cmd los deduce por uso. Sin ellos, expandir un nodo del árbol falla ("reading 'run'").
  'Ext.fx.Animation',
  'Ext.fx.runner.CssTransition',
];

export interface FilterPhaseResult {
  filteredOrder: string[];
}

/**
 * Avisa de las clases `Ext.*` usadas por la app que no existen en el SDK (nombre mal escrito o clase de otro
 * paquete). Antes se descartaban en silencio. Las clases de la propia app no se avisan: no pertenecen al SDK.
 */
function warnUnknownSdkClasses(usedClasses: string[], classNameToRecord: Map<string, ParseResult | null>): void {
  const unknown = usedClasses.filter((name) => name.startsWith('Ext.') && !classNameToRecord.has(name));
  for (const name of unknown) {
    console.warn(`[bundle] ⚠ La app usa "${name}", que no existe en el SDK; no se incluirá`);
  }
}

/** Sin tree-shaking toda clase del SDK se conserva (buildLoadOrder solo emite clases primarias o usadas). */
function markAllClassesAsUsed(primaryMgr: PrimaryClassManager, graph: Map<string, GraphNode>): void {
  for (const className of graph.keys()) primaryMgr.markAsUsedByUser(className);
}

/** Gestor con las clases que el runtime de Ext necesita siempre (y sus overrides) como primarias. */
function createPrimaryManager(
  graph: Map<string, GraphNode>,
  overridesByTarget: Map<string, string[]>
): PrimaryClassManager {
  const primaryMgr = new PrimaryClassManager(graph);

  for (const dep of IMPLICIT_DEPS) {
    primaryMgr.markAsPrimary(dep);
  }

  for (const dep of IMPLICIT_DEPS) {
    for (const override of overridesByTarget.get(dep) || []) {
      primaryMgr.markAsPrimary(override);
    }
  }

  return primaryMgr;
}

/**
 * Valida que todo xtype sin clase conocida sea resolvible.
 * @throws si queda alguno sin resolver: el build no puede continuar con xtypes desconocidos.
 */
function assertNoUnmappedXtypes(unmappedXtypes: Set<string>, verbose: boolean): void {
  if (unmappedXtypes.size === 0) return;

  const validation = validateXtypes(unmappedXtypes, verbose);
  console.error(formatXtypeErrorsForVite(validation));
  throw new Error(`[ExtJS] ${validation.count} unmapped xtype(s) found. Cannot continue build.`);
}

/**
 * Clases del SDK que la aplicación necesita: lo que `src/` usa, más los targets de sus overrides y la clausura de
 * xtypes del SDK. `null` si el análisis no detectó ninguna (el llamador conservará el SDK completo).
 *
 * @throws si la app usa xtypes que no existen (ver {@link assertNoUnmappedXtypes})
 */
function resolveUsedClasses(
  classNameToRecord: Map<string, ParseResult | null>,
  verbose: boolean,
  xtypeToClass: Map<string, string>,
  overridesByTarget: Map<string, string[]>,
  aliasToClass: Map<string, string>,
  appSrcDir: string
): Set<string> | null {
  if (verbose) console.log('[bundle] Analizando dependencias de la aplicación...');
  const { classes: usedClasses, unmappedXtypes } = analyzeAppDependencies(appSrcDir, {
    xtypeToClass,
    aliasToClass,
  });

  assertNoUnmappedXtypes(unmappedXtypes, verbose);

  if (usedClasses.length === 0) {
    if (verbose) console.log('[bundle] ⚠ No se detectaron clases usadas, incluyendo SDK completo');
    return null;
  }

  if (verbose) {
    console.log(`  Clases usadas detectadas: ${usedClasses.length}`);
    console.log(`  ${usedClasses.slice(0, 5).join(', ')}${usedClasses.length > 5 ? ', ...' : ''}`);
  }

  warnUnknownSdkClasses(usedClasses, classNameToRecord);

  let usedSet = new Set(usedClasses);
  usedSet = ensureOverrideTargetsIncluded(usedSet, overridesByTarget);
  return collectSdkXtypeClosure(usedSet, classNameToRecord, xtypeToClass);
}

/**
 * Decide qué clases se conservan y devuelve el gestor que las ordena. Con tree-shaking solo sobreviven las
 * primarias, las que usa la app y sus dependencias; sin él (o si la app no usa ninguna) se conserva todo el SDK.
 */
function selectClassesToKeep(
  classNameToRecord: Map<string, ParseResult | null>,
  treeShake: boolean,
  verbose: boolean,
  xtypeToClass: Map<string, string> = new Map(),
  overridesByTarget: Map<string, string[]> = new Map(),
  aliasToClass: Map<string, string> = new Map(),
  appSrcDir: string = APP_SRC_DIR
): PrimaryClassManager {
  const graph = buildGraph(classNameToRecord);
  const primaryMgr = createPrimaryManager(graph, overridesByTarget);

  const usedSet = treeShake
    ? resolveUsedClasses(classNameToRecord, verbose, xtypeToClass, overridesByTarget, aliasToClass, appSrcDir)
    : null;

  if (usedSet) {
    for (const className of usedSet) primaryMgr.markAsUsedByUser(className);
  } else {
    markAllClassesAsUsed(primaryMgr, graph);
  }

  primaryMgr.markOverridesOfPreserved(overridesByTarget);

  return primaryMgr;
}

/** Asigna a cada registro su posición en `order` (null si quedó fuera, p. ej. por tree-shaking). */
export function assignOrderIndex(
  classNameToRecord: Map<string, ParseResult | null>,
  order: string[]
): void {
  for (const rec of new Set(classNameToRecord.values())) {
    if (rec) rec.orderIndex = null;
  }
  order.forEach((className, index) => {
    const rec = classNameToRecord.get(className);
    if (rec && rec.orderIndex === null) rec.orderIndex = index;
  });
}

/**
 * Fase 4: Filter and Tree-Shake
 * Filtra clases según tree-shake y marca qué debe preservarse.
 */
export function filterPhase(
  primaryClassNames: Set<string>,
  classNameToRecord: Map<string, ParseResult | null>,
  treeShake: boolean,
  verbose: boolean,
  xtypeToClass: Map<string, string> = new Map(),
  overridesByTarget: Map<string, string[]> = new Map(),
  aliasToClass: Map<string, string> = new Map(),
  appSrcDir: string = APP_SRC_DIR
): FilterPhaseResult {
  if (verbose) logPhase('filter', 'Filtrado y clases primarias...');

  const knownClasses = [...classNameToRecord.keys()].filter((className) => primaryClassNames.has(className));

  const primaryMgr = selectClassesToKeep(
    classNameToRecord,
    treeShake,
    verbose,
    xtypeToClass,
    overridesByTarget,
    aliasToClass,
    appSrcDir
  );

  const orderedByPrimary = primaryMgr.buildLoadOrder();
  if (verbose) console.log(`[bundle] Orden primario: ${orderedByPrimary.length} clases`);

  const classesToPreserve = new Set<string>();
  for (const className of orderedByPrimary) {
    if (primaryMgr.shouldPreserve(className)) {
      classesToPreserve.add(className);
    }
  }

  if (treeShake && verbose && knownClasses.length > 0) {
    const percent = Math.round((100 * classesToPreserve.size) / knownClasses.length);
    console.log(`[bundle] Tree-shaking: ${knownClasses.length} → ${classesToPreserve.size} clases (${percent}%)`);
  }

  const filteredOrder = orderedByPrimary.filter((className) => primaryClassNames.has(className));
  if (verbose) console.log(`[bundle] Orden final: ${filteredOrder.length} clases`);

  assignOrderIndex(classNameToRecord, filteredOrder);
  dumpRecords('filter', [...new Set(classNameToRecord.values())], classNameToRecord);
  dumpOrder('filter', filteredOrder);

  return { filteredOrder };
}

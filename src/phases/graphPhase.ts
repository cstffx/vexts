import { logPhase } from './pipelinePhases.ts';
import { buildXtypeMap, type XtypeMapResult } from '../xtype-detection.ts';
import { buildAliasTypeMaps, buildAliasToClassMap, type AliasMaps } from '../alias-types.ts';
import { allAsts, type ParseResult } from '../parser.ts';
import { buildGraph, validateGraph } from '../graph.ts';
import { dumpRecords } from '../debug.ts';

export interface GraphPhaseResult {
  classNameToRecord: Map<string, ParseResult | null>;
  overridesByTarget: Map<string, (ParseResult | null)[]>;
  /** target → nombres de clase de sus overrides. Se calcula aquí porque necesita `ast`, que `releaseAfterGraph` descarta. */
  overrideNamesByTarget: Map<string, string[]>;
  primaryClassNames: Set<string>;
  xtypeToClass: Map<string, string>;
  aliasMaps: AliasMaps;
  aliasToClass: Map<string, string>;
}

function collectPrimaryClassNames(fileRecords: (ParseResult | null)[]): Set<string> {
  const names = new Set<string>();
  for (const rec of fileRecords.filter((r): r is ParseResult => r !== null)) {
    for (const ast of allAsts(rec)) {
      names.add(ast.className);
      ast.alternateClassName.forEach((alt) => names.add(alt));
    }
    if (rec.pragma?.defines) {
      rec.pragma.defines.forEach((def) => names.add(def));
    }
  }
  return names;
}

/** ¿Alcanza `target` desde `start` siguiendo hardDeps? (BFS) */
function reachesHardDep(
  start: ParseResult,
  target: string,
  classNameToRecord: Map<string, ParseResult | null>
): boolean {
  const seen = new Set<string>();
  const queue: ParseResult[] = [start];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const dep of current.hardDeps) {
      if (dep === target) return true;
      if (seen.has(dep)) continue;
      seen.add(dep);
      const next = classNameToRecord.get(dep);
      if (next) queue.push(next);
    }
  }
  return false;
}

const WILDCARD_SUFFIX = '.*';

/** Nombres propios de clase (className y @define), sin alternateClassName, ordenados para ser deterministas. */
function collectOwnClassNames(fileRecords: (ParseResult | null)[]): string[] {
  const names = new Set<string>();
  for (const rec of fileRecords) {
    if (rec) allAsts(rec).forEach((ast) => names.add(ast.className));
    rec?.pragma?.defines.forEach((define) => names.add(define));
  }
  return [...names].sort();
}

/**
 * Expande las dependencias con comodín (`Ext.grid.menu.*`) a las clases de ese paquete, un solo nivel
 * (como Sencha Cmd): `Ext.foo.*` incluye `Ext.foo.A` pero no `Ext.foo.bar.B`.
 *
 * - Nunca se añade la propia clase ni una que ya dependa de ella por hardDeps (no crea ciclos).
 * - Un comodín sin coincidencias se avisa y se descarta.
 */
function expandWildcardDeps(
  fileRecords: (ParseResult | null)[],
  classNameToRecord: Map<string, ParseResult | null>
): void {
  const ownNames = collectOwnClassNames(fileRecords);

  const classesIn = (prefix: string): string[] =>
    ownNames.filter((name) => name.startsWith(prefix) && !name.slice(prefix.length).includes('.'));

  for (const rec of fileRecords) {
    if (!rec) continue;
    const self = rec.ast?.className ?? rec.pragma?.defines[0];

    for (const [deps, isHard] of [[rec.hardDeps, true], [rec.softDeps, false]] as const) {
      for (const dep of [...deps]) {
        if (!dep.endsWith(WILDCARD_SUFFIX)) continue;
        deps.delete(dep);

        const matches = classesIn(dep.slice(0, -1));
        if (matches.length === 0) {
          console.warn(`[graph] El comodín "${dep}" de "${self ?? rec.file}" no coincide con ninguna clase`);
          continue;
        }

        for (const match of matches) {
          const matchRec = classNameToRecord.get(match);
          if (!matchRec || matchRec === rec) continue;
          if (isHard && self && reachesHardDep(matchRec, self, classNameToRecord)) continue;
          deps.add(match);
        }
      }
    }
  }
}

/**
 * Un alias 'A.b.C' (alternateClassName) se registra dentro del namespace 'A.b', que solo existe
 * cuando se define alguna clase 'A.b.*'. Si el alias se procesa antes, falla con
 * "Cannot read properties of undefined". Se añade como dependencia dura el orden:
 * la clase con alias va después de las clases de su namespace (sin crear ciclos directos).
 */
function addAlternateNamespaceDeps(
  fileRecords: (ParseResult | null)[],
  classNameToRecord: Map<string, ParseResult | null>
): void {
  const classNames = fileRecords.flatMap((r) => (r ? allAsts(r).map((ast) => ast.className) : []));

  for (const rec of fileRecords) {
    if (!rec?.ast?.className) continue;
    const self = rec.ast.className;
    const ownNames = new Set(allAsts(rec).map((ast) => ast.className));
    const alternates = allAsts(rec).flatMap((ast) => ast.alternateClassName);

    for (const alt of alternates) {
      const dot = alt.lastIndexOf('.');
      if (dot < 0) continue;
      const nsPrefix = alt.slice(0, dot) + '.';
      if (nsPrefix === 'Ext.') continue; // namespace raíz: no es un orden útil y crea ciclos masivos

      for (const other of classNames) {
        if (ownNames.has(other) || !other.startsWith(nsPrefix)) continue;
        const otherRec = classNameToRecord.get(other);
        // Solo si 'other' no alcanza ya a 'self' por hardDeps: así la arista nunca crea un ciclo.
        if (!otherRec || reachesHardDep(otherRec, self, classNameToRecord)) continue;
        rec.hardDeps.add(other);
      }
    }
  }
}

/** target → nombres de clase de sus overrides (sin entradas sin className). */
function collectOverrideNames(overridesByTarget: Map<string, (ParseResult | null)[]>): Map<string, string[]> {
  const namesByTarget = new Map<string, string[]>();
  for (const [target, overrideRecs] of overridesByTarget) {
    const names = overrideRecs
      .map((rec) => rec?.ast?.className ?? (rec?.pragma?.override ? rec.pragma.defines[0] : undefined))
      .filter((name): name is string => Boolean(name));
    namesByTarget.set(target, names);
  }
  return namesByTarget;
}

interface BuildClassNameIndexResult {
  classNameToRecord: Map<string, ParseResult | null>;
  overridesByTarget: Map<string, (ParseResult | null)[]>;
  allClassNames: Set<string>;
}

function buildClassNameIndex(fileRecords: (ParseResult | null)[]): BuildClassNameIndexResult {
  const classNameToRecord = new Map<string, ParseResult | null>();
  const overridesByTarget = new Map<string, (ParseResult | null)[]>();
  const allClassNames = new Set<string>();

  for (const rec of fileRecords.filter((r): r is ParseResult => r !== null)) {
    for (const ast of allAsts(rec)) {
      for (const name of [ast.className, ...ast.alternateClassName]) {
        classNameToRecord.set(name, rec);
        allClassNames.add(name);
      }
    }
    if (rec.pragma?.defines) {
      rec.pragma.defines.forEach((def) => {
        classNameToRecord.set(def, rec);
        allClassNames.add(def);
      });
    }
  }

  for (const rec of fileRecords.filter((r): r is ParseResult => r !== null)) {
    for (const ast of allAsts(rec)) {
      if (ast.extend) rec.hardDeps.add(ast.extend);
      ast.requires.forEach((r) => rec.hardDeps.add(r));
      ast.mixins.forEach((m) => rec.hardDeps.add(m));
      ast.uses.forEach((u) => rec.softDeps.add(u));
    }
    rec.runtimeRequires.forEach((r) => rec.softDeps.add(r));

    if (rec.ast?.override) {
      rec.hardDeps.add(rec.ast.override);
      if (!overridesByTarget.has(rec.ast.override)) {
        overridesByTarget.set(rec.ast.override, []);
      }
      overridesByTarget.get(rec.ast.override)!.push(rec);
    }

    // Override por pragma (`// @override X` sin `Ext.define`): va tras su clase objetivo, como uno declarado con `override:`.
    const pragmaTarget = rec.ast ? undefined : rec.pragma?.override;
    if (pragmaTarget) {
      rec.hardDeps.add(pragmaTarget);
      if (!overridesByTarget.has(pragmaTarget)) overridesByTarget.set(pragmaTarget, []);
      overridesByTarget.get(pragmaTarget)!.push(rec);
    }

    // Un archivo con varias clases no depende de sí mismo (p. ej. define B que extiende A del mismo archivo).
    const own = new Set(allAsts(rec).map((ast) => ast.className));
    for (const name of own) {
      rec.hardDeps.delete(name);
      rec.softDeps.delete(name);
    }

    if (!rec.overrides) {
      rec.overrides = [];
    }

    if (rec.pragma?.defines) {
      (rec.pragma.requires || []).forEach((r) => rec.hardDeps.add(r));
      (rec.pragma.uses || []).forEach((u) => rec.softDeps.add(u));
    }
  }

  for (const [target, overrideRecs] of overridesByTarget) {
    const targetRec = classNameToRecord.get(target);
    if (targetRec) {
      targetRec.overrides = overrideRecs;
    }
  }

  expandWildcardDeps(fileRecords, classNameToRecord);
  addAlternateNamespaceDeps(fileRecords, classNameToRecord);
  return { classNameToRecord, overridesByTarget, allClassNames };
}

/**
 * Fase 2: Graph Building
 * Enriquece fileRecords con hardDeps/softDeps calculados de AST + pragma.
 */
export function graphPhase(fileRecords: (ParseResult | null)[], verbose: boolean): GraphPhaseResult {
  if (verbose) logPhase('graph', 'Construyendo grafo de dependencias...');

  const { classNameToRecord, overridesByTarget, allClassNames } = buildClassNameIndex(fileRecords);
  if (verbose) console.log(`  ${classNameToRecord.size} nodos`);

  const graph = buildGraph(classNameToRecord);

  const warnings = validateGraph(graph);
  for (const warning of warnings) {
    console.warn(warning);
  }
  if (warnings.length > 0 && verbose) {
    console.warn(`[bundle] ⚠ ${warnings.length} warnings en el grafo`);
  }

  const primaryClassNames = collectPrimaryClassNames(fileRecords);

  const xtypeResult = buildXtypeMap(fileRecords);
  const xtypeToClass = xtypeResult.xtypeToClass;
  const aliasMaps = buildAliasTypeMaps(fileRecords);
  const aliasToClass = buildAliasToClassMap(fileRecords);

  if (verbose && xtypeToClass.size > 0) {
    console.log(`  ${xtypeToClass.size} xtypes mapeados`);
  }
  if (verbose) {
    const totalAliasTypes = Object.values(aliasMaps).reduce((sum, m) => sum + m.size, 0);
    if (totalAliasTypes > 0) {
      console.log(`  ${totalAliasTypes} alias types mapeados (ptype, ftype, store, etc.)`);
    }
  }

  dumpRecords('graph', fileRecords, classNameToRecord);

  return {
    classNameToRecord,
    overridesByTarget,
    overrideNamesByTarget: collectOverrideNames(overridesByTarget),
    primaryClassNames,
    xtypeToClass,
    aliasMaps,
    aliasToClass,
  };
}

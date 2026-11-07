import { allAsts, type ParseResult } from './parser.ts';

export interface AliasMaps {
  ptype: Map<string, string>;
  ftype: Map<string, string>;
  store: Map<string, string>;
  model: Map<string, string>;
  viewModel: Map<string, string>;
  viewController: Map<string, string>;
  layout: Map<string, string>;
}

export type AliasTypeKey = keyof AliasMaps;

const ALIAS_TYPE_MAP: Record<string, AliasTypeKey> = {
  'plugin.': 'ptype',
  'feature.': 'ftype',
  'store.': 'store',
  'model.': 'model',
  'viewmodel.': 'viewModel',
  'viewcontroller.': 'viewController',
  'layout.': 'layout',
};

/**
 * Construye mapeos para todos los tipos de alias desde fileRecords.
 * Soporta: ptype, ftype, store, model, viewModel, viewController, layout.
 */
export function buildAliasTypeMaps(fileRecords: (ParseResult | null)[]): AliasMaps {
  const maps: AliasMaps = {
    ptype: new Map(),
    ftype: new Map(),
    store: new Map(),
    model: new Map(),
    viewModel: new Map(),
    viewController: new Map(),
    layout: new Map(),
  };

  for (const rec of fileRecords.filter((r): r is ParseResult => r !== null)) {
    for (const ast of allAsts(rec)) {
      for (const aliasStr of ast.alias) {
        if (typeof aliasStr !== 'string') continue;

        for (const [prefix, mapKey] of Object.entries(ALIAS_TYPE_MAP)) {
          if (aliasStr.startsWith(prefix)) {
            maps[mapKey].set(aliasStr.replace(prefix, ''), ast.className);
            break;
          }
        }
      }
    }
  }

  return maps;
}

/**
 * Mapa global alias completo → clase (`layout.vbox` → `Ext.layout.VBox`, `plugin.gridfilters` → …).
 * Cubre todos los prefijos de alias del SDK, no solo los de {@link AliasMaps}. Si dos clases declaran el mismo
 * alias gana la primera.
 */
export function buildAliasToClassMap(fileRecords: (ParseResult | null)[]): Map<string, string> {
  const aliasToClass = new Map<string, string>();

  for (const rec of fileRecords) {
    if (!rec) continue;
    for (const ast of allAsts(rec)) {
      for (const alias of ast.alias) {
        if (typeof alias === 'string' && !aliasToClass.has(alias)) {
          aliasToClass.set(alias, ast.className);
        }
      }
    }
  }

  return aliasToClass;
}

/**
 * Resuelve valor a className usando mapeo específico.
 */
export function resolveAliasType(value: string, typeMap: Map<string, string> = new Map()): string | null {
  return typeMap.get(value) || null;
}

/**
 * Resuelve múltiples tipos de alias de una sola vez.
 */
export function resolveAllAliasTypes(values: Record<string, string>, aliasMaps: Partial<AliasMaps> = {}): Set<string> {
  const classes = new Set<string>();

  for (const [type, value] of Object.entries(values)) {
    if (!value || !aliasMaps[type as AliasTypeKey]) continue;

    const resolved = resolveAliasType(value, aliasMaps[type as AliasTypeKey]);
    if (resolved) {
      classes.add(resolved);
    }
  }

  return classes;
}

import { allAsts, type ParseResult } from './parser.ts';

export interface XtypeMapResult {
  xtypeToClass: Map<string, string>;
  aliases: Array<[string, string]>;
}

/**
 * Construye mapeo de xtypes a clases desde fileRecords.
 * Prioridad: xtype field > alias widget.X
 */
export function buildXtypeMap(fileRecords: (ParseResult | null)[]): XtypeMapResult {
  const xtypeToClass = new Map<string, string>();

  for (const rec of fileRecords.filter((r): r is ParseResult => r !== null)) {
    for (const ast of allAsts(rec)) {
      if (typeof ast.xtype === 'string') {
        xtypeToClass.set(ast.xtype, ast.className);
      }

      for (const aliasStr of ast.alias) {
        if (aliasStr.startsWith('widget.')) {
          const xtype = aliasStr.replace(/^widget\./, '');
          if (!xtypeToClass.has(xtype)) {
            xtypeToClass.set(xtype, ast.className);
          }
        }
      }
    }
  }

  return { xtypeToClass, aliases: Array.from(xtypeToClass.entries()) };
}

/**
 * Resuelve un xtype a className usando mapeo pre-construido.
 */
export function resolveXtype(xtype: string, xtypeToClass: Map<string, string> = new Map()): string | null {
  return xtypeToClass.get(xtype) || null;
}

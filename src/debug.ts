import path from 'path';
import type { ParseResult } from './parser.ts';

const enabled = new Set(
  (process.env.EXTJS_DEBUG ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
);

function debugOn(phase: string): boolean {
  return enabled.has('all') || enabled.has(phase);
}

function shortPath(file: string): string {
  const i = file.indexOf('@sencha/');
  return i >= 0 ? file.slice(i + '@sencha/'.length) : path.basename(file);
}

function clip(text: string, max = 100): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function classesOf(rec: ParseResult, classNameToRecord?: Map<string, ParseResult | null>): string[] {
  if (classNameToRecord) {
    const names: string[] = [];
    for (const [name, r] of classNameToRecord) if (r === rec) names.push(name);
    return names;
  }
  return [rec.ast?.className, ...(rec.pragma?.defines ?? [])].filter((n): n is string => !!n);
}

export function dumpRecords(
  phase: string,
  records: (ParseResult | null)[],
  classNameToRecord?: Map<string, ParseResult | null>
): void {
  if (!debugOn(phase)) return;
  const rows = records
    .filter((r): r is ParseResult => r !== null)
    .map((rec) => ({
      file: shortPath(rec.file),
      classes: clip(classesOf(rec, classNameToRecord).join(', ')),
      hardDeps: clip([...(rec.hardDeps ?? [])].join(', ')),
      softDeps: clip([...(rec.softDeps ?? [])].join(', ')),
      orderIndex: rec.orderIndex,
      isOverride: rec.isOverrides,
      overrides: rec.overrides?.length ?? 0,
    }));
  console.log(`[debug:${phase}] ${rows.length} registros`);
  console.table(rows);
}

export function dumpOrder(phase: string, order: string[], overrideNames: Set<string> = new Set()): void {
  if (!debugOn(phase)) return;
  console.log(`[debug:${phase}] ${order.length} entradas en orden`);
  console.table(order.map((name, index) => ({ index, name, isOverride: overrideNames.has(name) })));
}

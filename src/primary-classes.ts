import type { GraphNode as FullGraphNode } from './graph.ts';

/** Lo único que el gestor lee de cada nodo: sus dependencias. */
export type GraphNode = Pick<FullGraphNode, 'hardDeps'> & Partial<Pick<FullGraphNode, 'softDeps'>>;

export interface ClassMetadata {
  className: string;
  isPrimaryPure: boolean;
  isPrimaryTransitive: boolean;
  isUsedByUser: boolean;
  loadOrder: number;
  loadGroup: string | null;
  shouldPreserve: boolean;
}

export class PrimaryClassManager {
  private graph: Map<string, GraphNode>;
  private readonly primaryPure: Set<string>;
  private readonly primaryTransitive: Set<string>;
  private readonly usedByUser: Set<string>;
  private loadOrder: Map<string, number>;
  private loadGroup: Map<string, string>;
  private processedInOrder: string[];
  private readonly primaryCallOrder: string[];

  constructor(graph: Map<string, GraphNode>) {
    this.graph = graph;
    this.primaryPure = new Set();
    this.primaryTransitive = new Set();
    this.usedByUser = new Set();
    this.loadOrder = new Map();
    this.loadGroup = new Map();
    this.processedInOrder = [];
    this.primaryCallOrder = [];
  }

  markAsPrimary(className: string): void {
    if (this.primaryPure.has(className)) return;

    this.primaryPure.add(className);
    this.primaryCallOrder.push(className);

    this._markDependenciesAsTransitive(className, className);
  }

  markAsUsedByUser(className: string): void {
    this.usedByUser.add(className);
    this._markDependenciesAsTransitive(className, className);
  }

  markOverridesOfPreserved(overridesByTarget: Map<string, string[]>): void {
    let changed = true;
    while (changed) {
      changed = false;
      for (const [target, overrides] of overridesByTarget) {
        if (!this.shouldPreserve(target)) continue;
        for (const override of overrides) {
          if (this.shouldPreserve(override)) continue;
          this.markAsPrimary(override);
          changed = true;
        }
      }
    }
  }

  private _markDependenciesAsTransitive(className: string, primaryPureParent: string): void {
    const node = this.graph.get(className);
    if (!node) return;

    for (const dep of [...node.hardDeps, ...(node.softDeps ?? [])]) {
      if (!this.primaryPure.has(dep) && !this.primaryTransitive.has(dep)) {
        this.primaryTransitive.add(dep);
        this.loadGroup.set(dep, primaryPureParent);
        this._markDependenciesAsTransitive(dep, primaryPureParent);
      }
    }
  }

  buildLoadOrder(): string[] {
    const order: string[] = [];
    const processed = new Set<string>();
    let currentLoadPosition = 0;

    for (const primaryPure of this.primaryCallOrder) {
      this._addDependenciesInOrder(primaryPure, order, processed);

      if (!processed.has(primaryPure)) {
        order.push(primaryPure);
        this.loadOrder.set(primaryPure, currentLoadPosition++);
        processed.add(primaryPure);
      }
    }

    for (const className of this.primaryTransitive) {
      if (!processed.has(className)) {
        this._addDependenciesInOrder(className, order, processed);

        order.push(className);
        this.loadOrder.set(className, currentLoadPosition++);
        processed.add(className);
      }
    }

    for (const className of this.usedByUser) {
      if (!processed.has(className)) {
        this._addDependenciesInOrder(className, order, processed);

        order.push(className);
        this.loadOrder.set(className, currentLoadPosition++);
        processed.add(className);
      }
    }

    this.processedInOrder = order;
    return order;
  }

  private _addDependenciesInOrder(className: string, order: string[], processed: Set<string>): void {
    const node = this.graph.get(className);
    if (!node) return;

    for (const dep of node.hardDeps) {
      if (!processed.has(dep)) {
        this._addDependenciesInOrder(dep, order, processed);

        order.push(dep);
        this.loadOrder.set(dep, order.length - 1);
        processed.add(dep);
      }
    }
  }

  shouldPreserve(className: string): boolean {
    return (
      this.primaryPure.has(className) ||
      this.primaryTransitive.has(className) ||
      this.usedByUser.has(className)
    );
  }

  getMetadata(className: string): ClassMetadata {
    return {
      className,
      isPrimaryPure: this.primaryPure.has(className),
      isPrimaryTransitive: this.primaryTransitive.has(className),
      isUsedByUser: this.usedByUser.has(className),
      loadOrder: this.loadOrder.get(className) ?? -1,
      loadGroup: this.loadGroup.get(className) || null,
      shouldPreserve: this.shouldPreserve(className),
    };
  }

  debug(): void {
    console.log('[PrimaryClassManager] Estado:');
    console.log(`  Primary puras (${this.primaryPure.size}):`, Array.from(this.primaryPure));
    console.log(
      `  Primary transitivas (${this.primaryTransitive.size}):`,
      Array.from(this.primaryTransitive).slice(0, 5),
      '...'
    );
    console.log(`  Usadas por usuario (${this.usedByUser.size}):`, Array.from(this.usedByUser).slice(0, 5), '...');
    console.log(`  Orden de carga (${this.processedInOrder.length}):`, this.processedInOrder.slice(0, 10), '...');
  }
}

export default PrimaryClassManager;

import {isSenchaCoreFile} from './constants.ts';

interface UserPragmas {
  tags: string[];
  defines: string[];
  requires: string[];
  uses: string[];
}

interface SenchaPragmas {
  defines: string[];
  requires: string[];
}

export interface PragmaResult {
  file: string;
  bootstrapTag: string | null;
  defines: string[];
  requires: string[];
  uses: string[];
  /** Clase objetivo de `// @override X` (archivos de overrides sin `Ext.define`); `null` si no hay. */
  override: string | null;
}

/** `// @override Ext.app.Application` → 'Ext.app.Application'. `Ext` se omite: de sus overrides se encarga `boot/PlatformTags.js`. */
function extractOverrideTarget(source: string): string | null {
  const match = source.match(/^\s*\/\/\s*@override\s+([\w.$]+)\s*$/m);
  return match && match[1] !== 'Ext' ? match[1] : null;
}

function extractPragmas(source: string): UserPragmas {
  const tags: string[] = [];
  const defines: string[] = [];
  const requires: string[] = [];
  const uses: string[] = [];

  const lines = source.split('\n');
  for (const line of lines) {
    const match = line.match(/^\/\/\s*@(tag|define|require|uses)\s+(.*)$/);
    if (!match) continue;

    const [, pragma, value] = match;
    const trimmed = value.trim();

    if (pragma === 'tag') tags.push(trimmed);
    if (pragma === 'define') defines.push(trimmed);
    if (pragma === 'require') requires.push(trimmed);
    if (pragma === 'uses') uses.push(trimmed);
  }

  return { tags, defines, requires, uses };
}

function extractSenchaPragmas(source: string): SenchaPragmas {
  const defines: string[] = [];
  const requires: string[] = [];

  const lines = source.split('\n');
  for (const line of lines) {
    let match = line.match(/\/\/\s*@define\s+(.+?)\s*$/);
    if (match) {
      const trimmed = match[1].trim();
      if (trimmed) defines.push(trimmed);
      continue;
    }

    match = line.match(/\/\/\s*@require\s+(.+?)\s*$/);
    if (match) {
      const trimmed = match[1].trim();
      if (trimmed) requires.push(trimmed);
    }
  }

  return { defines, requires };
}

/**
 * Parsea pragmas (@define, @require, @tag, @uses) de un archivo.
 * Detecta automáticamente entre formato Sencha Core y user code.
 */
export function parsePragmaFile(filePath: string, source: string): PragmaResult | null {
  let pragmas: UserPragmas | SenchaPragmas;

  if (isSenchaCoreFile(filePath)) {
    pragmas = extractSenchaPragmas(source);
  } else {
    pragmas = extractPragmas(source);
  }

  const hasTags = 'tags' in pragmas && pragmas.tags.length > 0;
  const hasDefines = pragmas.defines && pragmas.defines.length > 0;
  const hasRequires = pragmas.requires && pragmas.requires.length > 0;
  const hasUses = 'uses' in pragmas && pragmas.uses.length > 0;

  const override = extractOverrideTarget(source);

  if (!hasTags && !hasDefines && !hasRequires && !hasUses && !override) {
    return null;
  }

  // Un override sin `Ext.define` no tiene nombre de clase: se le da uno sintético y único para que entre en el grafo.
  const defines = [...(pragmas.defines || [])];
  if (override && defines.length === 0) defines.push(`${override}$override$${filePath}`);

  return {
    file: filePath,
    override,
    bootstrapTag: hasTags && 'tags' in pragmas ? pragmas.tags[0] || null : null,
    defines,
    requires: pragmas.requires || [],
    uses: 'uses' in pragmas ? pragmas.uses : [],
  };
}

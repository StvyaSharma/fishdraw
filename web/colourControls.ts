import type { DialConfig } from 'dialkit';
import { geneGroups, type Genes, type GeneGroup } from '../colour/index.ts';

/** A panel generated from gene specs: one folder per gene group, one control
 * per gene. Folders listed in `open` start expanded. The Colour and Form
 * panels both use it, so a new gene appears in its panel on its own. */
export function geneControlConfig(genes: Genes, groups: readonly GeneGroup[], open: readonly string[] = []) {
  const config: Record<string, unknown> = {};
  for (const group of groups) {
    const folder: Record<string, unknown> = { _collapsed: !open.includes(group.key) };
    for (const gene of group.genes) {
      const value = genes[`${group.key}.${gene.key}`];
      if (gene.kind === 'range') folder[gene.key] = [value, gene.min, gene.max, gene.step];
      else if (gene.kind === 'toggle') folder[gene.key] = Boolean(value);
      else folder[gene.key] = { type: 'select', options: gene.options.map(o => ({ value: String(o.id), label: o.label })), default: String(value) };
    }
    config[group.key] = folder;
  }
  return config as DialConfig;
}

/** Turn panel values back into flat genes. */
export function geneOverrides(values: Record<string, unknown>, groups: readonly GeneGroup[]): Genes {
  const genes: Genes = {};
  for (const group of groups) {
    const folder = values[group.key] as Record<string, unknown> | undefined;
    if (!folder) continue;
    for (const gene of group.genes) {
      const v = folder[gene.key];
      if (v !== undefined) genes[`${group.key}.${gene.key}`] = Number(v);
    }
  }
  return genes;
}

/** The Colour panel: one folder per colour effect. */
export function colourControlConfig(genes: Genes, groups: readonly GeneGroup[] = geneGroups()) {
  return geneControlConfig(genes, groups, ['palette', 'style']);
}

export function colourOverrides(values: Record<string, unknown>, groups: readonly GeneGroup[] = geneGroups()): Genes {
  return geneOverrides(values, groups);
}

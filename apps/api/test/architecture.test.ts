import { readdirSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'src');

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectTsFiles(full));
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full);
  }
  return out;
}

const SPECIFIER_RE = /(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]/g;

function extractRelativeDeps(file: string): string[] {
  const src = readFileSync(file, 'utf8');
  const deps: string[] = [];
  for (const match of src.matchAll(SPECIFIER_RE)) {
    const spec = match[1];
    if (!spec) continue;
    const base = resolve(dirname(file), spec);
    const target = base.endsWith('.ts') ? base : `${base}.ts`;
    deps.push(relative(SRC_ROOT, target).replace(/\\/g, '/'));
  }
  return deps;
}

describe('后端模块依赖架构守卫', () => {
  it('apps/api/src 下不存在任何循环依赖', () => {
    const files = collectTsFiles(SRC_ROOT);
    const graph = new Map<string, string[]>();
    for (const file of files) {
      const node = relative(SRC_ROOT, file).replace(/\\/g, '/');
      graph.set(node, extractRelativeDeps(file));
    }

    const state = new Map<string, 'visiting' | 'done'>();
    const stack: string[] = [];
    const cycles: string[] = [];

    function dfs(node: string) {
      state.set(node, 'visiting');
      stack.push(node);
      for (const next of graph.get(node) ?? []) {
        if (!graph.has(next)) continue;
        const st = state.get(next);
        if (st === 'visiting') {
          const idx = stack.indexOf(next);
          cycles.push([...stack.slice(idx), next].join(' -> '));
        } else if (!st) {
          dfs(next);
        }
      }
      stack.pop();
      state.set(node, 'done');
    }

    for (const node of [...graph.keys()].sort()) {
      if (!state.has(node)) dfs(node);
    }

    expect(cycles).toEqual([]);
  });
});

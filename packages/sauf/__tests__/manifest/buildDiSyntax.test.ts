import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeRoot, readDist, remove, runSaufBuild, runTsc, writeProject } from '../support/buildProject';

// A transform that produces broken code: the build must not ship it
vi.mock('../../src/di/transform', async (original) => {
  const actual = await original<typeof import('../../src/di/transform')>();
  return {
    ...actual,
    transformDi: (code: string, id: string) =>
      code.includes('constructor') ? { code: `@dec import x from "x";${code}`, map: undefined } : null,
  };
});

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) remove(dir);
});

describe('sauf build: a transformed file with syntax errors', () => {
  it('fails, naming the file, and leaves dist as tsc wrote it', async () => {
    const dir = makeRoot('di-syntax');
    roots.push(dir);
    writeProject(dir, { 'app/services/A.ts': 'export default class A { constructor() {} }\n' });
    runTsc(dir);
    const tsc = readDist(dir);
    await expect(runSaufBuild(dir)).rejects.toThrow(/app\/services\/A\.ts.*syntax error/s);
    expect(readDist(dir)).toEqual(tsc);
  });
});

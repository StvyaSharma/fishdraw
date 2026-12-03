import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cliForm, execute, parseFormOverride, run } from '../cli.ts';
import { colour_for_preset, parameters_for_preset } from '../presets.ts';
import { build } from '../model/index.ts';
import { exportGLBSync, exportSTL } from '../model/export/index.ts';
import { formats, modelFormats } from '../formats.ts';

const dir = mkdtempSync(join(tmpdir(), 'fishdraw-cli3d-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const preview = ['--seed', 'CLI 3D', '--preset', 'tuna', '--detail', 'preview'];

test('glb and stl come back as bytes identical to the library exports', () => {
  const glb = execute([...preview, '--format', 'glb']);
  expect(glb).toBeInstanceOf(Uint8Array);
  const bytes = glb as Uint8Array;
  expect(new DataView(bytes.buffer, bytes.byteOffset).getUint32(0, true)).toBe(0x46546c67);
  const params = parameters_for_preset('CLI 3D', 'tuna');
  const model = build({ seed: 'CLI 3D', params, genes: colour_for_preset('CLI 3D', 'tuna'), form: cliForm('CLI 3D', 'tuna', params) }, { detail: 'preview' });
  expect(Bun.hash(bytes)).toBe(Bun.hash(exportGLBSync(model)));
  const stl = execute([...preview, '--format', 'stl']) as Uint8Array;
  expect(stl).toEqual(exportSTL(model));
  expect(() => run([...preview, '--format', 'glb'])).toThrow('binary');
});

test('obj prints text; --mtl writes the material file beside it', () => {
  const obj = run([...preview, '--format', 'obj']);
  expect(obj).toContain('mtllib fish.mtl');
  expect(obj).toMatch(/^f \d+\/\d+\/\d+/m);
  const mtl = join(dir, 'tuna.mtl');
  const withMtl = run([...preview, '--format', 'obj', '--mtl', mtl]);
  expect(withMtl).toContain('mtllib tuna.mtl');
  expect(readFileSync(mtl, 'utf8')).toContain('newmtl body');
  for (const line of readFileSync(mtl, 'utf8').split('\n').filter(l => l.startsWith('map_Kd'))) {
    expect(existsSync(join(dir, line.split(' ').at(-1)!))).toBe(true);
  }
});

test('--form overrides reach the model and combine with presets and trait overrides', () => {
  const base = run([...preview, '--format', 'obj']);
  const changed = run([...preview, '--format', 'obj', '--form', 'section.compression=0.3', '--form', 'motion.mode=anguilliform']);
  expect(changed).not.toBe(base);
  const params = { ...parameters_for_preset('CLI 3D', 'tuna'), body_curve_type: 4 };
  const form = cliForm('CLI 3D', 'tuna', params, { 'section.compression': 0.3 });
  expect(form['section.compression']).toBe(0.3);
  expect(form['motion.mode']).toBe(3);  // the tuna overlay still applies
  expect(() => execute([...preview, '--shape', 'eel', '--format', 'stl', '--form', 'head.width=1.2'])).not.toThrow();
  expect(parseFormOverride('motion.mode=Labriform')).toEqual(['motion.mode', 4]);
  expect(parseFormOverride('motion.mode=2')).toEqual(['motion.mode', 2]);
});

test('invalid 3D arguments error', () => {
  for (const args of [
    ['--format', 'glb', '--form', 'section.compression=9'],
    ['--format', 'glb', '--form', 'section.nope=1'],
    ['--format', 'glb', '--form', 'section.compression'],
    ['--format', 'glb', '--form', 'section.compression=abc'],
    ['--format', 'glb', '--form', 'motion.mode=hovering'],
    ['--format', 'glb', '--detail', 'ultra'],
    ['--format', 'stl', '--mtl', 'x.mtl'],
    ['--format', 'svg', '--form', 'head.width=1'],
    ['--format', 'svg', '--detail', 'preview'],
    ['--format', 'glb', '--form'],
  ]) expect(() => execute(args)).toThrow();
});

test('help lists every format and the 3D options; 2D formats are unchanged', () => {
  const help = run(['--help']);
  for (const f of [...formats, ...modelFormats]) expect(help).toContain(f);
  for (const o of ['--detail', '--form', '--mtl']) expect(help).toContain(o);
  expect(run(['--list-form'])).toContain('section.compression\t0.15–1.6');
  expect(formats).not.toContain('glb' as never);
});

test('binary output goes to stdout byte-exact from the command line', () => {
  const out = Bun.spawnSync(['bun', 'cli.ts', ...preview, '--format', 'stl'], { cwd: join(import.meta.dir, '..') });
  expect(out.exitCode).toBe(0);
  const expected = execute([...preview, '--format', 'stl']) as Uint8Array;
  expect(out.stdout.length).toBe(expected.length);
  expect(Bun.hash(out.stdout)).toBe(Bun.hash(expected));
  const bad = Bun.spawnSync(['bun', 'cli.ts', '--format', 'glb', '--form', 'eye.bulge=2'], { cwd: join(import.meta.dir, '..') });
  expect(bad.exitCode).toBe(1);
  expect(bad.stdout.length).toBe(0);
  expect(bad.stderr.toString()).toContain('eye.bulge');
});

// Runs every program of demo/bin/manifest.json on a Vfs. Expected outputs come from the formats
// themselves, node:crypto and node:sqlite, never from a previous run.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { Vfs } from '../demo/vfs.js'
import { run } from '../demo/wasi.js'

const bin = path.join(import.meta.dirname, '../demo/bin')
const manifest = JSON.parse(fs.readFileSync(path.join(bin, 'manifest.json')))
const modules = new Map(await Promise.all(manifest.map(async p => [p.name, await WebAssembly.compile(fs.readFileSync(path.join(bin, p.file)))])))
const text = bytes => new TextDecoder().decode(bytes)
const FRUITS = 'apple\npear\nbanana\napple\n'

function project() {
  const v = new Vfs()
  v.mkdir('/project/src', { recursive: true })
  v.write('/project/a.md', '# Hello\n\nSome **text** and `code`.\n')
  v.write('/project/a.json', '{"n":[1,2,3],"s":"é"}\n')
  v.write('/project/t.csv', 'name,age\nAna,30\nBob,25\n')
  v.write('/project/c.toml', '# settings\n[a]\nb = 1 # one\n')
  v.write('/project/src/x.txt', FRUITS)
  v.write('/project/src/y.txt', 'apple\npear\nkiwi\napple\n')
  return v
}

// Returns { code, out, err }.
async function go(v, name, args, options = {}) {
  let out = '', err = ''
  const o = new TextDecoder(), e = new TextDecoder()
  const code = await run(modules.get(name), { name, args, fs: v, cwd: '/project', stdout: b => { out += o.decode(b, { stream: true }) }, stderr: b => { err += e.decode(b, { stream: true }) }, ...options, stdin: typeof options.stdin === 'string' ? new TextEncoder().encode(options.stdin) : options.stdin })
  return { code, out, err }
}
const ok = async (v, name, args, expected, options) => assert.deepEqual(await go(v, name, args, options), { code: 0, out: expected, err: '' })

// One entry per program, so a program added to the manifest without a test fails below.
const cases = {
  async bmd(v) {
    await ok(v, 'bmd', ['--gfm', 'a.md'], '<h1>Hello</h1>\n<p>Some <strong>text</strong> and <code>code</code>.</p>\n')
    await ok(v, 'bmd', ['--gfm'], '<p><em>x</em></p>\n', { stdin: '*x*' })
  },
  async bjq(v) {
    await ok(v, 'bjq', ['-c', '[(.n | add), .s]', 'a.json'], '[6,"é"]\n')
    await ok(v, 'bjq', ['-r', '.a, env.KEY, $x'].concat('--arg', 'x', 'y'), '1\nvalue\ny\n', { stdin: '{"a":1}', env: { KEY: 'value' } })
  },
  async bgrep(v) {
    await ok(v, 'bgrep', ['-n', 'pear', 'src/x.txt'], '2:pear\n')
    const all = await go(v, 'bgrep', ['-l', 'apple'])
    assert.deepEqual(all.out.trim().split('\n').sort(), ['src/x.txt', 'src/y.txt'])
    assert.equal((await go(v, 'bgrep', ['missing'])).code, 1)
    await ok(v, 'bgrep', ['^b'], 'banana\n', { stdin: FRUITS })
  },
  async bsqlite(v) {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sanguine-')), 'x.db')
    try {
      let db = new DatabaseSync(file)
      db.exec("CREATE TABLE p(id INTEGER PRIMARY KEY, n TEXT); INSERT INTO p(n) VALUES ('one'), ('two')")
      db.close()
      v.write('/project/x.db', fs.readFileSync(file))
      await ok(v, 'bsqlite', ['x.db', 'SELECT id, n FROM p ORDER BY n'], '1\tone\n2\ttwo\n')
      await ok(v, 'bsqlite', ['x.db'], '', { stdin: "INSERT INTO p(n) VALUES ('three')" })
      fs.writeFileSync(file, v.read('/project/x.db'))
      db = new DatabaseSync(file)
      assert.deepEqual(db.prepare('SELECT n FROM p ORDER BY id').all().map(r => r.n), ['one', 'two', 'three'])
      assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
      db.close()
    } finally { fs.rmSync(path.dirname(file), { recursive: true }) }
  },
  async bbat(v) {
    await ok(v, 'bbat', ['src/x.txt'], FRUITS)
    const { out } = await go(v, 'bbat', ['src/x.txt'], { cols: 60 })
    assert.match(out.replace(/\x1b\[[\d;]*m/g, ''), /File: src\/x\.txt[\s\S]* 1 │ apple\n +2 │ pear\n/)
  },
  async bfd(v) {
    const { code, out } = await go(v, 'bfd', ['-e', 'txt'])
    assert.equal(code, 0)
    assert.deepEqual(out.trim().split('\n').sort(), ['src/x.txt', 'src/y.txt'])
  },
  async bcsv(v) {
    await ok(v, 'bcsv', ['filter', 'age', '>', '26', 't.csv'], 'name,age\nAna,30\n')
    await ok(v, 'bcsv', ['count', '-'], '2\t2\n', { stdin: 'a,b\n1,2\n3,4\n' })
  },
  async btoml(v) {
    await ok(v, 'btoml', ['c.toml'], '{"a":{"b":1}}\n')
    await ok(v, 'btoml', ['-i', '--set', 'a.b=2', 'c.toml'], '')
    assert.equal(text(v.read('/project/c.toml')), '# settings\n[a]\nb = 2 # one\n')
    assert.deepEqual(v.readdir('/project').filter(n => !/^(a\.md|a\.json|t\.csv|c\.toml|src)$/.test(n)), [], 'no temporary file left')
  },
  async bsort(v) {
    await ok(v, 'bsort', ['-u', 'src/x.txt'], 'apple\nbanana\npear\n')
    await ok(v, 'bsort', ['-n', '-o', 'n.txt'], '', { stdin: '10\n9\n100\n' })
    assert.equal(text(v.read('/project/n.txt')), '9\n10\n100\n')
  },
  async bsed(v) {
    await ok(v, 'bsed', ['s/apple/kiwi/', 'src/x.txt'], 'kiwi\npear\nbanana\nkiwi\n')
    await ok(v, 'bsed', ['-i', '/apple/d', 'src/x.txt'], '')
    assert.equal(text(v.read('/project/src/x.txt')), 'pear\nbanana\n')
  },
  async bdiff(v) {
    assert.deepEqual(await go(v, 'bdiff', ['src/x.txt', 'src/y.txt']), { code: 1, out: '3c3\n< banana\n---\n> kiwi\n', err: '' })
    await ok(v, 'bdiff', ['src/x.txt', 'src/x.txt'], '')
  },
  async bwc(v) {
    await ok(v, 'bwc', ['-l', 'src/x.txt'], '4 src/x.txt\n')
    await ok(v, 'bwc', ['-c'], '6\n', { stdin: 'été\n' })
  },
  async bhash(v) {
    const sha = createHash('sha256').update(FRUITS).digest('hex')
    await ok(v, 'bhash', ['--sha256', 'src/x.txt'], `${sha}  src/x.txt\n`)
    v.write('/project/sums', `${sha}  src/x.txt\n`)
    await ok(v, 'bhash', ['--sha256', '-c', 'sums'], 'src/x.txt: OK\n')
  },
}

test('the manifest describes the files on disk, and every program has a test', () => {
  assert.deepEqual(manifest.map(p => p.name).sort(), Object.keys(cases).sort())
  for (const p of manifest) assert.equal(fs.statSync(path.join(bin, p.file)).size, p.bytes, p.name)
})

for (const { name } of manifest) test(name, async () => {
  await cases[name]?.(project())
  const v = project(), before = JSON.stringify(v)
  const args = { bjq: ['.', 'missing'], bgrep: ['x', 'missing'], bsqlite: ['missing/x.db', 'SELECT 1 FROM t'], bfd: ['.', 'missing'], bcsv: ['count', 'missing'], bsed: ['p', 'missing'], bdiff: ['missing', 'a.md'] }[name] ?? ['missing']
  const { code, out, err } = await go(v, name, args)
  assert.ok(code > 0 && code < 126, `missing file: exit ${code}`)
  assert.equal(out, '')
  assert.notEqual(err, '')
  assert.doesNotMatch(err, /unreachable|unsupported system call/)
  assert.equal(JSON.stringify(v), before, 'a failed read changes nothing')
})

test('stdin can arrive in pieces', async () => {
  const parts = ['b\na', '\nc\n', null].map(s => s && new TextEncoder().encode(s))
  await ok(project(), 'bsort', [], 'a\nb\nc\n', { stdin: () => parts.shift() })
})

test('Vfs: errors carry a code, and JSON keeps bytes and dates', () => {
  const v = project()
  const code = f => { try { f() } catch (e) { return e.code } }
  assert.equal(code(() => v.read('/project/no')), 'ENOENT')
  assert.equal(code(() => v.write('/no/a', 'x')), 'ENOENT')
  assert.equal(code(() => v.read('/project/src')), 'EISDIR')
  assert.equal(code(() => v.write('/project/a.md/b', 'x')), 'ENOTDIR')
  assert.equal(code(() => v.mkdir('/project/src')), 'EEXIST')
  assert.equal(code(() => v.rename('/project/src', '/project/src/z')), 'EINVAL')
  v.write('/project/bin', Uint8Array.of(0, 255, 128))
  const copy = Vfs.from(JSON.parse(JSON.stringify(v)))
  assert.deepEqual(copy.read('/project/bin'), Uint8Array.of(0, 255, 128))
  assert.deepEqual(copy.toJSON(), v.toJSON())
  copy.write('/project/a.md', '')
  assert.notEqual(v.stat('/project/a.md').size, 0)
  v.mkdir('/empty'); v.rename('/project/src', '/empty')
  assert.deepEqual(v.readdir('/empty'), ['x.txt', 'y.txt'])
})

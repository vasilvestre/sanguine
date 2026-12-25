// Runs one WebAssembly program at a time on a copy of the visitor's files, away from the page.
// The page kills it by terminating the worker: an interrupted program leaves no change behind.
import { Vfs } from "./vfs.js"
import { run } from "./wasi.js"
import { diff } from "./shell.js"

export async function job({ module, name, args, env, cwd, stdin, cols, fs: before }, post) {
  const fs = Vfs.from(before)
  let parts = [], size = 0, kind, last = performance.now()
  const flush = () => {
    if (!size) return
    const all = new Uint8Array(size); let at = 0
    for (const p of parts) { all.set(p, at); at += p.length }
    post({ [kind]: all }); parts = []; size = 0; last = performance.now()
  }
  // Programs often write a few bytes at a time: group them, but keep both outputs in order.
  const put = k => bytes => {
    if (k !== kind) { flush(); kind = k }
    parts.push(bytes.slice()); size += bytes.length
    if (size > 16384 || performance.now() - last > 30) flush()
  }
  // Without stdin the runtime plays an idle terminal: waiting for the keyboard in a worker needs special headers.
  const code = await run(module, { name, args, env, fs, cwd, stdin: stdin ?? undefined, stdout: put("out"), stderr: put("err"), cols })
  flush()
  return { code, changes: diff(before, fs.toJSON()) }
}

if (typeof WorkerGlobalScope !== "undefined") self.onmessage = async ({ data }) => {
  try { postMessage({ done: await job(data, postMessage) }) } catch (e) { postMessage({ crash: String(e?.message || e) }) }
}

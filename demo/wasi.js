// Runs a Blood program compiled to wasm32-wasi over a Vfs, in Node or a Worker.
// Blood has no WASI file calls: std declares libc symbols, scripts/build-wasm.sh leaves them as `env`
// imports, and this file implements them. On wasm, std uses Darwin's constants (open flags, errno,
// dirent, AT_FDCWD) and wasi-libc's `struct stat`; see std/sys/fs/{os,stat}.blood and std/os/errno_gen.blood.

import { fail, resolve } from './vfs.js'

const ERRNO = { ENOENT: 2, EBADF: 9, EACCES: 13, EEXIST: 17, ENOTDIR: 20, EISDIR: 21, EINVAL: 22, ENOTTY: 25, ESPIPE: 29, ERANGE: 34, ENOTEMPTY: 66, ENOSYS: 78 }
const WASI_ERRNO = { EBADF: 8, EISDIR: 31, EINVAL: 28 }
const O = { WRONLY: 1, RDWR: 2, APPEND: 8, CREAT: 512, TRUNC: 1024, EXCL: 2048, DIRECTORY: 0x100000 }
const AT_FDCWD = -2, AT_REMOVEDIR = 128
const S = { file: 0o100644, dir: 0o040755, tty: 0o020620, pipe: 0o010600 }
const DT = { file: 8, dir: 4 }
// libc functions whose C result is 64 bits wide in Blood's declarations: a wasm i64, so a BigInt here.
const WIDE = new Set(['read', 'pread', 'write', 'pwrite', 'lseek', 'writev', 'readlink', 'getcwd', 'localtime_r', '__wasm_getdirentries'])

class Exit { constructor(code) { this.code = code } }

const encoder = new TextEncoder(), decoder = new TextDecoder()

// args does not include the program name. stdin: bytes, or a function returning bytes until null; absent
// means "no input" and looks like an idle terminal. cols makes stdout and stderr look like a terminal.
export async function run(module, { args = [], env = {}, fs, cwd = '/', stdin, stdout = () => {}, stderr = () => {}, cols, name = 'blood' }) {
  let memory, exports
  const u8 = (ptr, len) => new Uint8Array(memory.buffer, ptr >>> 0, len >>> 0)
  const view = () => new DataView(memory.buffer)
  const cstr = ptr => { const all = new Uint8Array(memory.buffer, ptr >>> 0); return decoder.decode(all.slice(0, all.indexOf(0))) }

  // File descriptors.
  const files = new Map([[0, { kind: 'in' }], [1, { kind: 'out', emit: stdout }], [2, { kind: 'out', emit: stderr }]])
  const file = fd => files.get(fd) ?? fail('EBADF')
  const disk = fd => { const f = file(fd); return f.node ? f : fail('ESPIPE') }
  const tty = f => f.kind === 'in' ? !stdin : f.kind === 'out' && !!cols

  let pending = stdin instanceof Uint8Array ? stdin : new Uint8Array(0)
  function readInput(length) {
    while (!pending.length && typeof stdin === 'function') {
      const next = stdin()
      if (!next) break
      pending = next
    }
    const out = pending.subarray(0, length)
    pending = pending.subarray(out.length)
    return out
  }

  // An empty path is ENOENT, as in POSIX, and never the current folder.
  const absolute = (ptr, dirfd = AT_FDCWD) => {
    const path = cstr(ptr)
    if (!path) fail('ENOENT')
    const full = resolve(path, path.startsWith('/') || dirfd === AT_FDCWD ? cwd : disk(dirfd).path)
    return path.endsWith('/') && full !== '/' ? `${full}/` : full
  }

  // Gives a file the lowest free descriptor from 3 up.
  function use(f) {
    let fd = 3
    while (files.has(fd)) fd++
    files.set(fd, f)
    return fd
  }

  function open(path, flags) {
    if (path === '/dev/null') return use({ kind: 'null' })
    if (path === '/dev/stdin') return use(file(0))
    const writable = (flags & (O.WRONLY | O.RDWR)) !== 0
    if (writable && fs.stat(path)?.type === 'dir') fail('EISDIR', path)
    const node = fs.open(path, { create: !!(flags & O.CREAT), exclusive: !!(flags & O.EXCL), truncate: writable && !!(flags & O.TRUNC) })
    if (node.type !== 'dir' && flags & O.DIRECTORY) fail('ENOTDIR', path)
    return use({ node, path: resolve(path), offset: 0, writable, append: !!(flags & O.APPEND) })
  }

  function readFrom(fd, length, at) {
    const f = file(fd)
    if (f.kind === 'in' && at === undefined) return readInput(length)
    if (f.kind === 'null') return new Uint8Array(0)
    const bytes = fs.readAt(disk(fd).node, at ?? f.offset, length)
    if (at === undefined) f.offset += bytes.length
    return bytes
  }

  function writeTo(fd, bytes, at) {
    const f = file(fd)
    if (f.kind === 'null') return bytes.length
    if (f.kind === 'out') { f.emit(bytes.slice()); return bytes.length }
    if (!f.writable) fail('EBADF')
    const start = at ?? (f.append ? f.node.size : f.offset)
    fs.writeAt(f.node, start, bytes)
    if (at === undefined) f.offset = start + bytes.length
    return bytes.length
  }

  function putStat(ptr, mode, info = {}) {
    u8(ptr, 144).fill(0)
    const v = view(), size = info.size ?? 0, ms = info.mtime ?? Date.now()
    v.setBigUint64(ptr, 1n, true)
    v.setBigUint64(ptr + 8, BigInt(info.ino ?? 0), true)
    v.setBigUint64(ptr + 16, 1n, true)
    v.setUint32(ptr + 24, mode, true)
    v.setBigInt64(ptr + 48, BigInt(size), true)
    v.setInt32(ptr + 56, 4096, true)
    v.setBigInt64(ptr + 64, BigInt(Math.ceil(size / 512)), true)
    for (const at of [72, 88, 104]) {
      v.setBigInt64(ptr + at, BigInt(Math.floor(ms / 1000)), true)
      v.setInt32(ptr + at + 8, Math.floor(ms % 1000) * 1e6, true)
    }
    return 0
  }

  function statPath(path, ptr) {
    if (path === '/dev/null') return putStat(ptr, S.tty)
    const info = fs.info(fs.open(path))
    return putStat(ptr, S[info.type], info)
  }

  function remove(path, dir) {
    const info = fs.info(fs.open(path))
    if (dir) {
      if (info.type !== 'dir') fail('ENOTDIR', path)
      if (fs.readdir(path).length) fail('ENOTEMPTY', path)
    } else if (info.type === 'dir') fail('EISDIR', path)
    fs.rm(path)
    return 0
  }

  const libc = {
    open: (path, flags) => open(absolute(path), flags),
    openat: (dir, path, flags) => open(absolute(path, dir), flags),
    close: fd => { file(fd); files.delete(fd); return 0 },
    read(fd, ptr, length) { const bytes = readFrom(fd, length >>> 0); u8(ptr, bytes.length).set(bytes); return bytes.length },
    pread(fd, ptr, length, at) { const bytes = readFrom(fd, length >>> 0, Number(at)); u8(ptr, bytes.length).set(bytes); return bytes.length },
    write: (fd, ptr, length) => writeTo(fd, u8(ptr, length)),
    pwrite: (fd, ptr, length, at) => writeTo(fd, u8(ptr, length), Number(at)),
    lseek(fd, offset, whence) {
      const f = disk(fd), to = Number(offset) + (whence === 1 ? f.offset : whence === 2 ? f.node.size : 0)
      if (to < 0) fail('EINVAL')
      return f.offset = to
    },
    stat: (path, ptr) => statPath(absolute(path), ptr),
    lstat: (path, ptr) => statPath(absolute(path), ptr),
    fstatat: (dir, path, ptr) => statPath(absolute(path, dir), ptr),
    fstat(fd, ptr) {
      const f = file(fd)
      if (f.node) return putStat(ptr, S[f.node.type], fs.info(f.node))
      return putStat(ptr, f.kind === 'null' || tty(f) ? S.tty : S.pipe)
    },
    ftruncate(fd, size) { fs.truncate(disk(fd).node, Number(size)); return 0 },
    mkdir: path => { fs.mkdir(absolute(path)); return 0 },
    mkdirat: (dir, path) => { fs.mkdir(absolute(path, dir)); return 0 },
    unlink: path => remove(absolute(path), false),
    rmdir: path => remove(absolute(path), true),
    unlinkat: (dir, path, flags) => remove(absolute(path, dir), !!(flags & AT_REMOVEDIR)),
    rename: (from, to) => { fs.rename(absolute(from), absolute(to)); return 0 },
    readlink: path => { fs.open(absolute(path)); return fail('EINVAL') }, // Vfs has no symbolic links
    // One visitor, one thread, memory only: nothing to lock, flush or protect.
    flock: fd => { file(fd); return 0 },
    fsync: fd => { file(fd); return 0 },
    fdatasync: fd => { file(fd); return 0 },
    fchmod: fd => { file(fd); return 0 },
    // F_DUPFD (0), F_DUPFD_CLOEXEC (67), F_GETFL (3); the rest (F_SETFD, F_SETFL, F_FULLFSYNC) has no effect here.
    fcntl(fd, command) {
      const f = file(fd)
      if (command === 0 || command === 67) return use(f)
      return command === 3 && f.node ? (f.writable ? O.RDWR : 0) | (f.append ? O.APPEND : 0) : 0
    },
    getcwd(ptr, length) {
      const bytes = encoder.encode(`${cwd}\0`)
      if (bytes.length > length) { setErrno('ERANGE'); return 0 }
      u8(ptr, bytes.length).set(bytes)
      return ptr >>> 0
    },
    __wasm_getdirentries(fd, ptr, length) {
      const f = disk(fd)
      if (f.node.type !== 'dir') fail('ENOTDIR')
      f.list ??= fs.readdir(f.path)
      const v = view()
      let used = 0
      for (; f.offset < f.list.length; f.offset++) {
        const label = encoder.encode(f.list[f.offset]), size = (21 + label.length + 1 + 7) & ~7
        if (used + size > length) { if (!used) fail('EINVAL'); break }
        const info = fs.stat(`${f.path}/${f.list[f.offset]}`), at = ptr + used
        if (!info) continue // removed since the listing began
        u8(at, size).fill(0)
        v.setBigUint64(at, BigInt(info.ino), true)
        v.setUint16(at + 16, size, true)
        v.setUint16(at + 18, label.length, true)
        v.setUint8(at + 20, DT[info.type])
        u8(at + 21, label.length).set(label)
        used += size
      }
      return used
    },
    isatty: fd => tty(file(fd)) ? 1 : (setErrno('ENOTTY'), 0),
    getentropy(ptr, length) { crypto.getRandomValues(u8(ptr, length)); return 0 },
    getpid: () => 1,
    // Blood only asks for RLIMIT_NOFILE here (std/os/fd/limits.blood).
    getrlimit(_resource, ptr) { view().setBigUint64(ptr, 1024n, true); view().setBigUint64(ptr + 8, 1024n, true); return 0 },
    // The visitor's own time zone. Blood reads tm_gmtoff at byte 40, as on Linux x86_64.
    localtime_r(time, ptr) {
      const v = view(), d = new Date(Number(v.getBigInt64(time, true)) * 1000), offset = -d.getTimezoneOffset() * 60
      if (isNaN(d)) return 0
      u8(ptr, 56).fill(0)
      ;[d.getSeconds(), d.getMinutes(), d.getHours(), d.getDate(), d.getMonth(), d.getFullYear() - 1900, d.getDay()].forEach((n, i) => v.setInt32(ptr + i * 4, n, true))
      v.setBigInt64(ptr + 40, BigInt(offset), true)
      return ptr >>> 0
    },
    __wasi_clock_time_get(clock, _precision, ptr) {
      const ms = clock === 0 ? Date.now() : performance.now()
      view().setBigUint64(ptr, BigInt(Math.round(ms * 1e6)), true)
      return 0
    },
  }

  const setErrno = code => view().setInt32(exports.__errno_location(), ERRNO[code] ?? ERRNO.EINVAL, true)

  const env_ = {}
  for (const { module: from, name: symbol, kind } of WebAssembly.Module.imports(module)) {
    if (from !== 'env' || kind !== 'function') continue
    const call = libc[symbol], wrap = WIDE.has(symbol) ? BigInt : Number
    env_[symbol] = !call ? () => { throw new Error(`unsupported system call: ${symbol}`) } : (...values) => {
      try { return wrap(call(...values)) } catch (error) {
        if (!error.code) throw error
        setErrno(error.code)
        return wrap(-1)
      }
    }
  }

  const vectors = (iovs, count) => Array.from({ length: count }, (_, i) => [view().getUint32(iovs + i * 8, true), view().getUint32(iovs + i * 8 + 4, true)])
  const wasi = {
    fd_read: (fd, iovs, count, out) => transfer(iovs, count, out, (ptr, length) => { const bytes = readFrom(fd, length); u8(ptr, bytes.length).set(bytes); return bytes.length }),
    fd_write: (fd, iovs, count, out) => transfer(iovs, count, out, (ptr, length) => writeTo(fd, u8(ptr, length))),
    proc_exit(code) { throw new Exit(code) },
  }
  function transfer(iovs, count, out, move) {
    try {
      let total = 0
      for (const [ptr, length] of vectors(iovs, count)) {
        const n = move(ptr, length)
        total += n
        if (n < length) break
      }
      view().setUint32(out, total, true)
      return 0
    } catch (error) {
      if (!error.code) throw error
      return WASI_ERRNO[error.code] ?? WASI_ERRNO.EINVAL
    }
  }

  ;({ exports } = await WebAssembly.instantiate(module, { env: env_, wasi_snapshot_preview1: wasi }))
  memory = exports.memory

  const alloc = bytes => { const ptr = exports.malloc(bytes.length) >>> 0; u8(ptr, bytes.length).set(bytes); return ptr }
  // A null-terminated array of C strings. Blood's runtime reads these with 8-byte slots, even on wasm32
  // (std/rt/args.blood, rt_arg_span and rt_env_entry).
  const vector = texts => {
    const pointers = texts.map(text => alloc(encoder.encode(`${text}\0`))), ptr = alloc(new Uint8Array(8 * pointers.length + 8))
    pointers.forEach((p, i) => view().setUint32(ptr + i * 8, p, true))
    return ptr
  }
  try {
    exports.__wasm_call_ctors?.()
    const values = { ...(cols ? { TERM: 'xterm-256color', COLUMNS: `${cols}` } : {}), PWD: cwd, ...env }
    const table = vector(Object.entries(values).map(([key, value]) => `${key}=${value}`))
    view().setUint32((exports.__blood_environ ?? exports.environ).value, table, true)
    return exports.__main_argc_argv(args.length + 1, vector([name, ...args]))
  } catch (error) {
    if (error instanceof Exit) return error.code
    stderr(encoder.encode(`${name}: ${error.message}\n`))
    return 134
  }
}

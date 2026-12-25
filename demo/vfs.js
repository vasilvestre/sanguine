// In-memory, synchronous file system. One instance per visitor; nothing here touches a real disk.
// Paths are absolute with "/". Failures throw an Error whose .code is ENOENT, EEXIST, ENOTDIR, EISDIR, ENOTEMPTY or EINVAL.

const MESSAGES = {
  ENOENT: 'no such file or directory',
  EEXIST: 'already exists',
  ENOTDIR: 'not a directory',
  EISDIR: 'is a directory',
  ENOTEMPTY: 'directory not empty',
  EINVAL: 'invalid argument',
}

export function fail(code, path) {
  const error = new Error(`${code}: ${MESSAGES[code] ?? code}${path ? `, ${path}` : ''}`)
  error.code = code
  throw error
}

// Resolves "." and ".." and duplicate slashes against cwd.
export function resolve(path, cwd = '/') {
  const out = []
  for (const part of (path.startsWith('/') ? path : `${cwd}/${path}`).split('/')) {
    if (part === '..') out.pop()
    else if (part && part !== '.') out.push(part)
  }
  return `/${out.join('/')}`
}

const toBytes = data => typeof data === 'string' ? new TextEncoder().encode(data) : data

function toBase64(bytes) {
  let text = ''
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(text)
}

const fromBase64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0))

export class Vfs {
  #ino = 1
  #root = this.#node('dir')

  #node(type) {
    const node = { type, ino: this.#ino++, mtime: Date.now(), size: 0 }
    if (type === 'dir') node.entries = new Map()
    else node.data = new Uint8Array(0) // capacity; only the first `size` bytes are content
    return node
  }

  // Walks to a node. Returns null when it is missing; a file used as a directory is ENOTDIR.
  #find(path) {
    let node = this.#root
    for (const part of resolve(path).split('/')) {
      if (!part) continue
      if (node.type !== 'dir') fail('ENOTDIR', path)
      node = node.entries.get(part)
      if (!node) return null
    }
    if (path.length > 1 && path.endsWith('/') && node.type !== 'dir') fail('ENOTDIR', path)
    return node
  }

  #parent(path) {
    const full = resolve(path), cut = full.lastIndexOf('/')
    if (full === '/') fail('EINVAL', path)
    const dir = this.#find(full.slice(0, cut) || '/') ?? fail('ENOENT', path)
    if (dir.type !== 'dir') fail('ENOTDIR', path)
    return [dir, full.slice(cut + 1)]
  }

  // Low level: a node is an inode, and stays usable after its name is removed.
  open(path, { create = false, exclusive = false, truncate = false } = {}) {
    let node = this.#find(path)
    if (node && create && exclusive) fail('EEXIST', path)
    if (!node) {
      if (!create) fail('ENOENT', path)
      if (path.endsWith('/')) fail('EISDIR', path)
      const [dir, name] = this.#parent(path)
      dir.entries.set(name, node = this.#node('file'))
      dir.mtime = node.mtime
    } else if (truncate) this.truncate(node, 0)
    return node
  }

  readAt(node, offset, length) {
    if (node.type === 'dir') fail('EISDIR')
    return node.data.subarray(Math.min(offset, node.size), Math.min(offset + length, node.size))
  }

  writeAt(node, offset, bytes) {
    if (node.type === 'dir') fail('EISDIR')
    const end = offset + bytes.length
    if (end > node.size) this.#resize(node, end)
    node.data.set(bytes, offset)
    node.mtime = Date.now()
    return bytes.length
  }

  truncate(node, size) {
    if (node.type === 'dir') fail('EISDIR')
    if (size < node.size) node.data.fill(0, size, node.size)
    this.#resize(node, size)
    node.mtime = Date.now()
  }

  #resize(node, size) {
    if (size > node.data.length) {
      const grown = new Uint8Array(Math.max(size, node.data.length * 2))
      grown.set(node.data.subarray(0, node.size))
      node.data = grown
    }
    node.size = size
  }

  info(node) {
    return { type: node.type, size: node.size, mtime: node.mtime, ino: node.ino }
  }

  // High level.
  stat(path) {
    try {
      const node = this.#find(path)
      return node && this.info(node)
    } catch { return null }
  }

  readdir(path) {
    const node = this.#find(path) ?? fail('ENOENT', path)
    if (node.type !== 'dir') fail('ENOTDIR', path)
    return [...node.entries.keys()].sort()
  }

  read(path) {
    const node = this.open(path)
    if (node.type === 'dir') fail('EISDIR', path)
    return node.data.slice(0, node.size)
  }

  // Creates or replaces a file. The parent must exist. A string is stored as UTF-8.
  write(path, data) {
    const node = this.open(path, { create: true })
    if (node.type === 'dir') fail('EISDIR', path)
    node.data = toBytes(data).slice()
    node.size = node.data.length
    node.mtime = Date.now()
  }

  mkdir(path, { recursive = false } = {}) {
    if (recursive) {
      let at = ''
      for (const part of resolve(path).split('/').slice(1)) {
        at += `/${part}`
        const node = this.#find(at)
        if (!node) this.mkdir(at)
        else if (node.type !== 'dir') fail('ENOTDIR', at)
      }
      return
    }
    if (this.#find(path)) fail('EEXIST', path)
    const [dir, name] = this.#parent(path)
    dir.entries.set(name, this.#node('dir'))
    dir.mtime = Date.now()
  }

  // Removes a file, or a directory and everything in it.
  rm(path) {
    if (!this.#find(path)) fail('ENOENT', path)
    const [dir, name] = this.#parent(path)
    dir.entries.delete(name)
    dir.mtime = Date.now()
  }

  rename(from, to) {
    const node = this.#find(from) ?? fail('ENOENT', from)
    const a = resolve(from), b = resolve(to)
    if (a === b) return
    if (b.startsWith(`${a}/`)) fail('EINVAL', to)
    const [source, oldName] = this.#parent(from), [target, newName] = this.#parent(to)
    const old = target.entries.get(newName)
    if (old && old.type !== node.type) fail(old.type === 'dir' ? 'EISDIR' : 'ENOTDIR', to)
    if (old?.entries?.size) fail('ENOTEMPTY', to)
    source.entries.delete(oldName)
    target.entries.set(newName, node)
    source.mtime = target.mtime = Date.now()
  }

  // { "/project": { mtime }, "/project/a.txt": { mtime, data: base64 } }, parents first.
  toJSON() {
    const out = {}
    const walk = (node, path) => {
      for (const [name, child] of node.entries) {
        const at = `${path}/${name}`
        out[at] = { mtime: child.mtime }
        if (child.type === 'dir') walk(child, at)
        else out[at].data = toBase64(child.data.subarray(0, child.size))
      }
    }
    walk(this.#root, '')
    return out
  }

  static from(json) {
    const fs = new Vfs()
    const entries = Object.entries(json)
    for (const [path, { data }] of entries) data === undefined ? fs.mkdir(path) : fs.write(path, fromBase64(data))
    for (const [path, { mtime }] of entries) fs.#find(path).mtime = mtime
    return fs
  }
}

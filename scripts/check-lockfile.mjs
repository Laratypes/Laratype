// @ts-check
// Checks the supply-chain inputs of bun.lock and the workspace manifests (B14 #189):
//  1. parse bun.lock as JSONC and require every packages entry to be a plain semver
//     (or workspace:) ref whose [0] name matches the key (or is a pinned alias), an empty
//     registry slot, and a four-element tuple with a real sha512- digest at index 3;
//  2. keep a text scan for non-registry sources as a second layer;
//  3. scan the manifests derived from workspaces.packages (dir and dir/*), plus
//     resolutions, workspaces.catalog and workspaces.catalogs.*; an npm: alias fails;
//  4. every workspace:<dir> lock ref names one of those directories, so a
//     traversing or undeclared path cannot point outside the workspace;
//  5. fail on a duplicate key in any lock object (JSON.parse keeps the last one);
//  6. no manifest or the lock adds trustedDependencies (the allowlist is empty);
//  7. bun pm untrusted must be fully understood and list no script outside the allowlist;
//  8. no package in Bun's default-trusted list may run scripts unless pinned in the allowlist,
//     because bun pm untrusted never lists those packages;
//  9. no .npmrc or bunfig.toml outside the allowlist in the root or a workspace, because
//     either can redirect the registry;
// 10. a missing node_modules is a warning locally and an error in CI, because the
//     install-script check cannot run without it;
// 11. a workspace directory, glob base or package.json that realpathSync resolves outside
//     the repository is refused before it is listed or read; a dir/* entry must be a real
//     directory (lstat), not a symlink.
// Usage: bun run check:lockfile
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.resolve(fileURLToPath(import.meta.url), '../..')
const ALLOWED_TRUSTED_DEPENDENCIES = /** @type {string[]} */ ([])
// Pinned by name@version: a version bump can change the script, so it needs a new review.
const ALLOWED_INSTALL_SCRIPTS = /** @type {{ id: string, reason: string }[]} */ ([
  {
    id: '@swc/core@1.16.22',
    reason: 'The only script bun pm untrusted reports; the SWC DI build needs it locally, and CI/release install with --ignore-scripts.',
  },
])
// Bun 1.3.14 runs the lifecycle scripts of these packages on a plain install and omits them
// from bun pm untrusted, so the lock's versions are allowlisted one by one.
const ALLOWED_DEFAULT_TRUSTED = /** @type {{ id: string, reason: string }[]} */ ([
  {
    id: 'esbuild@0.28.2',
    reason: 'Bun default-runs its postinstall (node install.js) without listing it as untrusted; Vite/Vitest use it and its binary comes from the optional @esbuild/* packages.',
  },
  {
    id: 'esbuild@0.25.9',
    reason: 'Nested esbuild under tsx; Bun default-runs the same postinstall, so it needs the same name@version approval.',
  },
  {
    id: 'vue-demi@0.14.10',
    reason: 'From @tanstack/vue-query (CL5 #436). Bun default-runs its postinstall, a node -e wrapper that requires scripts/postinstall.js and swallows errors; it only reads the installed vue version and copies the matching lib/v2, v2.7 or v3 build inside its own lib/ folder: no network, no child process, no write outside the package.',
  },
])
// Bun keys an npm: alias by the alias name and writes the resolved package in [0]. These three
// come from @isaacs/cliui's dependencies (a transitive package); each is pinned by key, [0] and
// [3], so a changed version, name or digest needs a new review.
const ALLOWED_LOCK_ALIASES = /** @type {{ key: string, resolved: string, integrity: string, reason: string }[]} */ ([
  {
    key: 'string-width-cjs',
    resolved: 'string-width@4.2.3',
    integrity: 'sha512-wKyQRQpjJ0sIp62ErSZdGsjMJWsap5oRNihHhu6G7JVO/9jIB6UyevL+tXuOqrng8j/cxKTWyWUwvSTriiZz/g==',
    reason: 'From @isaacs/cliui dependency "string-width-cjs": "npm:string-width@^4.2.0".',
  },
  {
    key: 'strip-ansi-cjs',
    resolved: 'strip-ansi@6.0.1',
    integrity: 'sha512-Y38VPSHcqkFrCpFnQ9vuSXmquuv5oXOKpGeT6aGrr3o3Gc9AlVa6JBfUSOCnbxGGZF+/0ooI7KrPuUSztUdU5A==',
    reason: 'From @isaacs/cliui dependency "strip-ansi-cjs": "npm:strip-ansi@^6.0.1".',
  },
  {
    key: 'wrap-ansi-cjs',
    resolved: 'wrap-ansi@7.0.0',
    integrity: 'sha512-YVGIj2kamLSTxw6NsZjoBxfSwsn0ycdesmc4p+Q21c5zPuZ1pl+NfxVdxPtdHvmNVOQ6XSYG4AUtyt/Fi7D16Q==',
    reason: 'From @isaacs/cliui dependency "wrap-ansi-cjs": "npm:wrap-ansi@^7.0.0".',
  },
])
// Paths are relative to the repository root and use forward slashes. Empty today; add an
// entry only after reviewing why the file exists.
const ALLOWED_REGISTRY_FILES = /** @type {{ path: string, reason: string }[]} */ ([])

const NON_REGISTRY_SOURCE_TEXT = 'https?:\\/\\/|git\\+|git@|git:|gitlab:|bitbucket:|ssh:|svn:|github:|file:|link:|tarball'
const NON_REGISTRY_SOURCE = new RegExp(`(?:${NON_REGISTRY_SOURCE_TEXT})`, 'i')
// A manifest alias ("pkg": "npm:real@1.0.0") installs a package under a name the manifest does not
// declare, so it is a non-registry source. The lock keeps the alias form Bun writes inside package
// metadata for a wrapped dependency ("string-width-cjs": "npm:string-width@^4.2.0").
const NON_REGISTRY_MANIFEST_SOURCE = new RegExp(`(?:${NON_REGISTRY_SOURCE_TEXT}|npm:)`, 'i')
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/
const GLOB_META = /[*?[\]{}!]/
const DEPENDENCY_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies', 'overrides', 'resolutions']

/**
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * Remove trailing commas outside strings, so Bun's JSONC lockfile can be parsed.
 * @param {string} text
 */
const stripTrailingCommas = (text) => {
  let result = ''
  let inString = false
  let escaped = false
  for (let index = 0; index < text.length; index++) {
    const char = text[index]
    if (inString) {
      result += char
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      result += char
      continue
    }
    if (char === ',') {
      let next = index + 1
      while (next < text.length && /\s/.test(text[next])) next++
      if (text[next] === ']' || text[next] === '}') continue
    }
    result += char
  }
  return result
}

/**
 * True when a relative directory uses forward slashes and stays inside the root.
 * @param {string} value
 */
const isSafeRelativeDirectory = (value) => {
  if (!value || value.startsWith('/') || path.win32.isAbsolute(value) || /^[A-Za-z]:/.test(value)) return false
  return value.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..')
}

/**
 * Split a lock entry's "name@ref" at the first "@" after the name, skipping a leading
 * scope "@", the way Bun writes it. lastIndexOf would read "pkg@npm:real@1.0.0" as ref
 * "1.0.0" and hide the npm: alias from the ref checks.
 * @param {string} value
 * @returns {{ name: string, ref: string } | undefined}
 */
const splitNameAndRef = (value) => {
  const start = value.startsWith('@') ? 1 : 0
  const at = value.indexOf('@', start)
  if (at <= start) return undefined
  return { name: value.slice(0, at), ref: value.slice(at + 1) }
}

/**
 * The package name a lock key names. Bun nests an entry under its parent ("tsx/esbuild", "parent/name")
 * or a scoped package under one ("parent/@scope/name"), and a top-level scoped name is its own two
 * segments, so the name starts at the last segment or, when that follows a scope, the last two.
 * @param {string} key
 */
const packageNameFromKey = (key) => {
  const segments = key.split('/')
  const previous = segments[segments.length - 2]
  const last = segments[segments.length - 1]
  return previous?.startsWith('@') ? `${previous}/${last}` : last
}

/**
 * A sha512 integrity is "sha512-" followed by the canonical Base64 of a 64-byte digest, which is the
 * form Bun writes and decodes. A bare prefix ("sha512-") gives Bun no digest to compare.
 * @param {unknown} value
 */
const isSha512Integrity = (value) => {
  if (typeof value !== 'string' || !value.startsWith('sha512-')) return false
  const payload = value.slice('sha512-'.length)
  if (payload.length === 0 || payload.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(payload)) return false
  const digest = Buffer.from(payload, 'base64')
  return digest.length === 64 && digest.toString('base64') === payload
}

/**
 * A registry "resolved" URL is the one HTTPS form that is allowed. Everything else that
 * looks like a non-registry source fails, including values that only appear after JSON
 * decoding (an escaped "https:" does not match on the raw text).
 * @param {unknown} value
 * @param {string} location
 * @param {string[]} errors
 * @param {string} [key]
 */
const scanDecodedSources = (value, location, errors, key = '') => {
  if (typeof value === 'string') {
    const match = value.match(NON_REGISTRY_SOURCE)
    if (!match) return
    if (key === 'resolved' && value.startsWith('https://registry.npmjs.org/')) return
    errors.push(`bun.lock: ${location}: non-registry source "${match[0]}"`)
    return
  }
  if (Array.isArray(value)) {
    for (const [index, child] of value.entries()) scanDecodedSources(child, `${location}[${index}]`, errors, '')
    return
  }
  if (isObject(value)) {
    for (const [childKey, child] of Object.entries(value)) scanDecodedSources(child, `${location}.${childKey}`, errors, childKey)
  }
}

/**
 * Scan JSONC text for duplicate keys in any object. JSON.parse silently keeps the
 * last value, so a duplicate would hide the earlier entry from every check here.
 * @param {string} text
 * @returns {{ key: string, path: string }[]}
 */
const findDuplicateKeys = (text) => {
  /** @type {{ kind: 'object' | 'array', path: string, keys?: Set<string>, pendingKey?: string, index?: number, state?: 'key' | 'value' }[]} */
  const stack = []
  /** @type {{ key: string, path: string }[]} */
  const duplicates = []
  let index = 0
  while (index < text.length) {
    const char = text[index]
    if (char === '"') {
      let end = index + 1
      while (end < text.length) {
        if (text[end] === '\\') {
          end += 2
          continue
        }
        if (text[end] === '"') break
        end++
      }
      const literal = text.slice(index, Math.min(end + 1, text.length))
      let value
      try {
        value = JSON.parse(literal)
      }
      catch {
        value = literal.slice(1, -1)
      }
      const frame = stack[stack.length - 1]
      if (frame?.kind === 'object' && frame.state === 'key' && frame.keys) {
        if (frame.keys.has(value)) duplicates.push({ key: value, path: frame.path })
        frame.keys.add(value)
        frame.pendingKey = value
        frame.state = 'value'
      }
      index = end + 1
      continue
    }
    if (char === '{' || char === '[') {
      const frame = stack[stack.length - 1]
      const parentPath = frame === undefined
        ? '$'
        : frame.kind === 'object' ? `${frame.path}.${frame.pendingKey ?? '?'}` : `${frame.path}[${frame.index ?? 0}]`
      stack.push(char === '{'
        ? { kind: 'object', path: parentPath, keys: new Set(), state: 'key' }
        : { kind: 'array', path: parentPath, index: 0 })
      index++
      continue
    }
    if (char === '}' || char === ']') {
      stack.pop()
      index++
      continue
    }
    if (char === ':') {
      const frame = stack[stack.length - 1]
      if (frame?.kind === 'object') frame.state = 'value'
      index++
      continue
    }
    if (char === ',') {
      const frame = stack[stack.length - 1]
      if (frame?.kind === 'object') frame.state = 'key'
      else if (frame?.kind === 'array') frame.index = (frame.index ?? 0) + 1
      index++
      continue
    }
    if (char === '/' && text[index + 1] === '/') {
      const newline = text.indexOf('\n', index)
      index = newline < 0 ? text.length : newline + 1
      continue
    }
    if (char === '/' && text[index + 1] === '*') {
      const close = text.indexOf('*/', index + 2)
      index = close < 0 ? text.length : close + 2
      continue
    }
    if (/\s/.test(char)) {
      index++
      continue
    }
    while (index < text.length && !/[\s,}\]:]/.test(text[index])) index++
  }
  return duplicates
}

/**
 * @param {string} context
 * @param {unknown} map
 * @param {string[]} errors
 */
const checkDependencyMap = (context, map, errors) => {
  if (!isObject(map)) return
  for (const [name, spec] of Object.entries(map)) {
    if (typeof spec === 'string') {
      if (NON_REGISTRY_MANIFEST_SOURCE.test(spec)) errors.push(`${context}.${name}: non-registry source "${spec}"`)
    }
    else if (isObject(spec)) {
      checkDependencyMap(`${context}.${name}`, spec, errors)
    }
  }
}

/**
 * @param {string} context
 * @param {Record<string, any>} pkg
 * @param {string[]} errors
 */
const checkTrusted = (context, pkg, errors) => {
  const trusted = pkg.trustedDependencies
  if (trusted === undefined) return
  if (!Array.isArray(trusted) || trusted.some(name => typeof name !== 'string')) {
    errors.push(`${context}: trustedDependencies must be an array of package names`)
    return
  }
  if (trusted.some(name => !ALLOWED_TRUSTED_DEPENDENCIES.includes(name))) {
    errors.push(`${context}: trustedDependencies is not allowed without review: ${JSON.stringify(trusted)}`)
  }
}

/**
 * True when a real path is the real root or sits below it.
 * @param {string} realRoot
 * @param {string} real
 */
const isInsideRepository = (realRoot, real) => {
  const relative = path.relative(realRoot, real)
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

/**
 * Resolve a filesystem target and refuse it when it lands outside the repository, so a workspace
 * directory, a glob base or a package.json symlinked to a sibling checkout is never read.
 * @param {string} realRoot
 * @param {string} target
 * @param {string} context
 * @param {string[]} errors
 * @returns {string | undefined} the resolved path, or undefined when it is refused
 */
const resolveInsideRepository = (realRoot, target, context, errors) => {
  let real
  try {
    real = realpathSync(target)
  }
  catch (error) {
    errors.push(`${context}: cannot resolve: ${error instanceof Error ? error.message : String(error)}`)
    return undefined
  }
  if (!isInsideRepository(realRoot, real)) {
    errors.push(`${context}: resolves outside the repository`)
    return undefined
  }
  return real
}

/**
 * Manifests declared by workspaces.packages. Only "dir" and "dir/*" are supported.
 * @param {string} targetRoot
 * @param {string} realRoot
 * @param {Record<string, any>} rootPkg
 * @param {string[]} errors
 * @returns {{ manifests: string[], directories: Set<string> }}
 */
const workspaceManifests = (targetRoot, realRoot, rootPkg, errors) => {
  const manifests = new Set([path.join(targetRoot, 'package.json')])
  // The root manifest is the "." workspace Bun writes for a named root package.
  const directories = new Set(['.'])
  const workspaces = rootPkg.workspaces
  if (workspaces !== undefined && !Array.isArray(workspaces) && !isObject(workspaces)) {
    errors.push('package.json: workspaces must be an array or an object')
  }
  if (isObject(workspaces) && workspaces.packages !== undefined && !Array.isArray(workspaces.packages)) {
    errors.push('package.json: workspaces.packages must be an array')
  }
  const globs = Array.isArray(workspaces)
    ? workspaces
    : isObject(workspaces) && Array.isArray(workspaces.packages) ? workspaces.packages : []
  for (const raw of globs) {
    if (typeof raw !== 'string') {
      errors.push(`package.json: workspaces.packages entry is not a string: ${JSON.stringify(raw)}`)
      continue
    }
    const glob = raw.replace(/\\/g, '/').replace(/\/+$/, '')
    if (!glob) {
      errors.push('package.json: workspaces.packages has an empty entry')
      continue
    }
    const hasMeta = GLOB_META.test(glob)
    if (hasMeta && !glob.endsWith('/*')) {
      errors.push(`package.json: workspaces.packages glob "${raw}" is unsupported (only "dir" and "dir/*")`)
      continue
    }
    if (glob.endsWith('/*')) {
      const basePart = glob.slice(0, -2)
      if (!basePart || GLOB_META.test(basePart) || !isSafeRelativeDirectory(basePart)) {
        errors.push(`package.json: workspaces.packages glob "${raw}" is unsupported (only "dir" and "dir/*")`)
        continue
      }
      const base = path.join(targetRoot, ...basePart.split('/'))
      if (!existsSync(base)) {
        errors.push(`package.json: workspaces.packages "${raw}" has no directory`)
        continue
      }
      const realBase = resolveInsideRepository(realRoot, base, `package.json: workspaces.packages "${raw}"`, errors)
      if (realBase === undefined) continue
      let found = 0
      for (const entry of readdirSync(realBase, { withFileTypes: true })) {
        // The dirent type is the lstat type: a symlinked directory does not register as a
        // workspace, even when it resolves inside the repository.
        if (!entry.isDirectory()) continue
        const manifest = path.join(base, entry.name, 'package.json')
        if (!existsSync(manifest)) continue
        const directory = path.join(base, entry.name)
        if (resolveInsideRepository(realRoot, directory, `${basePart}/${entry.name}`, errors) === undefined) continue
        if (resolveInsideRepository(realRoot, manifest, `${basePart}/${entry.name}/package.json`, errors) === undefined) continue
        manifests.add(manifest)
        directories.add(`${basePart}/${entry.name}`)
        found += 1
      }
      if (found === 0) errors.push(`package.json: workspaces.packages "${raw}" matched no package.json`)
    }
    else {
      if (hasMeta) {
        errors.push(`package.json: workspaces.packages glob "${raw}" is unsupported (only "dir" and "dir/*")`)
        continue
      }
      if (!isSafeRelativeDirectory(glob)) {
        errors.push(`package.json: workspaces.packages "${raw}" must be a directory inside the repository`)
        continue
      }
      const directory = path.join(targetRoot, ...glob.split('/'))
      if (!existsSync(directory)) {
        errors.push(`package.json: workspaces.packages "${raw}" has no package.json`)
        continue
      }
      if (resolveInsideRepository(realRoot, directory, `package.json: workspaces.packages "${raw}"`, errors) === undefined) continue
      const manifest = path.join(directory, 'package.json')
      if (!existsSync(manifest)) {
        errors.push(`package.json: workspaces.packages "${raw}" has no package.json`)
        continue
      }
      if (resolveInsideRepository(realRoot, manifest, `${glob}/package.json`, errors) === undefined) continue
      manifests.add(manifest)
      directories.add(glob)
    }
  }
  return { manifests: [...manifests].sort(), directories }
}

/**
 * @param {string} targetRoot
 * @param {string[]} errors
 * @returns {Set<string>} the declared workspace directories, relative to the root
 */
const checkManifests = (targetRoot, errors) => {
  let realRoot
  try {
    realRoot = realpathSync(targetRoot)
  }
  catch (error) {
    errors.push(`repository root: cannot resolve: ${error instanceof Error ? error.message : String(error)}`)
    return new Set()
  }
  const rootPath = path.join(targetRoot, 'package.json')
  if (resolveInsideRepository(realRoot, rootPath, 'package.json', errors) === undefined) return new Set()
  let rootPkg
  try {
    rootPkg = JSON.parse(readFileSync(rootPath, 'utf-8'))
  }
  catch (error) {
    errors.push(`package.json: cannot read or parse: ${error instanceof Error ? error.message : String(error)}`)
    return new Set()
  }
  const { manifests, directories } = workspaceManifests(targetRoot, realRoot, rootPkg, errors)
  for (const manifest of manifests) {
    const rel = path.relative(targetRoot, manifest).replace(/\\/g, '/') || 'package.json'
    if (resolveInsideRepository(realRoot, manifest, rel, errors) === undefined) continue
    let pkg
    try {
      pkg = JSON.parse(readFileSync(manifest, 'utf-8'))
    }
    catch (error) {
      errors.push(`${rel}: cannot parse: ${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    for (const field of DEPENDENCY_FIELDS) checkDependencyMap(`${rel}: ${field}`, pkg[field], errors)
    checkTrusted(rel, pkg, errors)
    if (isObject(pkg.workspaces)) {
      if (isObject(pkg.workspaces.catalog)) checkDependencyMap(`${rel}: workspaces.catalog`, pkg.workspaces.catalog, errors)
      if (isObject(pkg.workspaces.catalogs)) {
        for (const [name, catalog] of Object.entries(pkg.workspaces.catalogs)) {
          checkDependencyMap(`${rel}: workspaces.catalogs.${name}`, catalog, errors)
        }
      }
    }
  }
  return directories
}

/**
 * A workspace:<dir> ref must name a directory declared by workspaces.packages.
 * @param {string} name
 * @param {string} directory
 * @param {Set<string>} declared
 * @param {string[]} errors
 */
const checkWorkspaceReference = (name, directory, declared, errors) => {
  const context = `bun.lock: packages.${name}: workspace ref "${directory}"`
  if (directory.includes('\\')) {
    errors.push(`${context} must use forward slashes`)
    return
  }
  if (directory.startsWith('/') || path.win32.isAbsolute(directory) || /^[A-Za-z]:/.test(directory)) {
    errors.push(`${context} must be relative to the repository root`)
    return
  }
  // Bun writes "." for a named root package; the root manifest is always declared.
  if (directory === '.') return
  if (directory.split('/').some(segment => segment === '' || segment === '.' || segment === '..')) {
    errors.push(`${context} must not contain empty, "." or ".." segments`)
    return
  }
  if (!declared.has(directory)) {
    errors.push(`${context} is not a declared workspace directory (workspaces.packages)`)
  }
}

/**
 * @param {Record<string, any>} lock
 * @param {Set<string>} declaredWorkspaces
 * @param {string[]} errors
 * @returns {{ entries: number, integrity: number, workspace: number, packages: { name: string, version: string }[] }}
 */
const checkLockEntries = (lock, declaredWorkspaces, errors) => {
  if (!isObject(lock.packages)) {
    errors.push('bun.lock: "packages" is missing or not an object')
    return { entries: 0, integrity: 0, workspace: 0, packages: [] }
  }
  let entries = 0
  let integrity = 0
  let workspace = 0
  /** @type {{ name: string, version: string }[]} */
  const packages = []
  for (const [name, value] of Object.entries(lock.packages)) {
    entries += 1
    if (!Array.isArray(value)) {
      errors.push(`bun.lock: packages.${name} is not an array`)
      continue
    }
    const first = value[0]
    if (typeof first !== 'string') {
      errors.push(`bun.lock: packages.${name}[0] is not a name@ref string`)
      continue
    }
    const parsed = splitNameAndRef(first)
    if (parsed === undefined) {
      errors.push(`bun.lock: packages.${name}[0] has no name@ref: ${JSON.stringify(first)}`)
      continue
    }
    const { name: packageName, ref } = parsed
    const context = `bun.lock: packages.${name}:`
    const expectedName = packageNameFromKey(name)
    if (packageName !== expectedName) {
      const allowed = ALLOWED_LOCK_ALIASES.find(entry =>
        entry.key === name && entry.resolved === first && entry.integrity === value[3])
      if (allowed === undefined) {
        errors.push(`${context} resolves "${first}", but its key names "${expectedName}"; review it, then add it to ALLOWED_LOCK_ALIASES`)
        continue
      }
    }
    if (ref.includes('@')) {
      errors.push(`${context} ref must not contain "@": ${JSON.stringify(ref)}`)
      continue
    }
    if (ref.startsWith('workspace:')) {
      workspace += 1
      checkWorkspaceReference(name, ref.slice('workspace:'.length), declaredWorkspaces, errors)
      continue
    }
    if (ref.includes(':')) {
      errors.push(`${context} unsupported ref "${ref}" (only semver or workspace:)`)
      continue
    }
    if (!SEMVER.test(ref)) {
      errors.push(`${context} unsupported ref "${ref}" (only semver or workspace:)`)
      continue
    }
    if (value[1] !== '') {
      errors.push(`${context} registry slot must be empty, got ${JSON.stringify(value[1])}`)
      continue
    }
    if (value.length !== 4) {
      errors.push(`${context} registry entry must have exactly four elements, got ${value.length}`)
      continue
    }
    if (typeof value[3] !== 'string' || !value[3].startsWith('sha512-')) {
      errors.push(`${context} element 3 is not a sha512- integrity`)
      continue
    }
    if (!isSha512Integrity(value[3])) {
      errors.push(`${context} integrity is not a Base64 sha512 digest`)
      continue
    }
    integrity += 1
    packages.push({ name: packageName, version: ref })
  }
  return { entries, integrity, workspace, packages }
}

/**
 * Bun's default-trusted list runs lifecycle scripts on a plain install but bun pm untrusted
 * never lists them, so every matching lock entry must be pinned by name@version.
 * @param {{ name: string, version: string }[]} packages
 * @param {Set<string>} defaultTrusted
 * @param {string[]} errors
 */
const checkDefaultTrustedPackages = (packages, defaultTrusted, errors) => {
  for (const { name, version } of packages) {
    if (!defaultTrusted.has(name)) continue
    const id = `${name}@${version}`
    if (ALLOWED_DEFAULT_TRUSTED.some(entry => entry.id === id)) continue
    errors.push(`bun.lock: packages.${name}: default-trusted package is not in the allowlist: ${id}; review it, then add it to ALLOWED_DEFAULT_TRUSTED`)
  }
}

/**
 * @param {string} output
 * @returns {{ scripts: Set<string>, unknown: string[] }}
 */
const parseUntrusted = (output) => {
  const scripts = new Set()
  /** @type {string[]} */
  const unknown = []
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.replace(/\u001b\[[0-9;]*m/g, '').trim()
    if (!line) continue
    if (/^bun pm untrusted v\d+\.\d+\.\d+/.test(line)) continue
    if (line.startsWith('» [')) continue
    if (line.startsWith('These dependencies had their lifecycle scripts blocked during install.')) continue
    if (line.startsWith('If you trust them and wish to run their scripts, use ')) continue
    if (/^Found \d+ untrusted dependencies with scripts\.$/.test(line)) continue
    if (line === 'This means all packages with scripts are in "trustedDependencies" or none of your dependencies have scripts.') continue
    if (line === 'For more information, visit https://bun.com/docs/install/lifecycle#trusteddependencies') continue
    if (line === 'No untrusted dependencies with scripts found.') continue
    let normalized = line.replace(/\\/g, '/')
    if (normalized.startsWith('./')) normalized = normalized.slice(2)
    const index = normalized.lastIndexOf('node_modules/')
    const candidate = index >= 0 ? normalized.slice(index + 'node_modules/'.length) : normalized
    const match = candidate.match(/^(.+?)\s+@(\S+)$/)
    if (match) {
      scripts.add(`${match[1].trim()}@${match[2]}`)
      continue
    }
    unknown.push(line)
  }
  return { scripts, unknown }
}

/**
 * Parse "bun pm default-trusted". Any line that is not the header or a " - name" entry
 * fails closed: a changed format must not silently skip the default-trusted gate.
 * @param {string} output
 * @returns {{ names: Set<string>, errors: string[] }}
 */
const parseDefaultTrusted = (output) => {
  const names = new Set()
  /** @type {string[]} */
  const errors = []
  /** @type {number | undefined} */
  let expected
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.replace(/\u001b\[[0-9;]*m/g, '').trim()
    if (!line) continue
    if (expected === undefined) {
      const header = line.match(/^Default trusted dependencies \((\d+)\):$/)
      if (header === null) {
        errors.push(`bun pm default-trusted: unrecognized output line: ${line}`)
        return { names, errors }
      }
      expected = Number(header[1])
      continue
    }
    const entry = line.match(/^- (\S.*)$/)
    if (entry === null) {
      errors.push(`bun pm default-trusted: unrecognized output line: ${line}`)
      return { names, errors }
    }
    names.add(entry[1].trim())
  }
  if (expected === undefined) errors.push('bun pm default-trusted: empty output')
  else if (names.size !== expected) errors.push(`bun pm default-trusted: header says ${expected} entries, parsed ${names.size}`)
  return { names, errors }
}

/**
 * A .npmrc or bunfig.toml at the root or in a workspace can redirect the registry, so each
 * file must be allowlisted by path.
 * @param {string} targetRoot
 * @param {Set<string>} declaredWorkspaces
 * @param {{ path: string, reason: string }[]} allowlist
 * @param {string[]} errors
 * @returns {number} the number of allowlisted files found
 */
const checkRegistryFiles = (targetRoot, declaredWorkspaces, allowlist, errors) => {
  let allowed = 0
  for (const directory of [...declaredWorkspaces].sort()) {
    for (const file of ['.npmrc', 'bunfig.toml']) {
      const relative = directory === '.' ? file : `${directory}/${file}`
      const target = path.join(targetRoot, ...relative.split('/'))
      if (!existsSync(target)) continue
      if (allowlist.some(entry => entry.path === relative)) {
        allowed += 1
        continue
      }
      errors.push(`${relative}: registry configuration file is not in ALLOWED_REGISTRY_FILES; review it, then add it with a reason`)
    }
  }
  return allowed
}

/**
 * @param {{
 *   root?: string,
 *   untrustedOutput?: string,
 *   untrustedRunner?: (root: string) => string,
 *   defaultTrustedOutput?: string,
 *   defaultTrustedRunner?: (root: string) => string,
 *   registryFileAllowlist?: { path: string, reason: string }[],
 *   ci?: boolean,
 * }} [options]
 * @returns {{
 *   ok: boolean,
 *   errors: string[],
 *   warnings: string[],
 *   stats: { entries: number, integrity: number, workspace: number, installScripts: number, installScriptsSkipped: boolean, registryFiles: number },
 * }}
 */
export function checkLockfile(options = {}) {
  const targetRoot = options.root ?? root
  const ci = options.ci ?? Boolean(process.env.CI)
  /** @type {string[]} */
  const errors = []
  /** @type {string[]} */
  const warnings = []
  const lockPath = path.join(targetRoot, 'bun.lock')
  let lockText
  try {
    lockText = readFileSync(lockPath, 'utf-8')
  }
  catch (error) {
    throw new Error(`cannot read ${path.relative(targetRoot, lockPath)}: ${error instanceof Error ? error.message : String(error)}`)
  }

  // A registry "resolved" URL is the one HTTPS form that is allowed; check those separately
  // below, then scan the rest of the lock for non-registry sources.
  const sourceText = lockText.replace(/"resolved"\s*:\s*"https:\/\/registry\.npmjs\.org\/[^"]*"/g, '"resolved":"<registry>"')
  for (const [index, line] of sourceText.split(/\r?\n/).entries()) {
    const match = line.match(NON_REGISTRY_SOURCE)
    if (match) errors.push(`bun.lock:${index + 1}: non-registry source "${match[0]}"`)
  }
  for (const match of lockText.matchAll(/"resolved"\s*:\s*"([^"]*)"/g)) {
    if (!match[1].startsWith('https://registry.npmjs.org/')) {
      errors.push(`bun.lock: "resolved" points outside registry.npmjs.org: ${match[1]}`)
    }
  }

  for (const duplicate of findDuplicateKeys(lockText)) {
    errors.push(`bun.lock: duplicate key "${duplicate.key}" in object at ${duplicate.path}`)
  }

  const declaredWorkspaces = checkManifests(targetRoot, errors)
  const registryFiles = checkRegistryFiles(
    targetRoot,
    declaredWorkspaces,
    options.registryFileAllowlist ?? ALLOWED_REGISTRY_FILES,
    errors,
  )

  let stats = { entries: 0, integrity: 0, workspace: 0 }
  /** @type {{ name: string, version: string }[]} */
  let packageEntries = []
  let lock
  try {
    lock = JSON.parse(stripTrailingCommas(lockText))
  }
  catch (error) {
    errors.push(`bun.lock: cannot parse as JSONC: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (lock !== undefined) {
    if (!isObject(lock)) {
      errors.push('bun.lock: top level is not an object')
    }
    else {
      scanDecodedSources(lock, '$', errors)
      checkTrusted('bun.lock', lock, errors)
      const checked = checkLockEntries(lock, declaredWorkspaces, errors)
      stats = { entries: checked.entries, integrity: checked.integrity, workspace: checked.workspace }
      packageEntries = checked.packages
    }
  }

  /** @type {Set<string>} */
  let defaultTrusted = new Set()
  /** @type {string | undefined} */
  let defaultTrustedOutput = options.defaultTrustedOutput
  if (defaultTrustedOutput === undefined && options.defaultTrustedRunner) {
    defaultTrustedOutput = options.defaultTrustedRunner(targetRoot)
  }
  if (defaultTrustedOutput === undefined) {
    const child = spawnSync('bun', ['pm', 'default-trusted'], {
      cwd: targetRoot,
      encoding: 'utf-8',
    })
    if (child.status !== 0) {
      errors.push(`bun pm default-trusted failed (${child.status ?? 'no status'}): ${`${child.stdout ?? ''}${child.stderr ?? ''}`.trim()}`)
    }
    else {
      defaultTrustedOutput = `${child.stdout ?? ''}${child.stderr ?? ''}`
    }
  }
  if (defaultTrustedOutput !== undefined) {
    const parsed = parseDefaultTrusted(defaultTrustedOutput)
    for (const error of parsed.errors) errors.push(error)
    defaultTrusted = parsed.names
    checkDefaultTrustedPackages(packageEntries, defaultTrusted, errors)
  }

  let installScripts = 0
  let installScriptsSkipped = false
  /** @type {string | undefined} */
  let untrustedOutput = options.untrustedOutput
  if (untrustedOutput === undefined && options.untrustedRunner) {
    untrustedOutput = options.untrustedRunner(targetRoot)
  }
  if (untrustedOutput === undefined) {
    if (existsSync(path.join(targetRoot, 'node_modules'))) {
      const child = spawnSync('bun', ['pm', 'untrusted'], {
        cwd: targetRoot,
        encoding: 'utf-8',
      })
      if (child.status !== 0) {
        errors.push(`bun pm untrusted failed (${child.status ?? 'no status'}): ${`${child.stdout ?? ''}${child.stderr ?? ''}`.trim()}`)
        untrustedOutput = ''
      }
      else {
        untrustedOutput = `${child.stdout ?? ''}${child.stderr ?? ''}`
      }
    }
    else {
      installScriptsSkipped = true
      untrustedOutput = ''
      const message = 'node_modules is missing, so the install-script check was skipped; run bun install --ignore-scripts --frozen-lockfile first'
      if (ci) errors.push(message)
      else warnings.push(message)
    }
  }
  if (!installScriptsSkipped) {
    const parsed = parseUntrusted(untrustedOutput)
    for (const line of parsed.unknown) errors.push(`bun pm untrusted: unrecognized output line: ${line}`)
    for (const id of parsed.scripts) {
      if (!ALLOWED_INSTALL_SCRIPTS.some(entry => entry.id === id)) {
        errors.push(`install script not in the allowlist: ${id}; review it, then add it to ALLOWED_INSTALL_SCRIPTS by name@version`)
      }
      else {
        installScripts += 1
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats: { ...stats, installScripts, installScriptsSkipped, registryFiles },
  }
}

const isMain = (() => {
  if (process.argv[1] === undefined) return false
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))
  }
  catch {
    return false
  }
})()
if (isMain) {
  try {
    const result = checkLockfile()
    for (const warning of result.warnings) console.warn(`check:lockfile: warning: ${warning}`)
    if (!result.ok) {
      for (const error of result.errors) console.error(`check:lockfile: ${error}`)
      console.error(`check:lockfile failed: ${result.errors.length} problem(s)`)
      process.exit(1)
    }
    const { entries, integrity, workspace, installScripts, installScriptsSkipped } = result.stats
    const scripts = installScriptsSkipped
      ? ', install-script check skipped (no node_modules)'
      : `, ${installScripts} install script(s)`
    console.log(`check:lockfile passed (${entries} entries, ${integrity} sha512, ${workspace} workspace${scripts})`)
  }
  catch (error) {
    console.error(`check:lockfile: ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}

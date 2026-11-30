/**
 * Portability gate for the device bundle.
 *
 * Walks the runtime import graph starting at vta-core/src/index.ts and fails if any
 * reachable module imports a Node built-in or a package that cannot run on a phone.
 *
 * The trust stack is consumed as @p2p-trust-stack/core (npm). Its shipped `src/*.ts`
 * (the `development` export condition) is followed, so the *reachable subset* — not the
 * whole package — is verified rather than blindly trusted.
 *
 * `import type` statements are ignored: they are erased at build time.
 * `node:crypto` is allowed because Metro aliases it to vta-core/src/shims/node-crypto.ts.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const entries = process.argv.length > 2
  ? process.argv.slice(2).map((p) => resolve(p))
  : ['index.ts', 'device-polyfills.ts'].map((f) => resolve(here, '..', 'src', f));

const SHIMMED_BUILTINS = new Set(['node:crypto']);
const ALLOWED_PACKAGES = new Set([
  '@noble/curves', '@noble/hashes', '@noble/post-quantum',
  '@hpke/core', '@hpke/dhkem-x25519', '@hpke/chacha20poly1305',
  'multiformats', 'cesr', 'uuid', 'buffer', 'canonicalize',
]);
const CORE_PREFIX = '@p2p-trust-stack/core/';
const CORE_DIR = join(repoRoot, 'node_modules', '@p2p-trust-stack', 'core');

/** `@p2p-trust-stack/core/<sub>.js` → the package's shipped TS source, if present. */
function resolveCore(spec) {
  const rel = spec.slice(CORE_PREFIX.length).replace(/\.js$/, '.ts');
  const p = join(CORE_DIR, 'src', rel);
  return existsSync(p) ? p : null;
}

/** Runtime module specifiers of a file (type-only imports/exports excluded). */
function runtimeImports(file, text) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TS);
  const specs = [];
  const visit = (node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const typeOnly = clause?.isTypeOnly ||
        (clause && !clause.name && clause.namedBindings && ts.isNamedImports(clause.namedBindings) &&
          clause.namedBindings.elements.length > 0 && clause.namedBindings.elements.every((e) => e.isTypeOnly));
      if (!typeOnly) specs.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && !node.isTypeOnly) {
      specs.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
      specs.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return specs;
}

function packageName(spec) {
  const parts = spec.split('/');
  return spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
}

function resolveLocal(fromFile, spec) {
  const base = resolve(dirname(fromFile), spec);
  for (const candidate of [base, base.replace(/\.js$/, '.ts'), `${base}.ts`, join(base, 'index.ts')]) {
    if (existsSync(candidate) && candidate.endsWith('.ts')) return candidate;
  }
  throw new Error(`cannot resolve ${spec} from ${relative(repoRoot, fromFile)}`);
}

const seen = new Set();
const violations = [];
const stack = [...entries];
let coreResolved = 0;

while (stack.length) {
  const file = stack.pop();
  if (seen.has(file)) continue;
  seen.add(file);
  for (const spec of runtimeImports(file, readFileSync(file, 'utf8'))) {
    if (spec.startsWith('.')) {
      stack.push(resolveLocal(file, spec));
    } else if (spec.startsWith(CORE_PREFIX)) {
      const resolved = resolveCore(spec);
      if (resolved) { coreResolved += 1; stack.push(resolved); }
    } else if (spec.startsWith('node:')) {
      if (!SHIMMED_BUILTINS.has(spec)) violations.push(`${relative(repoRoot, file)} imports ${spec}`);
    } else if (!ALLOWED_PACKAGES.has(packageName(spec))) {
      violations.push(`${relative(repoRoot, file)} imports package ${spec}`);
    }
  }
}

console.log(`checked ${seen.size} modules (${coreResolved} reached into @p2p-trust-stack/core)`);
if (violations.length) {
  console.error(`\n${violations.length} portability violation(s):`);
  for (const v of violations) console.error(`  - ${v}`);
  process.exit(1);
}
console.log('portable: no Node-only or network-bound imports reachable from vta-core');

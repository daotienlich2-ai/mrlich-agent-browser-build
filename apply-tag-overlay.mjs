// Candidate-only overlay for OpenMausBot's pinned .omb.1 vendor builder.
// It never edits a local installation or publishes an application release.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, isAbsolute, join } from 'node:path';

const tagCommit = 'ca1742be32e5b79b92b6da2ee15c7523f9d64ac4';
const upstreamCommit = 'eb05921bad874cd2a1b4fa5d1149f1ed26576cae';
const upstreamArchiveSha = 'ed24a72a5260d9c1ea454cd849c44159bac570a6939ac645e4c5bdb98a421646';
const basePatchSha = '27a268a90de47603a473daefb5679ef9ddde3fad9152d52b04e563b3e192c9a9';
const stderrPatchSha = '2218a1271b7ecf590158af9cb4a48a478cbb7a084a9222514864efd95b230dd9';
const stderrPatchName = 'agent-browser-windows-stderr.patch';
const here = dirname(fileURLToPath(import.meta.url));
const hash = (value) => createHash('sha256').update(value).digest('hex');

function one(source, before, after) {
  const first = source.indexOf(before);
  assert(first !== -1 && source.indexOf(before, first + before.length) === -1,
    `Expected exactly one build recipe anchor: ${before.slice(0, 80)}`);
  return source.slice(0, first) + after + source.slice(first + before.length);
}

function verifyStderrPatch(bytes) {
  assert.equal(hash(bytes), stderrPatchSha, 'stderr patch SHA-256 mismatch');
  const files = [...bytes.toString('utf8').matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gm)]
    .map((match) => { assert.equal(match[1], match[2]); return match[1]; });
  assert.deepEqual(files, ['cli/Cargo.toml', 'cli/src/native/daemon.rs'],
    'stderr patch must change only the two approved vendor source files');
}

function apply(root) {
  assert(isAbsolute(root), 'checkout path must be absolute');
  assert.equal(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    tagCommit, 'OpenMausBot checkout is not the pinned .omb.1 release tag');
  const builderPath = join(root, 'scripts/build-windows-browser-vendor.mjs');
  const basePatchPath = join(root, 'third_party/browser/agent-browser-windows-stdio.patch');
  const targetPatchPath = join(root, 'third_party/browser', stderrPatchName);
  const stderrBytes = readFileSync(join(here, stderrPatchName));
  verifyStderrPatch(stderrBytes);
  assert.equal(hash(readFileSync(basePatchPath)), basePatchSha, 'PR1781 base patch SHA-256 mismatch');
  assert(!existsSync(targetPatchPath), 'candidate stderr patch already exists in tagged checkout');
  let builder = readFileSync(builderPath, 'utf8');
  assert(builder.includes('export const WINDOWS_VENDOR_VERSION = "0.36.0-omb.1";'));
  assert(builder.includes(`commit: "${upstreamCommit}"`));
  assert(builder.includes(`sha256: "${upstreamArchiveSha}"`));
  builder = one(builder,
    `export const WINDOWS_VENDOR_PATCH_SHA256 = "${basePatchSha}";`,
    `export const WINDOWS_VENDOR_PATCH_SHA256 = "${basePatchSha}";\nconst WINDOWS_VENDOR_STDERR_PATCH_SHA256 = "${stderrPatchSha}";`);
  builder = one(builder,
    'const patchPath = join(repository, "third_party/browser/agent-browser-windows-stdio.patch");',
    'const patchPath = join(repository, "third_party/browser/agent-browser-windows-stdio.patch");\nconst stderrPatchPath = join(repository, "third_party/browser/agent-browser-windows-stderr.patch");');
  builder = one(builder,
    '  const patch = readFileSync(patchPath);\n  verifyVendorPatch(patch);',
    '  const patch = readFileSync(patchPath);\n  verifyVendorPatch(patch);\n  const stderrPatch = readFileSync(stderrPatchPath);\n  assert.equal(digest(stderrPatch), WINDOWS_VENDOR_STDERR_PATCH_SHA256, "Windows stderr patch failed pinned SHA-256 verification");');
  builder = one(builder,
    '    command("git", ["apply", "--whitespace=error-all", "-"], source, { input: patch });',
    '    command("git", ["apply", "--whitespace=error-all", "-"], source, { input: patch });\n    const stderrSourceFiles = ["cli/Cargo.toml", "cli/src/native/daemon.rs"];\n    const stderrSourceHashesBefore = Object.fromEntries(stderrSourceFiles.map((file) => [file, digest(readFileSync(join(source, file)))]));\n    command("git", ["apply", "--check", "-"], source, { input: stderrPatch });\n    command("git", ["apply", "--whitespace=error-all", "-"], source, { input: stderrPatch });\n    const stderrSourceHashesAfter = Object.fromEntries(stderrSourceFiles.map((file) => [file, digest(readFileSync(join(source, file)))]));\n    for (const file of stderrSourceFiles) assert.notEqual(stderrSourceHashesBefore[file], stderrSourceHashesAfter[file], `Unchanged stderr source: ${file}`);');
  builder = one(builder,
    '    copyFileSync(patchPath, join(output, "agent-browser-windows-stdio.patch"));',
    '    copyFileSync(patchPath, join(output, "agent-browser-windows-stdio.patch"));\n    copyFileSync(stderrPatchPath, join(output, "agent-browser-windows-stderr.patch"));');
  builder = one(builder,
    '      toolchain: { rust, cargo, pnpm, node: process.version, mingw, linker },',
    '      candidateRevision: "cp10-stderr",\n      stderrPatch: { upstream: "https://github.com/vercel-labs/agent-browser/pull/2051", sha256: WINDOWS_VENDOR_STDERR_PATCH_SHA256, files: stderrSourceFiles.map((file) => ({ path: file, beforeSha256: stderrSourceHashesBefore[file], afterSha256: stderrSourceHashesAfter[file] })) },\n      toolchain: { rust, cargo, pnpm, node: process.version, mingw, linker },');
  writeFileSync(targetPatchPath, stderrBytes, { flag: 'wx' });
  writeFileSync(builderPath, builder);
  console.log(JSON.stringify({ status: 'TAG_OVERLAY_READY', tagCommit, basePatchSha, stderrPatchSha, candidateRevision: 'cp10-stderr' }));
}

function verifyOutput(output) {
  assert(isAbsolute(output), 'output path must be absolute');
  const provenance = JSON.parse(readFileSync(join(output, 'provenance.json'), 'utf8'));
  assert.equal(provenance.version, '0.36.0-omb.1');
  assert.equal(provenance.target, 'x86_64-pc-windows-gnu');
  assert.equal(provenance.source.commit, upstreamCommit);
  assert.equal(provenance.source.sha256, upstreamArchiveSha);
  assert.equal(provenance.patch.sha256, basePatchSha);
  assert.equal(provenance.stderrPatch.sha256, stderrPatchSha);
  assert.equal(provenance.candidateRevision, 'cp10-stderr');
  assert.deepEqual(provenance.stderrPatch.files.map((entry) => entry.path),
    ['cli/Cargo.toml', 'cli/src/native/daemon.rs']);
  for (const entry of provenance.stderrPatch.files) {
    assert.match(entry.beforeSha256, /^[0-9a-f]{64}$/);
    assert.match(entry.afterSha256, /^[0-9a-f]{64}$/);
    assert.notEqual(entry.beforeSha256, entry.afterSha256);
  }
  assert.equal(hash(readFileSync(join(output, 'agent-browser-windows-stdio.patch'))), basePatchSha);
  assert.equal(hash(readFileSync(join(output, stderrPatchName))), stderrPatchSha);
  const bytes = readFileSync(join(output, 'agent-browser-win32-x64.exe'));
  assert.equal(provenance.executable.bytes, bytes.length);
  assert.equal(provenance.executable.sha256, hash(bytes));
  assert.equal(bytes.toString('ascii', 0, 2), 'MZ');
  const pe = bytes.readUInt32LE(0x3c);
  assert.equal(bytes.readUInt32LE(pe), 0x4550);
  assert.equal(bytes.readUInt16LE(pe + 4), 0x8664);
  for (const name of ['agent-browser-LICENSE.txt', 'LICENSE-axe-core.txt', 'LICENSE-axe-core-THIRD-PARTY.txt'])
    assert(readFileSync(join(output, name)).length > 0, `missing ${name}`);
  console.log(JSON.stringify({ status: 'CANDIDATE_BUILD_VERIFIED', sha256: hash(bytes), bytes: bytes.length, provenance }));
}

const [mode, path] = process.argv.slice(2);
assert(path && process.argv.length === 4, 'Usage: node apply-tag-overlay.mjs --apply|--verify-output ABSOLUTE_PATH');
if (mode === '--apply') apply(path);
else if (mode === '--verify-output') verifyOutput(path);
else throw new Error('Unknown mode');

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const checker = fileURLToPath(new URL("../scripts/check-wallet-secrets.mjs", import.meta.url));
// Zero is an invalid Ethereum private scalar.
const dummy = "0".repeat(64);

function repo(t) {
  const prefix = join(resolve(tmpdir()), "zenthra-wallet-guard-");
  const cwd = mkdtempSync(prefix);
  t.after(() => {
    assert.ok(resolve(cwd).startsWith(prefix));
    rmSync(cwd, { recursive: true, force: true });
  });
  function git(...args) {
    assert.equal(spawnSync("git", args, { cwd }).status, 0);
  }
  git("init", "--quiet");
  function check(mode = "--staged", from = cwd) {
    const { status, stdout, stderr } = spawnSync(process.execPath, [checker, mode], { cwd: from, encoding: "utf8" });
    assert.ok(!(stdout + stderr).includes(dummy), "Guard output must omit values");
    return { status, output: stdout + stderr };
  }
  return { cwd, git, check };
}

test("credential filenames are rejected before content inspection", (t) => {
  const { cwd, git, check } = repo(t);
  writeFileSync(join(cwd, "p key.txt"), "fixture with no credentials");
  git("add", "--", "p key.txt");
  const result = check();
  assert.equal(result.status, 1);
  assert.match(result.output, /Credential-like filename in "p key\.txt"/);
});

test("a changed working copy cannot hide a key-shaped value already staged", (t) => {
  const { cwd, git, check } = repo(t);
  writeFileSync(join(cwd, "notes.txt"), dummy + "\n");
  git("add", "--", "notes.txt");
  writeFileSync(join(cwd, "notes.txt"), "Public project notes.\n");
  assert.equal(check().status, 1);
  assert.equal(check("--worktree").status, 0);
});

test("working-tree checks catch untracked signing material and allow ordinary public hashes", (t) => {
  const { cwd, git, check } = repo(t);
  writeFileSync(join(cwd, "deployment.json"), JSON.stringify({ transactionHash: "0x" + dummy }));
  writeFileSync(join(cwd, ".env.example"), "RELAYER_KEY=\n");
  git("add", "--", "deployment.json", ".env.example");
  assert.equal(check().status, 0);
  mkdirSync(join(cwd, "config"));
  writeFileSync(join(cwd, "config", "operator.json"), JSON.stringify({ privateKey: "0x" + dummy }));
  assert.equal(check().status, 0);
  assert.equal(check("--worktree").status, 1);
  mkdirSync(join(cwd, "other"));
  assert.equal(check("--worktree", join(cwd, "other")).status, 1);
});

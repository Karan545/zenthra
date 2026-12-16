import { spawnSync } from "node:child_process";
import { basename } from "node:path";

// Print paths and rule names only. Git reads the index for a release or the
// local source tree for an audit. Check suspicious filenames before contents.
function gitPaths(cwd, args, allowNoMatches = false) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (allowNoMatches && result.status === 1) return [];
  if (result.error || result.status !== 0) throw new Error("Git could not complete the check.");
  return result.stdout.split("\0").filter(Boolean);
}

function suspiciousName(path) {
  const name = basename(path).toLowerCase();
  if (/^\.env(?:\.|$)/.test(name)) return !/\.(example|sample|template)$/.test(name);
  if (/\.(key|p12|pfx|keystore)$/.test(name) || /^utc--/.test(name)) return true;
  const stem = name.replace(/\.(txt|text|md|json|pem|bak|backup|csv|env)$/, "");
  return /(?:^|[\s._-])(?:p[\s._-]*key|private[\s._-]*keys?|seed[\s._-]*phrase|recovery[\s._-]*phrase|mnemonic)(?:$|[\s._-](?:copy|backup|old|[0-9]+)$)/.test(stem);
}

const patterns = [
  "^[[:space:]]*(0x)?[[:xdigit:]]{64}[[:space:]]*$",
  "(private[[:space:]_-]*key|relayer[[:space:]_-]*key|deployer[[:space:]_-]*key|signing[[:space:]_-]*key)[\"']?[[:space:]]*[:=][[:space:]]*[\"']?(0x)?[[:xdigit:]]{64}([^[:xdigit:]]|$)",
  "^[[:space:]]*-----BEGIN ([[:alnum:]]+ )*PRIVATE KEY-----",
];

function run() {
  const [mode = "--staged", ...extra] = process.argv.slice(2);
  if (extra.length || !["--staged", "--worktree"].includes(mode)) {
    throw new Error("Use --staged for the Git index or --worktree for local source.");
  }
  const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" });
  if (top.status !== 0 || !top.stdout.trimEnd()) throw new Error("Run this check inside a Git working tree.");
  const root = top.stdout.trimEnd();
  const working = mode === "--worktree";
  const paths = gitPaths(root, ["ls-files", "-z", "--cached", ...(working ? ["--others", "--exclude-standard"] : [])]);
  const names = paths.filter(suspiciousName);
  const findings = names.length ? names : gitPaths(root, [
    "grep", "-I", "-i", "-l", "-z", "-E", "--no-textconv", ...(working ? ["--untracked", "--exclude-standard"] : ["--cached"]),
    ...patterns.flatMap((pattern) => ["-e", pattern]), "--", ".",
  ], true);
  for (const path of findings) {
    const safePath = JSON.stringify(path.replace(/(?:0x)?[a-f0-9]{64}/gi, "[redacted]"));
    console.error(`${names.length ? "Credential-like filename" : "Possible wallet key material"} in ${safePath}`);
  }
  if (findings.length) {
    console.error("Hold the release and review the flagged paths locally.");
    return 1;
  }
  console.log(`Wallet-key check passed for the ${working ? "working tree" : "Git index"}.`);
  return 0;
}

try {
  process.exitCode = run();
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");

function walkFiles(dir, predicate, results = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(full, predicate, results);
    } else if (predicate(full, entry.name)) {
      results.push(full);
    }
  }
  return results;
}

function parseYamlFrontmatterName(filePath) {
  const text = fs.readFileSync(filePath, "utf8");
  const lines = text.split(/\r?\n/);
  assert.equal(lines[0].trim(), "---", `${filePath}: missing frontmatter start`);
  let endIdx = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === "---") {
      endIdx = i;
      break;
    }
  }
  assert.ok(endIdx > 0, `${filePath}: missing frontmatter end`);
  const fm = lines.slice(1, endIdx).join("\n");
  const match = fm.match(/^name:\s*(.+)$/m);
  assert.ok(match, `${filePath}: missing frontmatter name`);
  return match[1].trim().replace(/^['"]|['"]$/g, "");
}

function checkSkills() {
  const skillsDir = path.join(ROOT_DIR, "skills");
  const dirs = fs
    .readdirSync(skillsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith("neon-"))
    .map((d) => d.name)
    .sort();
  assert.equal(dirs.length, 11, `Expected 11 neon-* skills, got ${dirs.length}`);
  for (const dirName of dirs) {
    const skillMd = path.join(skillsDir, dirName, "SKILL.md");
    assert.equal(fs.existsSync(skillMd), true, `Missing ${skillMd}`);
    const fmName = parseYamlFrontmatterName(skillMd);
    assert.equal(fmName, dirName, `Frontmatter name '${fmName}' != dir '${dirName}'`);
  }
  console.log(`OK: Verified ${dirs.length} skills frontmatter names.`);
}

function checkVerifierAndLicense() {
  const verifierPath = path.join(ROOT_DIR, "agents", "verifier.md");
  const verifierText = fs.readFileSync(verifierPath, "utf8");
  assert.match(verifierText, /^commandExecutionPolicy:\s*sandbox$/m);
  assert.match(verifierText, /^disallowedTools:\s*.*Edit.*Write/m);

  const licensePath = path.join(ROOT_DIR, "LICENSE");
  assert.equal(fs.existsSync(licensePath), true, "Missing root LICENSE file");
  const licenseText = fs.readFileSync(licensePath, "utf8");
  assert.match(licenseText, /MIT License/);
  assert.match(licenseText, /2026 thapld/);
  console.log("OK: Verified agents/verifier.md frontmatter and LICENSE.");
}

function checkMarkdownLinks() {
  const mdFiles = walkFiles(ROOT_DIR, (_, name) => name.endsWith(".md"));
  const broken = [];
  const linkRe = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

  for (const mdFile of mdFiles) {
    const raw = fs.readFileSync(mdFile, "utf8");
    const lines = raw.split(/\r?\n/);
    let inFence = false;
    for (let idx = 0; idx < lines.length; idx++) {
      const line = lines[idx];
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;

      // Strip inline code spans before scanning links
      const stripped = line.replace(/`[^`]*`/g, "");
      let match;
      while ((match = linkRe.exec(stripped)) !== null) {
        const href = match[1].trim();
        if (
          !href ||
          href.startsWith("#") ||
          /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)
        ) {
          continue;
        }
        const relPath = href.split("#")[0];
        if (!relPath) continue;
        const target = path.resolve(path.dirname(mdFile), relPath);
        if (!fs.existsSync(target)) {
          broken.push(
            `${path.relative(ROOT_DIR, mdFile)}:${idx + 1} -> ${href}`
          );
        }
      }
    }
  }

  assert.deepEqual(
    broken,
    [],
    `Broken relative markdown link(s):\n${broken.join("\n")}`
  );
  console.log(`OK: Verified 0 broken relative links across ${mdFiles.length} markdown files.`);
}

function checkShellAndPythonSyntax() {
  for (const shRel of [
    "install.sh",
    path.join("skills", "neon-cleanup", "scripts", "audit-clutter.sh"),
  ]) {
    const shPath = path.join(ROOT_DIR, shRel);
    const res = spawnSync("bash", ["-n", shPath], { encoding: "utf8" });
    assert.equal(res.status, 0, `bash -n failed for ${shRel}: ${res.stderr}`);
  }

  const pyFiles = walkFiles(ROOT_DIR, (_, name) => name.endsWith(".py"));
  assert.ok(pyFiles.length > 0, "Expected Python files to compile");
  const pyCacheTmp = fs.mkdtempSync(path.join(os.tmpdir(), "neonskill-pycache-"));
  let pyRes;
  try {
    pyRes = spawnSync("python3", ["-B", "-m", "py_compile", ...pyFiles], {
      encoding: "utf8",
      env: {
        ...process.env,
        PYTHONPYCACHEPREFIX: pyCacheTmp,
        PYTHONDONTWRITEBYTECODE: "1",
      },
    });
  } finally {
    fs.rmSync(pyCacheTmp, { recursive: true, force: true });
  }
  assert.equal(
    pyRes.status,
    0,
    `python3 -m py_compile failed:\n${pyRes.stderr}`
  );
  console.log(`OK: Verified shell syntax and py_compile across ${pyFiles.length} Python files.`);
}

function findBytecodeArtifacts(dir, found = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__pycache__") {
        found.push(path.relative(ROOT_DIR, full));
      } else {
        findBytecodeArtifacts(full, found);
      }
    } else if (entry.name.endsWith(".pyc")) {
      found.push(path.relative(ROOT_DIR, full));
    }
  }
  return found;
}

function checkBytecodeAndPackHygiene() {
  const gitignorePath = path.join(ROOT_DIR, ".gitignore");
  assert.equal(fs.existsSync(gitignorePath), true, "Missing root .gitignore file");
  const gitignoreLines = fs
    .readFileSync(gitignorePath, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim());
  assert.ok(
    gitignoreLines.includes("__pycache__/"),
    ".gitignore must explicitly list __pycache__/"
  );
  assert.ok(
    gitignoreLines.includes("*.pyc"),
    ".gitignore must explicitly list *.pyc"
  );

  const artifacts = findBytecodeArtifacts(ROOT_DIR);
  assert.deepEqual(
    artifacts,
    [],
    `Found Python bytecode artifacts in worktree:\n${artifacts.join("\n")}`
  );

  const packRes = spawnSync("npm", ["pack", "--dry-run"], {
    cwd: ROOT_DIR,
    encoding: "utf8",
  });
  assert.equal(
    packRes.status,
    0,
    `npm pack --dry-run failed:\n${packRes.stderr || packRes.stdout}`
  );
  const packOutput = `${packRes.stdout || ""}\n${packRes.stderr || ""}`;
  assert.doesNotMatch(
    packOutput,
    /__pycache__|\.pyc\b/,
    `npm pack --dry-run output contains Python bytecode entries:\n${packOutput}`
  );
  console.log("OK: Verified .gitignore bytecode rules, clean worktree, and clean npm pack --dry-run.");
}

checkSkills();
checkVerifierAndLicense();
checkMarkdownLinks();
checkShellAndPythonSyntax();
checkBytecodeAndPackHygiene();

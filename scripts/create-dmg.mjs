import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const root = process.cwd();
const releaseDir = path.join(root, "release");
const arch = process.arch === "arm64" ? "arm64" : "x64";
const appName = "A Stock Monitor.app";
const appPath = path.join(releaseDir, `mac-${arch}`, appName);
const stagingDir = path.join(releaseDir, "dmg-staging");
const dmgPath = path.join(releaseDir, `A-Stock-Monitor-0.1.0-${arch}.dmg`);

if (!fs.existsSync(appPath)) {
  throw new Error(`Cannot find packaged app at ${appPath}`);
}

fs.rmSync(stagingDir, { recursive: true, force: true });
fs.rmSync(dmgPath, { force: true });
fs.mkdirSync(stagingDir, { recursive: true });

fs.cpSync(appPath, path.join(stagingDir, appName), { recursive: true });
fs.symlinkSync("/Applications", path.join(stagingDir, "Applications"));

execFileSync(
  "hdiutil",
  ["create", "-volname", "A Stock Monitor", "-srcfolder", stagingDir, "-ov", "-format", "UDZO", dmgPath],
  { stdio: "inherit" }
);

console.log(`DMG created: ${dmgPath}`);

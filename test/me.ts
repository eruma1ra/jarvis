// Tests run on the sample in an empty config dir, never on the owner's own me.json and briefs.
import { copyFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.JARVIS_DIR = mkdtempSync(join(tmpdir(), "jarvis-me-"));
process.env.CREW_CONFIG_DIR = mkdtempSync(join(tmpdir(), "jarvis-crew-")); // /crew on|stop and /off never touch the real crew switches
copyFileSync(join(import.meta.dir, "../me.example.json"), join(process.env.JARVIS_DIR, "me.json"));
await import("../src/me");

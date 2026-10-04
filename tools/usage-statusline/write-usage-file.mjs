#!/usr/bin/env node
// Genesis Engine usage status-line script (sample).
//
// Install: point your interactive Claude Code status line at this file:
//
//   { "statusLine": { "type": "command",
//                     "command": "node C:\\path\\to\\genesis-engine\\tools\\usage-statusline\\write-usage-file.mjs" } }
//
// and set GENESIS_USAGE_FILE to the path the engine server reads
// (that path comes from engine config). Default location:
//   %USERPROFILE%\.genesis\usage-readings.json  (Windows)
//   ~/.genesis/usage-readings.json              (macOS/Linux)
//
// How it works: Claude Code pipes a JSON object to this script on stdin.
// For Pro/Max subscribers, after the first API response, it includes
//   rate_limits.five_hour.{used_percentage, resets_at}
//   rate_limits.seven_day.{used_percentage, resets_at}
// (percentages 0-100, resets as Unix epoch seconds). This script copies
// those two windows into the file. Zero network calls: stdin in, file out.
// When the fields are absent (API/enterprise plans, before the first
// response), the file is left untouched so the server keeps reporting
// `unknown` instead of a stale or zero reading.
//
// The stdout line is what Claude Code shows in the status bar.

import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

function defaultFilePath() {
  return join(homedir(), ".genesis", "usage-readings.json");
}

const outPath = process.env.GENESIS_USAGE_FILE || defaultFilePath();

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  raw += chunk;
});
process.stdin.on("end", async () => {
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    console.log("[genesis]");
    return;
  }

  const fiveHour = data?.rate_limits?.five_hour;
  const sevenDay = data?.rate_limits?.seven_day;

  const parts = [];
  if (typeof fiveHour?.used_percentage === "number") {
    parts.push(`5h ${Math.round(fiveHour.used_percentage)}%`);
  }
  if (typeof sevenDay?.used_percentage === "number") {
    parts.push(`7d ${Math.round(sevenDay.used_percentage)}%`);
  }
  console.log(parts.length > 0 ? `[genesis] ${parts.join(" · ")}` : "[genesis]");

  // Only touch the file when at least one window is present; never write
  // zeros for absent windows.
  if (parts.length === 0) return;

  const payload = { written_at: new Date().toISOString() };
  if (typeof fiveHour?.used_percentage === "number") {
    payload.five_hour_used_percentage = fiveHour.used_percentage;
  }
  if (typeof fiveHour?.resets_at === "number") {
    payload.five_hour_resets_at = fiveHour.resets_at;
  }
  if (typeof sevenDay?.used_percentage === "number") {
    payload.weekly_used_percentage = sevenDay.used_percentage;
  }
  if (typeof sevenDay?.resets_at === "number") {
    payload.weekly_resets_at = sevenDay.resets_at;
  }

  try {
    await mkdir(dirname(outPath), { recursive: true });
    await writeFile(outPath, JSON.stringify(payload, null, 2) + "\n", "utf8");
  } catch {
    // The status line must never break the session; the server side
    // reports `unknown` if the file goes stale.
  }
});

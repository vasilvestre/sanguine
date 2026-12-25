#!/usr/bin/env -S node --no-warnings
// Starts the Blood server when it is installed, this folder's Node server otherwise.
// SANGUINE_SERVER=node or blood settles it. The Blood one takes this process's place: no Node stays in memory.
import path from "node:path"
import { spawnSync } from "node:child_process"
import { which } from "./apps.mjs"

const home = path.resolve(import.meta.dirname, ".."), want = process.env.SANGUINE_SERVER
const core = process.env.SANGUINE_CORE || which(path.join(home, "bin/sanguine-core")) || which("sanguine-core")
// Asked first: a binary built for another machine would otherwise end the process with no explanation.
const works = want !== "node" && process.execve && core && spawnSync(core, ["--help"]).status === 0
if (works) process.execve(core, [core, ...process.argv.slice(2)], { ...process.env, SANGUINE_HOME: home })
if (want === "blood") { console.error(core ? `${core} does not run here` : "sanguine-core not found: put it in your PATH or in bin/"); process.exit(1) }
await import("./main.mjs")

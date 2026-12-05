#!/usr/bin/env bun
import { runCli } from "../presets/cli.js"
import { runMcpServer } from "../presets/mcp.js"

const argv = process.argv.slice(2)
// `mcp --help` falls through to runCli, which prints the usage.
if (argv[0] === "mcp" && !argv.includes("--help") && !argv.includes("-h")) {
  await runMcpServer()
  process.exit(0)
}

const res = runCli(argv, process.cwd())
if (res.stdout.length > 0) process.stdout.write(res.stdout)
if (res.stderr.length > 0) process.stderr.write(res.stderr)
process.exit(res.exitCode)

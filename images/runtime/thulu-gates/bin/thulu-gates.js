#!/usr/bin/env node
import { handOver } from "../lib/handover.js";

const handed = handOver(process.argv.slice(2), import.meta.url);
if (handed !== null) {
  process.exitCode = handed;
} else {
  const { main } = await import("../lib/cli.js");
  process.exitCode = await main(process.argv.slice(2));
}

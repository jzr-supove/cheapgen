#!/usr/bin/env node
import { main } from '../src/cli/main.js';

// A reader of stderr that has gone away must not fail the command.
process.stderr.on('error', () => {});
process.exitCode = await main(process.argv.slice(2));

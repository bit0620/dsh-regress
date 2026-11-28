#!/usr/bin/env node
import { main } from '../src/cli.js'

main(process.argv.slice(2)).catch(error => {
  process.stderr.write(`dsh-regress: ${error instanceof Error ? error.message : String(error)}\n`)
  process.exitCode = 2
})
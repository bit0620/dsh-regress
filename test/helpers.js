import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const fakeDsh = fileURLToPath(new URL('./fake-dsh.js', import.meta.url))

export async function makeTempDir(prefix = 'dsh-regress-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix))
}

export async function writeFixture(root) {
  await fs.mkdir(path.join(root, 'fixtures', 'hello', 'src'), { recursive: true })
  await fs.writeFile(
    path.join(root, 'fixtures', 'hello', 'package.json'),
    '{"type":"module"}\n',
    'utf8',
  )
  await fs.writeFile(
    path.join(root, 'fixtures', 'hello', 'src', 'math.js'),
    'export function add(a, b) {\n  return a - b\n}\n',
    'utf8',
  )
  await fs.writeFile(
    path.join(root, 'fixtures', 'hello', 'test.js'),
    [
      "import { add } from './src/math.js'",
      '',
      'if (add(2, 3) !== 5) {',
      "  console.error('add(2, 3) must be 5')",
      '  process.exit(1)',
      '}',
      '',
      "console.log('ok')",
      '',
    ].join('\n'),
    'utf8',
  )
}

export async function writeSuite(root, {
  name = 'test-suite',
  id = 'fix',
  task = 'FIX_MATH',
  extraChecks = [],
  requireExitZero,
  dshTimeoutMs = 30000,
} = {}) {
  const checks = [
    {
      type: 'command',
      run: 'node test.js',
      expectExit: 0,
    },
    {
      type: 'file_contains',
      path: 'src/math.js',
      text: 'return a + b',
    },
    {
      type: 'json',
      path: 'out.json',
      pathExpr: 'items[1]',
      equals: 2,
    },
    ...extraChecks,
  ]

  const yaml = `name: ${name}
description: Test suite
dsh:
  command: [node, ${JSON.stringify(fakeDsh)}]
  profile: headless
  permissionMode: workspace-write
  approvalPolicy: never
  timeoutMs: ${dshTimeoutMs}
${requireExitZero === false ? 'requireExitZero: false' : ''}
cases:
  - id: ${id}
    fixture: fixtures/hello
    task: ${task}
    checks:
${checks.map(check => `      - ${JSON.stringify(check)}`).join('\n')}
`
  const file = path.join(root, `${name}.yml`)
  await fs.writeFile(file, yaml, 'utf8')
  return file
}
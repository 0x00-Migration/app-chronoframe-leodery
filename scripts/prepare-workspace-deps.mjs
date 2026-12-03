import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// 上游用 pnpm 的 `build:deps` 手动构建内部包；Dopame 的 CI 只跑
// `bun install` + `acdev build`，所以把这一步挂到 postinstall 上自动完成。
// 幂等：产物已存在就跳过，避免每次 install 都重新打包。
const root = fileURLToPath(new URL('../', import.meta.url))
const pkgDir = resolve(root, 'packages/webgl-image')
const built = resolve(pkgDir, 'dist/index.mjs')

if (existsSync(built)) {
  console.log('[prepare-workspace-deps] @chronoframe/webgl-image already built, skipping')
  process.exit(0)
}

/**
 * Building the sub-package makes @vitejs/plugin-vue's oxc transform walk up to
 * the repository root tsconfig, which references `.nuxt/tsconfig.app.json`.
 * That file only exists after `nuxt prepare`, but postinstall runs earlier, so
 * CI failed with:
 *   [TSCONFIG_ERROR] Failed to load tsconfig '../../.nuxt/tsconfig.app.json'
 * A minimal placeholder unsticks the transform; the real file is written by the
 * following `nuxt build`. (Locally this hid for a while because .nuxt already
 * existed from an earlier build, so only a clean checkout exposed it.)
 */
function ensureRootNuxtTsconfig() {
  const rootTsconfig = resolve(root, 'tsconfig.json')
  let references = []
  try {
    references = JSON.parse(readFileSync(rootTsconfig, 'utf8')).references ?? []
  } catch {
    references = []
  }
  // Fall back to the known Nuxt set if references are unavailable for any reason.
  const paths = references.length
    ? references.map((ref) => ref.path)
    : [
        './.nuxt/tsconfig.app.json',
        './.nuxt/tsconfig.server.json',
        './.nuxt/tsconfig.shared.json',
        './.nuxt/tsconfig.node.json',
      ]

  let written = 0
  for (const rel of paths) {
    const target = resolve(root, rel)
    if (existsSync(target)) continue
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(
      target,
      `${JSON.stringify(
        {
          compilerOptions: {
            target: 'ESNext',
            module: 'ESNext',
            moduleResolution: 'bundler',
            skipLibCheck: true,
          },
          include: [],
        },
        null,
        2,
      )}\n`,
    )
    written++
  }
  if (written)
    console.log(
      `[prepare-workspace-deps] wrote ${written} placeholder tsconfig(s) under .nuxt/`,
    )
}

ensureRootNuxtTsconfig()

// CI has `bun` on PATH (POSIX). On Windows a bare `bun` may not resolve from
// cmd, so allow an explicit path via BUN_BIN.
const bunBin = process.env.BUN_BIN ?? 'bun'

console.log('[prepare-workspace-deps] building @chronoframe/webgl-image ...')

const attempts = [
  { label: 'bun run build', cmd: bunBin, args: ['run', 'build'] },
  { label: 'bun x vite', cmd: bunBin, args: ['x', 'vite', 'build'] },
]

for (const attempt of attempts) {
  const result = spawnSync(attempt.cmd, attempt.args, {
    cwd: pkgDir,
    stdio: 'inherit',
    shell: false,
  })
  if (result.status === 0 && existsSync(built)) {
    console.log('[prepare-workspace-deps] done')
    process.exit(0)
  }
  const code = result.error ? result.error.message : (result.status ?? 'n/a')
  console.error(`[prepare-workspace-deps] failed (${attempt.label}): ${code}`)
}

console.error('[prepare-workspace-deps] @chronoframe/webgl-image build did not succeed')
process.exit(1)

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// 上游用 pnpm 的 `build:deps` 手动构建内部包；Dopame 的 CI 只跑
// `bun install` + `acdev build`，所以把这一步挂到 postinstall 上自动完成。
// 幂等：产物已存在就跳过，避免每次 install 都重新打包。
const root = fileURLToPath(new URL('../', import.meta.url))
const pkgDir = resolve(root, 'packages/webgl-image')
const built = resolve(pkgDir, 'dist/index.mjs')

if (existsSync(built)) {
  console.log('[prepare-workspace-deps] @chronoframe/webgl-image 已构建，跳过')
  process.exit(0)
}

console.log('[prepare-workspace-deps] 构建 @chronoframe/webgl-image ...')
const viteBin = resolve(root, 'node_modules/vite/bin/vite.js')

const attempts = [
  { cmd: 'bun', args: ['run', 'build'], shell: true },
  { cmd: process.execPath, args: [viteBin, 'build'], shell: false },
]

for (const attempt of attempts) {
  const result = spawnSync(attempt.cmd, attempt.args, {
    cwd: pkgDir,
    stdio: 'inherit',
    shell: attempt.shell,
  })
  if (result.status === 0 && existsSync(built)) {
    console.log('[prepare-workspace-deps] 完成')
    process.exit(0)
  }
  if (result.error && attempt !== attempts[attempts.length - 1]) continue
  if (result.status !== 0) {
    console.error(`[prepare-workspace-deps] 构建失败（${attempt.cmd}），退出码 ${result.status}`)
  }
}

console.error('[prepare-workspace-deps] @chronoframe/webgl-image 构建未成功')
process.exit(1)

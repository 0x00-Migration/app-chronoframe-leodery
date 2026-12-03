import { access, copyFile, cp, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const marker = '// ChronoFrame private app-secret bootstrap'

/** Side-effect module so named re-exports cannot evaluate the Nitro entry first. */
function bootstrapSource() {
  return `import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureAppSecret } from './app-secret.mjs'
// Dopame OS 把 cwd 设为应用数据目录，而 Drizzle 迁移 SQL 属于代码资源，
// 构建时已被复制到本入口同级 migrations/ 下，这里注入绝对路径保证能找到。
process.env.DATABASE_MIGRATIONS ||= join(dirname(fileURLToPath(import.meta.url)), 'migrations')
const { secret, source } = ensureAppSecret(resolve(process.cwd(), 'data/.app-secret'))
if (source !== 'legacy') {
  const key = process.env.NITRO_APP_SECRET !== undefined ? 'NITRO_APP_SECRET' : 'NUXT_APP_SECRET'
  process.env[key] = JSON.stringify(secret)
}
`
}

function wrapperSource() {
  return `${marker}
import './app-secret-bootstrap.mjs'
export * from './index.runtime.mjs'
export { default } from './index.runtime.mjs'
`
}

async function copySecretUtilities(serverDir) {
  await copyFile(
    new URL('../server/utils/app-secret.mjs', import.meta.url),
    join(serverDir, 'app-secret.mjs'),
  )
  // Copy the canonical implementation; the Self-hosted re-export path is not
  // valid once these files live beside the prepared Nitro entry.
  await copyFile(
    new URL('../scripts/app-secret-validation.mjs', import.meta.url),
    join(serverDir, 'app-secret-validation.mjs'),
  )
}

async function writeWrapper(serverDir) {
  await writeFile(
    join(serverDir, 'app-secret-bootstrap.mjs'),
    bootstrapSource(),
  )
  await writeFile(join(serverDir, 'index.mjs'), wrapperSource())
}

/** 迁移 SQL 属于代码资源，随包一起走；运行时由 bootstrap 注入绝对路径。 */
async function copyMigrations(serverDir) {
  await cp(
    new URL('../packages/database/migrations', import.meta.url),
    join(serverDir, 'migrations'),
    { recursive: true },
  )
}

/**
 * 顶层 node_modules 只有直接依赖，传递依赖（如 h3 用到的 uncrypto）落在
 * Bun 的 .bun/<name>@<version>/node_modules/<name> 隔离目录里，两种位置都要找。
 */
async function locatePackage(pkg) {
  const direct = new URL(`../node_modules/${pkg}`, import.meta.url)
  try {
    await access(direct)
    return direct
  } catch {}
  const bunDir = new URL('../node_modules/.bun/', import.meta.url)
  let entries = []
  try {
    entries = await readdir(bunDir)
  } catch {
    return null
  }
  const match = entries.find((e) => e === pkg || e.startsWith(`${pkg}@`))
  if (!match) return null
  const nested = new URL(`${match}/node_modules/${pkg}`, bunDir)
  try {
    await access(nested)
    return nested
  } catch {
    return null
  }
}

/**
 * Nitro 依赖追踪按 "node" 条件挑选文件，Bun 运行时却按 exports 里的 "bun" 条件解析，
 * 两者不一致时会被追踪成「缺文件」的外部依赖。整包复制可以同时解决两类问题：
 * 缺少条件分支文件（uncrypto），以及 optionalDependencies 里的二进制（exiftool）。
 */
async function copyVendoredPackage(serverDir, pkg) {
  const source = await locatePackage(pkg)
  if (!source) {
    console.warn(`[prepare-runtime] 未找到 ${pkg}，跳过复制`)
    return false
  }
  // Bun 的 node_modules 里这些包是指向 .bun/ 的符号链接，Windows 没有创建符号链接的
  // 权限（EPERM）。必须解引用复制实体文件，产物才能独立运行。
  await cp(source, join(serverDir, 'node_modules', pkg), {
    recursive: true,
    dereference: true,
    force: true,
  })
  return true
}

/** exiftool 二进制在 optionalDependencies 里，按构建平台挑对应的包。 */
async function copyExifTool(serverDir) {
  const pkg =
    process.platform === 'win32' ? 'exiftool-vendored.exe' : 'exiftool-vendored.pl'
  if (!(await copyVendoredPackage(serverDir, pkg)))
    console.warn(
      `[prepare-runtime] ${pkg} 未安装，运行时需保证 PATH 中存在 exiftool`,
    )
}

/** h3 以外部模块形态引入 uncrypto，其内部 import 不经过打包器，只能整包补齐。 */
async function copyUncrypto(serverDir) {
  await copyVendoredPackage(serverDir, 'uncrypto')
}

/** Keep the generated Node entry usable directly, in preview and in Docker. */
export async function prepareSelfHostedRuntime(serverDir) {
  const entry = join(serverDir, 'index.mjs')
  const runtime = join(serverDir, 'index.runtime.mjs')
  await copyMigrations(serverDir)
  await copyExifTool(serverDir)
  await copyUncrypto(serverDir)
  const source = await readFile(entry, 'utf8')

  // A fresh Nitro entry must always become the runtime source, even when a runtime
  // file from an earlier build is still present. Never wrap stale generated code.
  if (!source.startsWith(marker)) {
    await copySecretUtilities(serverDir)
    await writeFile(runtime, source)
    await writeWrapper(serverDir)
    return
  }

  // `index.mjs` is already our wrapper. The original Nitro entry must exist so a
  // repeated hook can refresh the wrapper without losing the runtime module.
  try {
    await access(runtime)
  } catch (error) {
    if (error.code === 'ENOENT')
      throw new Error(
        `Cannot refresh ${entry}: ${runtime} is missing. Run a clean build.`,
      )
    throw error
  }
  await copySecretUtilities(serverDir)
  await writeWrapper(serverDir)
}

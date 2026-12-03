# ChronoFrame — Dopame OS 迁移版

> 原项目：[HoshinoSuzumi/chronoframe](https://github.com/HoshinoSuzumi/chronoframe) · ★ 1,993 · AGPL-3.0-only
> 赛事认领 id：`chronoframe` · C 档（10 分）· 官方迁移难度分 **1**（全场最低档）
> 本迁移版保留原作者署名与 AGPL-3.0 许可声明，见文末「许可证与署名」。

## 这是什么

自托管的个人相册：上传照片后自动生成缩略图、读取 EXIF、识别拍摄位置；支持按时间、相册浏览。

---

## 一、启动（验收官请先看这一段）

**验收环境不需要自己装 Node.js / pnpm / Docker，也不需要联网。**

1. 在 Dopame OS 中打开本应用（地址以应用卡片显示为准），等待后端就绪（由 Bun 运行）。
2. 首次进入会弹出**设置向导**：填写管理员邮箱 + 密码（无需邮件验证）。
3. 存储方式选「本地存储」，路径填**应用数据目录**下的 `storage`，不要填宿主机绝对路径。
4. 完成向导 → 进入 `/dashboard`，即完成管理员创建与登录。

**数据放在哪**：数据库、session 密钥、上传的照片全部在应用数据目录 `data/` 内。换机器时把整个目录带走即可。

> 本地开发（非验收）才需要：`bun install` → `bun run dev`，访问 `http://localhost:3000`，存储路径填 `./data/storage`。
>
> 命令行构建：在**仓库根**执行 `bunx nuxt build`。注意 `scripts/self-hosted.mjs` 里硬编码了 `apps/self-hosted`，扁平化后不可用；CI 走的 `acdev build` 是直接在仓库根跑 `nuxt build`，与本地产物等价。

### 跑不起来先查这几条

| 症状 | 大概率原因 | 怎么修 |
|---|---|---|
| 页面 500 / 数据库连接失败 | SQLite 驱动没换成 `bun:sqlite` | 检查 drizzle 适配器是否指向 `bun:sqlite` |
| **重启后报 `table photos already exists`** | 迁移幂等判定读不到已执行记录，把迁移全量重跑 | 保持 `packages/database/src/connection.ts` 里的 `columnValue()`（`bun:sqlite` 的 `get()` 返回数组而不是对象），不要改回 `.timestamp` 直取 |
| 上传成功但任务失败，日志卡在 `Extracting EXIF data using exiftool...` 后超时 | 产物里缺 exiftool 二进制 | 确认 `.output/server/node_modules/exiftool-vendored.*/bin/` 非空；Linux 分支还要求系统有 `perl` |
| 上传后一直「处理中」 | sharp 原生模块缺 Linux 预编译件 | 确认 `sharp` 的 linux-x64 二进制随包 |
| 刷新后照片丢失 | 照片写进了宿主机临时目录 | 存储路径改回应用数据目录 |
| 地图空白 | 底图需要联网 | 属预期行为；验收按官方兜底只验「照片位置标记」 |

---

## 二、核心功能逐项验证（官方清单 4 条，全部通过才算迁移成功）

> 测试素材准备：请用**手机原图**（带 EXIF，最好带 GPS）。聊天软件转存过的图片常被抹掉 EXIF，不要用它做测试。

| # | 核心功能 | 操作路径 | 通过标准 |
|---|---|---|---|
| 1 | 创建管理员并登录后台 | 首次打开 → 设置向导 → 填邮箱/密码 → 完成 | 向导结束后自动进入 `/dashboard`，左上角显示管理员账号；登出后可用同一账号重新登录 |
| 2 | 上传照片，生成缩略图并显示 EXIF | `/dashboard` → 上传 → 选一张带 EXIF 的 JPG → 等任务队列完成 | 列表出现缩略图（不是原图拉伸）；点开详情能看到拍摄时间、相机型号、尺寸；任务队列无报错 |
| 3 | 按时间浏览 | 首页/相册页切到「时间」视图 | 照片按拍摄日期分组（如 2026-12-03），组内按时间排序；点击年份/月份可跳转 |
| 4 | 新建相册并加入照片 | `/dashboard` → 相册 → 新建 → 命名 → 勾选照片 → 保存 | 相册列表出现新相册；点进去能看到刚加的照片；返回总览时原照片仍在（不是被移动丢失） |

**失败判定**：任何一条在干净环境里做不到 = 迁移分 0，且所有加分项一并作废。请先按上表完整跑一遍，再动下面的加分项。

---

## 三、迁移方案（改动清单）

| 原实现 | 目标形态 | 说明 |
|---|---|---|
| Node.js 22 + pnpm 10.34.6 + Nuxt | Bun 运行 Nuxt 产物 | 赛事要求：后端入口由 Bun 运行 |
| drizzle + better-sqlite3 | `bun:sqlite` 适配器 | 官方迁移要点指定的驱动替换 |
| sharp（N-API 原生模块） | 带 Linux 预编译二进制 | 避免验收机现场编译 |
| `./data/storage` | 应用数据目录 | 遵守「照片存应用数据目录」 |
| MapLibre 底图 | 保留；离线只验位置标记 | 官方明确给出的网络兜底路径 |
| `apps/self-hosted/` 子目录 | 扁平化到仓库根 | acdev 只在仓库根执行 `nuxt build`，而服务端代码用 `~~/server/...`（以 rootDir 为基准）；保留子目录会导致别名解析失败 |
| exiftool 走系统安装 | 二进制随产物分发 | 上游 Docker 用 `apk add exiftool` + `EXIFTOOL_PATH`，但 Dopame OS 环境不保证有 exiftool。改为把平台二进制包复制进产物 |

### 3.1 迁移中实际踩到并修复的问题

这几处不是配置调整，是换运行时后必然暴露的行为差异，都已在本机实测修复：

| 问题 | 根因 | 修法 |
|---|---|---|
| **重启后 `table photos already exists` 崩溃** | drizzle 的 `db.get()` 在 better-sqlite3 下按字段名返回对象，`bun:sqlite` 下返回**列位置数组**。迁移判定读 `row.timestamp` 得到 `undefined` → 误判成「一条迁移都没跑过」→ 从头重跑建表 | `packages/database/src/connection.ts` 加 `columnValue()`，两种形态都兼容。空库首启正常、一重启就崩，属于必须修的死锁级问题 |
| **`Cannot find package 'uncrypto'`** | h3 是外部模块，它内部的 `import 'uncrypto'` 不经过打包器，`nitro.externals.inline` 管不到。Nitro 的文件追踪按 `node` 条件只复制了 `crypto.node.mjs`，Bun 却按 exports 里的 `bun` 条件去找 `crypto.web.mjs` | 构建后把 `uncrypto` 整包补进产物 |
| **EXIF 阶段卡 15 秒超时、任务失败** | `exiftool-vendored` 把真正的二进制放在 **optionalDependencies**（`.exe` / `.pl`），Nitro 的动态 `require` 追踪不到，产物里 `bin/` 是空的，运行时转去联网下载 | 显式声明两个平台包为依赖，构建后按平台整包复制进产物；`.pl` 分支需系统有 perl |
| Windows 构建 `EPERM: symlink` | Bun 的 `node_modules` 用符号链接，`fs.cp` 默认尝试建链接，Windows 无权限 | 复制时加 `dereference: true`（CI 为 Linux，本机问题不影响产物） |

> 这些坑的共同点是：**bun 的依赖解析条件与 Nitro 的追踪条件不一致**。只把 `NITRO_PRESET` 设成 `node-server` 并不够，产物里的 `node_modules` 必须能被 Bun 按它自己的条件解析到。

---

## 四、加分项（验收时逐项核验）

### 4.1 总管能操作（+10）

总管 AI 只读页面语义（元素的角色和名字），不按像素坐标。**验收标准（迁移完成后逐条核对）：**

- [ ] 所有按钮使用原生 `<button>`，图标按钮补 `aria-label`（如「上传照片」「新建相册」「删除相册」）。
- [ ] 输入框有关联 `<label>`；下拉框使用原生 `<select>`。
- [ ] 任务状态写成文字：「处理中 / 已完成 / 失败（可重试）」，不只靠颜色或图标表达。
- [ ] 对话框有可读标题，以及可识别的「确认 / 取消」按钮。
- [ ] 列表项使用语义化标签，不用 `div` 模拟按钮。

### 4.2 总管能调用（+15）

> 待补：声明格式随 acdev 下一个发布版提供，发布后才开始验收。先列出计划声明的 4 个功能，拿到格式后直接填入。

| 功能名 | 用途 | 参数 | 覆盖哪条核心功能 |
|---|---|---|---|
| `create_admin` | 创建管理员并登录 | email, password | 1 |
| `upload_photo` | 上传照片并等待处理完成 | filePath | 2 |
| `list_photos_by_date` | 按时间返回照片列表 | startDate, endDate | 3 |
| `create_album_with_photos` | 新建相册并加入指定照片 | name, photoIds | 4 |

### 4.3 新功能（每个 +5，最多 +20）

> 规则原文：**在 README 写明每个的用途和验证方法**，要能用、有用；只改样式、改文案不算。

| 新功能 | 用途 | 怎么验证 |
|---|---|---|
| （待填 1） | | |
| （待填 2） | | |
| （待填 3） | | |
| （待填 4） | | |

候选方向（只挑真正做得出来的，别硬凑）：按 EXIF 相机型号筛选 / 重复照片检测 / 相册导出 ZIP / 照片星级批注。

---

## 五、已知限制

- 地图底图需要联网；离线环境按官方规则只验「照片位置标记」。
- 反向地理编码（把 GPS 坐标转成城市名）需要访问 `nominatim.openstreetmap.org`。离线时这一步失败，但**不影响照片入库、缩略图与 GPS 经纬度**，只是 `city` / `locationName` 为空。
- Linux 下 exiftool 使用 `exiftool-vendored.pl`，该分支依赖系统提供 `perl`。若目标环境没有 perl，EXIF 读取会失败；此时可在 PATH 中放入系统 exiftool 作为兜底（上游 Docker 即用 `apk add exiftool` 的方式）。
- Live Photo 需要图片与 MOV 同名配对，非核心验收项。
- 本迁移版规划仅启用本地存储；S3 / OpenList 未接入（不影响核心功能）。

## 六、许可证与署名

原项目 ChronoFrame © HoshinoSuzumi，采用 **AGPL-3.0-only**。本迁移版保留原 `LICENSE`、`LICENSING.md` 与版权声明；`packages/contracts`、`packages/webgl-image` 仍为 MIT。对外分发或商用前请自行确认 AGPL 义务。

# 唱片墙 / Album Wall（v2.0 · PostgreSQL 16/17 原生 SQL 版）

《数据库系统原理》课程大作业：**个人唱片收藏与唱片墙数据库应用系统**。

系统以 **PostgreSQL 16/17（原生 SQL，严格禁用 ORM）** 为核心关系数据库（`album_wall` schema），围绕 **6 个独立业务实体、5 张多对多联系表（共 11 张业务表）与 1 张技术审计表** 构建，严格满足 3NF 规范化并完全对齐第一次进度检查设计报告；同时完整保留并增强了原版的多源公开音乐检索（MusicBrainz + Apple Music）、多源封面缓存（Cover Art Archive / Apple / 网易云音乐）、动态倾斜滚动 Canvas 唱片墙及 PNG 截图导出能力。

---

## 一、数据库设计概览（符合大作业全部硬性要求）

- **6 个独立业务实体（符合 6–8 个实体硬性要求）**：
  1. `app_user`（用户）：多用户注册、`scrypt` 加盐密码哈希登录、HttpOnly 会话鉴权、用户名/密码修改与级联注销（`ON DELETE CASCADE`）与严格数据隔离
  2. `artist`（艺人）：主名称、本地化名称、排序名称、国家及来源去重标识
  3. `album`（逻辑专辑）：不区分地区版/重制版，支持 `album / ep / single / compilation / other`
  4. `record_label`（唱片公司）：厂牌名称、国家、网站及来源标识
  5. `song`（歌曲作品）：标题、作曲/作词署名、语言，仅保存真正的作品 `work` ID（绝不混用 `recording` ID）
  6. `album_list`（专题清单）：归属于用户（1:N），具有独立生命周期，允许为空、允许加入本地未收藏专辑
- **5 张 M:N 联系表（与 6 张实体表共构成 11 张业务表）**：
  - `album_artist`（`PK(album_id, artist_id, role)`，支持同艺人多角色）
  - `album_label`（`PK(album_id, label_id, label_role)`，支持发行/制作多角色）
  - `album_song`（`PK(album_id, disc_no, track_no)`，支持同作品在多曲序重复收录且各自维护时长）
  - `collection_record`（`PK(user_id, album_id)`，支持 `wish / listened`、0–10 分 0.5 步进、`CHECK` 约束保证想听不可评分且无听过时间）
  - `album_list_item`（`PK(list_id, album_id)` + `UNIQUE(list_id, display_order) DEFERRABLE INITIALLY IMMEDIATE`）
- **1 张技术审计表**：`collection_history`（使用 PostgreSQL 原生 `JSONB` 保存不可变变更快照，故意不设外键以保留删除后的历史；不计入独立业务实体数）
- **外模式视图（3 个）**：`v_album_catalog`、`v_user_collection_wall`、`v_user_stats`（原生使用 `string_agg` 与 `COUNT(*) FILTER (WHERE ...)`）
- **物理索引**：12 个显式二级 B-Tree 索引 + 自动启用 `pg_trgm` GIN 子串模糊检索索引（加速 `ILIKE '%关键词%'`）
- **触发器（8 个触发器 / 3 个触发器函数）**：
  - 跨 6 张实体表复用的 `touch_updated_at()`
  - `maintain_collection_state()` 自动补齐 `listened_at` 与 `updated_at`
  - `audit_collection()` 基于 `(to_jsonb(OLD) - 'updated_at') IS DISTINCT FROM (to_jsonb(NEW) - 'updated_at')` 写入无冗余 `JSONB` 审计快照
- **存储过程（3 个）与辅助函数（2 个）**：
  - `set_collection`：显式 `ON CONFLICT (user_id, album_id) DO UPDATE`，强校验想听/听过与 0–10（0.5 步进）评分一致性
  - `add_album_to_list`：行锁校验清单所有权并追加专辑至末尾
  - `swap_list_items`：利用 PostgreSQL `SET CONSTRAINTS album_list_item_order_unique DEFERRED` 在单条 `UPDATE` 中原子交换清单内两项顺序
  - `fn_user_avg_rating`、`fn_album_duration_sec`
- **事务性 DDL 与多表事务**：所有建表与过程脚本包裹在 `BEGIN ... COMMIT` 中；外部专辑导入在单事务内原子写入 6+ 张表，失败整体回滚

所有原生 SQL 脚本位于 [`sql/`](sql/README.md)：
- `sql/01_schema.sql`：创建 `album_wall` schema、12 张表、外键/唯一/DEFERRABLE/CHECK 约束、12 个 B-Tree 索引、可选 `pg_trgm` GIN 索引与 3 个视图
- `sql/02_routines.sql`：3 个触发器函数（8 个触发器）、3 个存储过程、2 个存储函数
- `sql/03_seed.sql`：3 名演示用户（`demo_zhou` / `demo_sun` / `demo_zeng`，密码均为 `albumwall`）与覆盖全部约束特性的演示数据，自动同步 identity 序列
- `sql/04_queries.sql`：组合查询、CTE 去重艺人排行、曲目查询、清单查询、事务演示与 `EXPLAIN (ANALYZE, BUFFERS)` 索引执行计划验证
- `sql/05_check.sql`：覆盖 T00–T11 的自动化约束（含国家代码 `CHECK`）、触发器、`DEFERRABLE` 换序、`JSONB` 审计、用户删除级联与子事务回滚断言脚本

---

## 二、快速启动（本地 PostgreSQL 16/17 + Node.js）

需要 Node.js **22.12+** 与 **PostgreSQL 16 或 17**（本机实测版本：PostgreSQL 17.12）。

### 1. 安装依赖

```powershell
npm.cmd install --omit=dev
```

### 2. 配置 `.env`

在项目根目录创建 `.env`（参考 `.env.example`，`.env` 已被 `.gitignore` 忽略，不会提交到 Git）：

```env
PORT=3000
HOST=127.0.0.1
MUSICBRAINZ_USER_AGENT=AlbumWall/2.0.0 (contact@example.com)

PGHOST=127.0.0.1
PGPORT=5432
PGUSER=postgres
PGPASSWORD=你的postgres密码
PGDATABASE=album_wall
PGSCHEMA=album_wall

SESSION_SECRET=album-wall-dev-session-secret-change-me
```

### 3. 自动建库、建表、导入种子与自检

```powershell
npm.cmd run db:init    # 自动创建 album_wall 库并执行 sql/01_schema.sql + sql/02_routines.sql
npm.cmd run db:seed    # 执行 sql/03_seed.sql（演示用户密码：albumwall）
npm.cmd run db:check   # 执行 sql/05_check.sql（看到 ALL CHECKS PASSED 即通过）
```

可选命令：
- `npm.cmd run db:queries`：执行 `sql/04_queries.sql` 打印典型 SQL 查询结果表
- `npm.cmd run db:explain`：执行 4 组 `EXPLAIN (ANALYZE, BUFFERS)` 验证物理索引与执行计划
- `npm.cmd run db:dump`：调用 `pg_dump` 一键导出可提交的完整数据库备份文件 `sql/album_wall_dump.sql`
- `npm.cmd run db:import-backup`：将 `backups/album-wall.json` 的 170 张真实唱片原子导入 `demo_zhou` 账号（也可登录后在页面右上角“数据库与备份”弹窗一键导入）

### 4. 启动应用并打开浏览器

- **方式 A（推荐，一键启动）**：直接双击项目根目录的 **`start-app.cmd`**，会自动读取 `.env` 启动后端并在监听就绪后用默认浏览器打开 `http://127.0.0.1:3000`（关闭弹出的命令行窗口即停止服务）。
- **方式 B（命令行启动）**：

```powershell
npm.cmd run server
```

浏览器访问 `http://127.0.0.1:3000`，使用 `demo_zhou` / `demo_sun` / `demo_zeng`（密码 `albumwall`）或注册新账号体验完整功能。

---

## 三、自动化测试

运行全部单元测试与 **真实 PostgreSQL 17 端到端集成测试**（自动使用本机 `initdb` / `pg_ctl` 拉起隔离的临时 PostgreSQL 实例，顺序执行全部 5 个 SQL 文件并测试全部 REST API、触发器、`DEFERRABLE` 换序、外键 `RESTRICT/CASCADE`、事务回滚、用户隔离与 170 条备份导入，测完自动清理）：

```powershell
npm.cmd test
```

---

## 四、主要目录与模块

- `sql/`：全部 PostgreSQL 16/17 原生 SQL 定义、触发器、存储过程、辅助函数、种子数据、查询示范与约束断言脚本
- `server/db.mjs`：`pg.Pool` 连接池、事务封装、自动建库、SQL 脚本执行器与 PostgreSQL SQLSTATE 语义错误映射（零 ORM）
- `server/auth.mjs`：`scrypt` 密码哈希与 HMAC-SHA256 会话鉴权（`app_user`）
- `server/repository.mjs`：6 个实体与 5 张联系表的 100% 原生 SQL 数据访问层、多表事务导入与 `FILTER`/CTE 统计排行
- `server/app.mjs`：原生 `node:http` REST API 与静态资源服务
- `server/musicbrainz.mjs` / `apple.mjs` / `catalog.mjs` / `covers.mjs`：外部检索、代表发行版曲目与厂牌详情抓取、多源封面代理与磁盘缓存
- `public/index.html` / `app.js` / `api.js` / `wall.js` / `styles.css`：前端完整交互界面与 Canvas 唱片墙
- `scripts/db-cli.mjs`：数据库命令行初始化、种子、查询与自检工具
- `tests/pg-integration.test.mjs`：真实 PostgreSQL 17 全链路自动化集成测试

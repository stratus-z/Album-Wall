# 唱片墙 / Album Wall（v2.0 · MySQL 8.4 原生 SQL 版）

《数据库系统原理》课程大作业：**个人唱片收藏与唱片墙数据库应用系统**。

系统以 **MySQL 8.4（InnoDB + 原生 SQL，严格禁用 ORM）** 为核心关系数据库，围绕 **6 个独立业务实体、5 张多对多联系表（共 11 张业务表）与 1 张技术审计表** 构建，完整满足 3NF 规范化，同时保留并增强了原版的多源公开音乐检索（MusicBrainz + Apple Music）、多源封面缓存（Cover Art Archive / Apple / 网易云音乐）、动态倾斜滚动 Canvas 唱片墙及 PNG 截图导出能力。

---

## 一、数据库设计概览（符合大作业全部硬性要求）

- **6 个独立业务实体（符合 6–8 个实体硬性要求）**：
  1. `app_user`（用户）：多用户注册、scrypt 加盐密码哈希登录、HttpOnly 会话鉴权与数据隔离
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
  - `album_list_item`（`PK(list_id, album_id)` + `UQ(list_id, display_order)`）
- **1 张技术审计表**：`collection_history`（由触发器自动写入 `INSERT / UPDATE / DELETE` JSON 快照，故意不设外键以保留删除后的历史；不计入独立业务实体数）
- **外模式视图（3 个）**：`v_album_catalog`、`v_user_collection_wall`、`v_user_stats`
- **物理索引（12 个显式二级 B-Tree 索引）**：覆盖艺人/厂牌/歌曲反查、年份筛选、用户状态评分筛选与审计时间检索
- **触发器（5 个）**：`trg_collection_bi` / `trg_collection_bu` 自动补齐 `listened_at` 与 `updated_at`；`trg_collection_ai` / `trg_collection_au` / `trg_collection_ad` 自动写入 `collection_history` 不可变审计快照
- **存储过程（3 个）与辅助函数（2 个）**：
  - `sp_set_collection`：统一收藏新增/更新入口，强校验想听/听过与评分一致性
  - `sp_add_album_to_list`：校验清单所有权并原子追加专辑至末尾
  - `sp_swap_list_items`：在事务内利用临时正整数槽位原子交换清单内两项 `display_order`，规避唯一键中间态冲突
  - `fn_user_avg_rating`、`fn_album_duration_sec`
- **多表事务**：外部专辑导入（拉取代表发行版的曲目与唱片公司后单事务落库 6+ 张表，失败整体回滚）、内置 170 张唱片备份导入事务、专题清单顺序交换事务

所有原生 SQL 脚本位于 [`sql/`](sql/README.md)：
- `sql/01_schema.sql`：建库、12 张表、外键/唯一/CHECK 约束、12 个索引、3 个视图
- `sql/02_routines.sql`：5 个触发器、3 个存储过程、2 个存储函数
- `sql/03_seed.sql`：3 名演示用户（`demo_zhou` / `demo_sun` / `demo_zeng`，密码均为 `albumwall`）与覆盖全部约束特性的演示数据
- `sql/04_queries.sql`：组合查询、CTE 去重艺人排行、曲目查询、清单查询与事务演示
- `sql/05_check.sql`：覆盖 T00–T10 的自动化数据库约束、触发器、存储过程与事务回滚断言检查脚本

---

## 二、快速启动（本地 MySQL 8.4 + Node.js）

需要 Node.js **22.12+** 与 **MySQL 8.4**。

### 1. 安装依赖

```bash
npm install --omit=dev
```

### 2. 配置数据库连接

复制 `.env.example` 为 `.env` 并填写你的 MySQL 8.4 连接信息（默认 `127.0.0.1:3306`，用户 `root`，库名 `album_wall`）。

> 若本机尚未启动 MySQL Windows 服务，也可在独立终端运行项目自带的便携启动脚本（自动调用本机 `mysqld.exe` 并在 `.mysql-data/` 初始化并建库导入种子数据）：
> ```bash
> npm run db:local
> ```

### 3. 初始化数据库、导入种子并运行自检

```bash
npm run db:init    # 执行 sql/01_schema.sql + sql/02_routines.sql
npm run db:seed    # 执行 sql/03_seed.sql（演示用户密码：albumwall）
npm run db:check   # 执行 sql/05_check.sql（断言验证全部约束、触发器、过程与回滚）
```

可选：一键将仓库内 `backups/album-wall.json` 的 170 张真实唱片规范化导入 `demo_zhou` 账号（也可登录后在页面右上角“数据库与备份”弹窗中点击导入）：

```bash
npm run db:import-backup
```

### 4. 启动应用并打开浏览器

```bash
npm run server
```

访问 `http://127.0.0.1:3000`：
- 点击右上角 **“未登录 · 登录”**，可一键填入演示账号 `demo_zhou` / `demo_sun` / `demo_zeng`（密码 `albumwall`）或注册新账号，直观体验多用户隔离。
- 左侧导航覆盖：**聆听空间**、**我的唱片墙**、**发现与导入（外部检索事务导入 + 共享本地曲库）**、**听过的**、**想听清单**、**专题清单（E6 含顺序原子交换）**、**资料库管理（E2–E5 完整 CRUD 与外键 RESTRICT 演示）**、**排行与审计（CTE 排行 + 触发器审计日志）**、**范围筛选**、**墙面展示（倾斜滚动 Canvas + 全屏 + PNG 导出）**。

---

## 三、自动化测试

运行全部单元测试与 **真实 MySQL 8.4 端到端集成测试**（自动拉起隔离的临时 `mysqld.exe` 实例，顺序执行全部 5 个 SQL 文件并测试所有 REST API、触发器、存储过程、外键 RESTRICT/CASCADE、事务回滚、用户隔离及 170 条备份导入，测完自动清理）：

```bash
npm test
```

---

## 四、主要目录与模块

- `sql/`：全部 MySQL 8.4 原生 SQL 定义、触发器、存储过程、辅助函数、种子数据、查询示范与约束断言脚本
- `server/db.mjs`：`mysql2/promise` 连接池、事务封装、SQL 脚本执行器与 MySQL 错误码语义映射（零 ORM）
- `server/auth.mjs`：`scrypt` 密码哈希与 HMAC-SHA256 会话鉴权（`app_user`）
- `server/repository.mjs`：6 个实体与 5 张联系表的 100% 原生 SQL 数据访问层、多表事务导入与统计排行
- `server/app.mjs`：原生 `node:http` REST API 与静态资源服务
- `server/musicbrainz.mjs` / `apple.mjs` / `catalog.mjs` / `covers.mjs`：外部检索、代表版本曲目与厂牌详情抓取、多源封面代理与磁盘缓存
- `public/index.html` / `app.js` / `api.js` / `wall.js` / `styles.css`：前端完整交互界面与 Canvas 唱片墙
- `scripts/db-cli.mjs` / `scripts/local-mysql.mjs`：数据库命令行初始化与本地 MySQL 便携启动器
- `tests/mysql-integration.test.mjs`：真实 MySQL 8.4 全链路自动化集成测试

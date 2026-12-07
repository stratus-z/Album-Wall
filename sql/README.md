# Album Wall PostgreSQL 16/17 原生 SQL 脚本说明

本目录包含 Album Wall 数据库系统的全部 **PostgreSQL 16/17 原生 SQL** 定义、触发器、存储过程、辅助函数、种子数据、典型查询与约束自检脚本（严格遵守大作业禁用 ORM 的要求，与第一次进度检查设计报告保持一致）。

## 实体与表结构（`album_wall` schema：6 个独立实体，11 张业务表，1 张技术审计表）

- **6 张实体表**：`app_user`、`artist`、`album`、`record_label`、`song`、`album_list`
- **5 张 M:N 联系表**：`album_artist`、`album_label`、`album_song`、`collection_record`、`album_list_item`
- **1 张技术审计表**：`collection_history`（`JSONB` 不可变快照，由触发器自动维护，不计入独立业务实体数）
- **3 个外模式视图**：`v_album_catalog`、`v_user_collection_wall`、`v_user_stats`（使用 `string_agg` 与 `FILTER (WHERE ...)`）
- **PostgreSQL 核心原生特性亮点**：
  - 事务性 DDL（`BEGIN ... COMMIT` 原子建表与回滚）
  - `UNIQUE (list_id, display_order) DEFERRABLE INITIALLY IMMEDIATE` 延迟唯一约束（`swap_list_items` 单条 `UPDATE` 原子换序）
  - 跨 6 表复用的 `touch_updated_at()` 触发器函数与基于 `to_jsonb(OLD) - 'updated_at' IS DISTINCT FROM to_jsonb(NEW) - 'updated_at'` 的无冗余审计触发器
  - `pg_trgm` GIN 子串模糊检索索引（自动启用，加速 `ILIKE '%关键词%'`）

## 手工执行顺序（`psql` CLI）

```powershell
chcp 65001
createdb -U postgres album_wall
psql -U postgres -d album_wall -v ON_ERROR_STOP=1 -f sql/01_schema.sql
psql -U postgres -d album_wall -v ON_ERROR_STOP=1 -f sql/02_routines.sql
psql -U postgres -d album_wall -v ON_ERROR_STOP=1 -f sql/03_seed.sql
psql -U postgres -d album_wall -v ON_ERROR_STOP=1 -f sql/04_queries.sql
psql -U postgres -d album_wall -v ON_ERROR_STOP=1 -f sql/05_check.sql
```

或直接通过项目脚本执行（读取 `.env` 中的 PostgreSQL 连接参数；`db:init` 会自动检测并创建 `album_wall` 数据库）：

```powershell
npm.cmd run db:init           # 自动建库并执行 01_schema.sql + 02_routines.sql
npm.cmd run db:seed           # 执行 03_seed.sql（演示用户密码均为 albumwall）
npm.cmd run db:check          # 执行 05_check.sql（验证 T00–T11 全部约束、触发器、过程、级联与回滚）
npm.cmd run db:queries        # 运行 04_queries.sql 并打印结果表
npm.cmd run db:explain        # 运行 4 组 EXPLAIN (ANALYZE, BUFFERS) 输出物理索引执行计划
npm.cmd run db:dump           # 调用 pg_dump 导出完整数据库文件 sql/album_wall_dump.sql
npm.cmd run db:import-backup  # 将 backups/album-wall.json 中的 170 条真实唱片原子导入 demo_zhou
```

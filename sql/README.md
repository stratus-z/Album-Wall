# Album Wall MySQL 8.4 原生 SQL 脚本说明

本目录包含 Album Wall 数据库系统的全部原生 SQL 定义、触发器、存储过程、辅助函数、种子数据、典型查询与约束自检脚本（严格遵守大作业禁用 ORM 的要求）。

## 实体与表结构（6 个独立实体，11 张业务表，1 张技术审计表）

- **6 张实体表**：`app_user`、`artist`、`album`、`record_label`、`song`、`album_list`
- **5 张 M:N 联系表**：`album_artist`、`album_label`、`album_song`、`collection_record`、`album_list_item`
- **1 张技术审计表**：`collection_history`（由触发器自动记录 INSERT/UPDATE/DELETE JSON 快照，不计入独立业务实体数）
- **3 个外模式视图**：`v_album_catalog`、`v_user_collection_wall`、`v_user_stats`

## 手工执行顺序（MySQL 8.4 CLI）

```powershell
mysql -u root -p < sql/01_schema.sql
mysql -u root -p < sql/02_routines.sql
mysql -u root -p < sql/03_seed.sql
mysql -u root -p < sql/04_queries.sql
mysql -u root -p < sql/05_check.sql
```

或直接通过项目脚本执行（读取 `.env` 中的 MySQL 连接参数）：

```powershell
npm run db:init     # 执行 01_schema.sql + 02_routines.sql
npm run db:seed     # 执行 03_seed.sql（演示用户密码均为 albumwall）
npm run db:check    # 执行 05_check.sql（验证全部约束、触发器、过程与回滚）
npm run db:import-backup  # 将 backups/album-wall.json 中的 170 条真实唱片收藏原子导入 demo_zhou 账号
```

-- ============================================================================
-- Album Wall 数据库逻辑模式与物理设计（MySQL 8.4 原生 SQL，严格 3NF，零 ORM）
-- 实体口径：6 个独立业务实体 + 5 张 M:N 联系表（共 11 张业务表）+ 1 张技术审计表
-- 执行顺序：01_schema.sql -> 02_routines.sql -> 03_seed.sql -> 04_queries.sql / 05_check.sql
-- ============================================================================

CREATE DATABASE IF NOT EXISTS album_wall
  DEFAULT CHARACTER SET utf8mb4
  DEFAULT COLLATE utf8mb4_0900_ai_ci;

USE album_wall;

-- ----------------------------------------------------------------------------
-- 一、6 张独立实体基本表（E1 - E6）
-- ----------------------------------------------------------------------------

-- E1: 用户（多用户注册、登录与私有数据隔离）
CREATE TABLE IF NOT EXISTS app_user (
  user_id BIGINT NOT NULL AUTO_INCREMENT,
  username VARCHAR(64) NOT NULL,
  password_hash TEXT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id),
  UNIQUE KEY uq_app_user_username (username),
  CONSTRAINT chk_user_username_nonblank CHECK (TRIM(username) <> ''),
  CONSTRAINT chk_user_password_nonblank CHECK (TRIM(password_hash) <> '')
) ENGINE=InnoDB COMMENT='E1 独立实体：系统用户';

-- E2: 艺人（共享音乐资料；本地化名与排序名为单一属性）
CREATE TABLE IF NOT EXISTS artist (
  artist_id BIGINT NOT NULL AUTO_INCREMENT,
  primary_name VARCHAR(200) NOT NULL,
  local_name VARCHAR(200) NULL,
  sort_name VARCHAR(200) NULL,
  country CHAR(2) NULL,
  external_source VARCHAR(64) NULL,
  external_id VARCHAR(128) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (artist_id),
  UNIQUE KEY uq_artist_external (external_source, external_id),
  CONSTRAINT chk_artist_name_nonblank CHECK (TRIM(primary_name) <> ''),
  CONSTRAINT chk_artist_ext_pair CHECK (
    (external_source IS NULL AND external_id IS NULL)
    OR (external_source IS NOT NULL AND external_id IS NOT NULL
        AND TRIM(external_source) <> '' AND TRIM(external_id) <> '')
  )
) ENGINE=InnoDB COMMENT='E2 独立实体：艺人';

-- E3: 逻辑专辑（不区分地区版/重制版；MusicBrainz 对应 release-group ID）
CREATE TABLE IF NOT EXISTS album (
  album_id BIGINT NOT NULL AUTO_INCREMENT,
  title VARCHAR(300) NOT NULL,
  album_type VARCHAR(32) NOT NULL DEFAULT 'album',
  first_release_year SMALLINT NULL,
  cover_url TEXT NULL,
  description TEXT NULL,
  external_source VARCHAR(64) NULL,
  external_id VARCHAR(128) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (album_id),
  UNIQUE KEY uq_album_external (external_source, external_id),
  CONSTRAINT chk_album_title_nonblank CHECK (TRIM(title) <> ''),
  CONSTRAINT chk_album_type CHECK (album_type IN ('album', 'ep', 'single', 'compilation', 'other')),
  CONSTRAINT chk_album_year CHECK (first_release_year IS NULL OR (first_release_year BETWEEN 1000 AND 2100)),
  CONSTRAINT chk_album_ext_pair CHECK (
    (external_source IS NULL AND external_id IS NULL)
    OR (external_source IS NOT NULL AND external_id IS NOT NULL
        AND TRIM(external_source) <> '' AND TRIM(external_id) <> '')
  )
) ENGINE=InnoDB COMMENT='E3 独立实体：逻辑专辑';

-- E4: 唱片公司 / 厂牌
CREATE TABLE IF NOT EXISTS record_label (
  label_id BIGINT NOT NULL AUTO_INCREMENT,
  name VARCHAR(200) NOT NULL,
  country CHAR(2) NULL,
  website TEXT NULL,
  external_source VARCHAR(64) NULL,
  external_id VARCHAR(128) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (label_id),
  UNIQUE KEY uq_label_external (external_source, external_id),
  CONSTRAINT chk_label_name_nonblank CHECK (TRIM(name) <> ''),
  CONSTRAINT chk_label_ext_pair CHECK (
    (external_source IS NULL AND external_id IS NULL)
    OR (external_source IS NOT NULL AND external_id IS NOT NULL
        AND TRIM(external_source) <> '' AND TRIM(external_id) <> '')
  )
) ENGINE=InnoDB COMMENT='E4 独立实体：唱片公司';

-- E5: 歌曲作品（不存音频文件；external_id 仅用于作品 work ID，不混用 recording ID）
CREATE TABLE IF NOT EXISTS song (
  song_id BIGINT NOT NULL AUTO_INCREMENT,
  title VARCHAR(300) NOT NULL,
  composer TEXT NULL,
  lyricist TEXT NULL,
  language VARCHAR(32) NULL,
  external_source VARCHAR(64) NULL,
  external_id VARCHAR(128) NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (song_id),
  UNIQUE KEY uq_song_external (external_source, external_id),
  CONSTRAINT chk_song_title_nonblank CHECK (TRIM(title) <> ''),
  CONSTRAINT chk_song_ext_pair CHECK (
    (external_source IS NULL AND external_id IS NULL)
    OR (external_source IS NOT NULL AND external_id IS NOT NULL
        AND TRIM(external_source) <> '' AND TRIM(external_id) <> '')
  )
) ENGINE=InnoDB COMMENT='E5 独立实体：歌曲作品';

-- E6: 专题清单（用户 1:N 清单；具有独立生命周期，可为空）
CREATE TABLE IF NOT EXISTS album_list (
  list_id BIGINT NOT NULL AUTO_INCREMENT,
  user_id BIGINT NOT NULL,
  name VARCHAR(100) NOT NULL,
  description TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (list_id),
  UNIQUE KEY uq_list_user_name (user_id, name),
  CONSTRAINT fk_list_user FOREIGN KEY (user_id) REFERENCES app_user(user_id) ON DELETE CASCADE,
  CONSTRAINT chk_list_name_nonblank CHECK (TRIM(name) <> '')
) ENGINE=InnoDB COMMENT='E6 独立实体：用户专题清单';

-- ----------------------------------------------------------------------------
-- 二、5 张多对多联系表（与 6 张实体表共构成 11 张业务表）
-- ----------------------------------------------------------------------------

-- 联系 1: 艺人 M:N 专辑（允许同艺人在同专辑承担多个角色）
CREATE TABLE IF NOT EXISTS album_artist (
  album_id BIGINT NOT NULL,
  artist_id BIGINT NOT NULL,
  role VARCHAR(40) NOT NULL DEFAULT 'primary',
  PRIMARY KEY (album_id, artist_id, role),
  CONSTRAINT fk_aa_album FOREIGN KEY (album_id) REFERENCES album(album_id) ON DELETE CASCADE,
  CONSTRAINT fk_aa_artist FOREIGN KEY (artist_id) REFERENCES artist(artist_id) ON DELETE RESTRICT,
  CONSTRAINT chk_aa_role_nonblank CHECK (TRIM(role) <> '')
) ENGINE=InnoDB COMMENT='联系表：艺人参与专辑';

-- 联系 2: 唱片公司 M:N 专辑（允许同厂牌承担发行/制作等多角色）
CREATE TABLE IF NOT EXISTS album_label (
  album_id BIGINT NOT NULL,
  label_id BIGINT NOT NULL,
  label_role VARCHAR(40) NOT NULL DEFAULT 'release',
  PRIMARY KEY (album_id, label_id, label_role),
  CONSTRAINT fk_al_album FOREIGN KEY (album_id) REFERENCES album(album_id) ON DELETE CASCADE,
  CONSTRAINT fk_al_label FOREIGN KEY (label_id) REFERENCES record_label(label_id) ON DELETE RESTRICT,
  CONSTRAINT chk_al_role_nonblank CHECK (TRIM(label_role) <> '')
) ENGINE=InnoDB COMMENT='联系表：唱片公司发行或制作专辑';

-- 联系 3: 专辑 M:N 歌曲（按碟号与曲序唯一确定收录位置，允许同歌曲重复收录）
CREATE TABLE IF NOT EXISTS album_song (
  album_id BIGINT NOT NULL,
  song_id BIGINT NOT NULL,
  disc_no SMALLINT NOT NULL DEFAULT 1,
  track_no SMALLINT NOT NULL,
  duration_sec INT NULL,
  PRIMARY KEY (album_id, disc_no, track_no),
  CONSTRAINT fk_as_album FOREIGN KEY (album_id) REFERENCES album(album_id) ON DELETE CASCADE,
  CONSTRAINT fk_as_song FOREIGN KEY (song_id) REFERENCES song(song_id) ON DELETE RESTRICT,
  CONSTRAINT chk_as_disc_pos CHECK (disc_no > 0),
  CONSTRAINT chk_as_track_pos CHECK (track_no > 0),
  CONSTRAINT chk_as_duration_nonneg CHECK (duration_sec IS NULL OR duration_sec >= 0)
) ENGINE=InnoDB COMMENT='联系表：专辑收录曲目与时长';

-- 联系 4: 用户 M:N 专辑（个人收藏记录；0–10 分 0.5 步进，想听状态禁评且无听过时间）
CREATE TABLE IF NOT EXISTS collection_record (
  user_id BIGINT NOT NULL,
  album_id BIGINT NOT NULL,
  status VARCHAR(16) NOT NULL,
  rating DECIMAL(3,1) NULL,
  review TEXT NULL,
  added_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  listened_at DATETIME NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, album_id),
  CONSTRAINT fk_cr_user FOREIGN KEY (user_id) REFERENCES app_user(user_id) ON DELETE CASCADE,
  CONSTRAINT fk_cr_album FOREIGN KEY (album_id) REFERENCES album(album_id) ON DELETE RESTRICT,
  CONSTRAINT chk_cr_status CHECK (status IN ('wish', 'listened')),
  CONSTRAINT chk_cr_rating_range CHECK (
    rating IS NULL OR (rating >= 0.0 AND rating <= 10.0 AND MOD(rating * 10, 5) = 0)
  ),
  CONSTRAINT chk_cr_status_consistency CHECK (
    (status = 'wish' AND rating IS NULL AND listened_at IS NULL)
    OR (status = 'listened' AND listened_at IS NOT NULL)
  )
) ENGINE=InnoDB COMMENT='联系表：用户个人唱片收藏记录';

-- 联系 5: 专题清单 M:N 专辑（可含本地未收藏专辑；同清单内顺序唯一）
CREATE TABLE IF NOT EXISTS album_list_item (
  list_id BIGINT NOT NULL,
  album_id BIGINT NOT NULL,
  display_order INT NOT NULL,
  added_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (list_id, album_id),
  UNIQUE KEY uq_list_item_order (list_id, display_order),
  CONSTRAINT fk_ali_list FOREIGN KEY (list_id) REFERENCES album_list(list_id) ON DELETE CASCADE,
  CONSTRAINT fk_ali_album FOREIGN KEY (album_id) REFERENCES album(album_id) ON DELETE RESTRICT,
  CONSTRAINT chk_ali_order_pos CHECK (display_order > 0)
) ENGINE=InnoDB COMMENT='联系表：专题清单包含专辑';

-- ----------------------------------------------------------------------------
-- 三、技术审计表（由触发器自动维护，不计入独立业务实体数）
-- ----------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS collection_history (
  history_id BIGINT NOT NULL AUTO_INCREMENT,
  user_id BIGINT NOT NULL,
  album_id BIGINT NOT NULL,
  operation VARCHAR(6) NOT NULL,
  old_data JSON NULL,
  new_data JSON NULL,
  changed_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (history_id),
  CONSTRAINT chk_ch_operation CHECK (operation IN ('INSERT', 'UPDATE', 'DELETE')),
  CONSTRAINT chk_ch_snapshot CHECK (
    (operation = 'INSERT' AND old_data IS NULL AND new_data IS NOT NULL)
    OR (operation = 'UPDATE' AND old_data IS NOT NULL AND new_data IS NOT NULL)
    OR (operation = 'DELETE' AND old_data IS NOT NULL AND new_data IS NULL)
  )
) ENGINE=InnoDB COMMENT='技术审计表：收藏变更不可变快照（不设外键以便删除后仍保留历史）';

-- ----------------------------------------------------------------------------
-- 四、物理设计：二级 B-Tree 索引（主键/唯一键已由 InnoDB 自动建索引，不重复创建）
-- ----------------------------------------------------------------------------

CREATE INDEX idx_artist_name ON artist(primary_name);
CREATE INDEX idx_album_year ON album(first_release_year);
CREATE INDEX idx_album_type ON album(album_type);
CREATE INDEX idx_label_name ON record_label(name);
CREATE INDEX idx_song_title ON song(title);
CREATE INDEX idx_album_artist_artist ON album_artist(artist_id, album_id);
CREATE INDEX idx_album_label_label ON album_label(label_id, album_id);
CREATE INDEX idx_album_song_song ON album_song(song_id, album_id);
CREATE INDEX idx_collection_album ON collection_record(album_id);
CREATE INDEX idx_collection_user_status_rating ON collection_record(user_id, status, rating);
CREATE INDEX idx_list_item_album ON album_list_item(album_id);
CREATE INDEX idx_history_user_time ON collection_history(user_id, changed_at DESC);

-- ----------------------------------------------------------------------------
-- 五、外模式（子模式视图）：供应用端查询与统计使用，避免 M:N 连接行膨胀
-- ----------------------------------------------------------------------------

CREATE OR REPLACE VIEW v_album_catalog AS
SELECT
  a.album_id,
  a.title,
  a.album_type,
  a.first_release_year,
  a.cover_url,
  a.description,
  a.external_source,
  a.external_id,
  a.created_at,
  a.updated_at,
  (SELECT GROUP_CONCAT(DISTINCT ar.primary_name ORDER BY ar.primary_name SEPARATOR ' / ')
   FROM album_artist aa
   JOIN artist ar ON ar.artist_id = aa.artist_id
   WHERE aa.album_id = a.album_id) AS artist_names,
  (SELECT GROUP_CONCAT(DISTINCT rl.name ORDER BY rl.name SEPARATOR ' / ')
   FROM album_label al
   JOIN record_label rl ON rl.label_id = al.label_id
   WHERE al.album_id = a.album_id) AS label_names,
  (SELECT COUNT(*) FROM album_song x WHERE x.album_id = a.album_id) AS track_count,
  (SELECT COALESCE(SUM(x.duration_sec), 0) FROM album_song x WHERE x.album_id = a.album_id) AS total_duration_sec
FROM album a;

CREATE OR REPLACE VIEW v_user_collection_wall AS
SELECT
  c.user_id,
  c.album_id,
  c.status,
  c.rating,
  c.review,
  c.added_at,
  c.listened_at,
  c.updated_at,
  v.title,
  v.album_type,
  v.first_release_year,
  v.cover_url,
  v.description,
  v.external_source,
  v.external_id,
  v.artist_names,
  v.label_names,
  v.track_count,
  v.total_duration_sec
FROM collection_record c
JOIN v_album_catalog v ON v.album_id = c.album_id;

CREATE OR REPLACE VIEW v_user_stats AS
SELECT
  u.user_id,
  u.username,
  COUNT(c.album_id) AS collection_count,
  SUM(CASE WHEN c.status = 'listened' THEN 1 ELSE 0 END) AS listened_count,
  SUM(CASE WHEN c.status = 'wish' THEN 1 ELSE 0 END) AS wish_count,
  COUNT(c.rating) AS rated_count,
  ROUND(AVG(c.rating), 2) AS average_rating
FROM app_user u
LEFT JOIN collection_record c ON c.user_id = u.user_id
GROUP BY u.user_id, u.username;

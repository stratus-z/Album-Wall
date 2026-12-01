-- ============================================================================
-- Album Wall 演示种子数据（PostgreSQL 16/17 原生 SQL）
-- 执行顺序：01_schema.sql -> 02_routines.sql -> 03_seed.sql
-- 演示账号密码均为 albumwall（scrypt 加盐哈希），可直接在网页端登录测试多用户隔离。
-- ============================================================================

BEGIN;
SET LOCAL search_path = album_wall, public;

-- 3 名演示用户（密码均为 albumwall）
INSERT INTO app_user(user_id, username, password_hash) VALUES
  (1, 'demo_zhou', 'scrypt$7a1b2c3d4e5f60718293a4b5c6d7e8f9$cccea861246271e2d04dc2bcdd0b92fea5a3687bf3138da8597a1b0ea0d36acd'),
  (2, 'demo_sun',  'scrypt$7a1b2c3d4e5f60718293a4b5c6d7e8f9$cccea861246271e2d04dc2bcdd0b92fea5a3687bf3138da8597a1b0ea0d36acd'),
  (3, 'demo_zeng', 'scrypt$7a1b2c3d4e5f60718293a4b5c6d7e8f9$cccea861246271e2d04dc2bcdd0b92fea5a3687bf3138da8597a1b0ea0d36acd')
ON CONFLICT (user_id) DO NOTHING;

-- 4 位艺人
INSERT INTO artist(artist_id, primary_name, local_name, sort_name, country, external_source, external_id) VALUES
  (1, '纸飞机乐队', '纸飞机乐队', 'Zhifeiji Yuedui',   'CN', 'synthetic', 'artist-1'),
  (2, '林间回声',   '林间回声',   'Linjian Huisheng',  'CN', 'synthetic', 'artist-2'),
  (3, '夜航四重奏', '夜航四重奏', 'Yehang Sichongzou', 'CN', 'synthetic', 'artist-3'),
  (4, 'Blue Window', NULL,        'Blue Window',       'GB', 'synthetic', 'artist-4')
ON CONFLICT (artist_id) DO NOTHING;

-- 3 家唱片公司
INSERT INTO record_label(label_id, name, country, website, external_source, external_id) VALUES
  (1, '晴天唱片',       'CN', 'https://sunny-records.example.invalid',  'synthetic', 'label-1'),
  (2, '微光音乐',       'CN', 'https://glimmer-music.example.invalid',  'synthetic', 'label-2'),
  (3, 'Window Records', 'GB', 'https://window-records.example.invalid', 'synthetic', 'label-3')
ON CONFLICT (label_id) DO NOTHING;

-- 6 张逻辑专辑（覆盖 album / ep / single / compilation）
INSERT INTO album(album_id, title, album_type, first_release_year, cover_url, description, external_source, external_id) VALUES
  (1, '城市的清晨', 'album',       2022, NULL, '虚构演示专辑：包含完整曲目与厂牌',               'synthetic', 'album-1'),
  (2, '沿河散步',   'album',       2023, NULL, '虚构演示专辑：室内独立流行风格',                 'synthetic', 'album-2'),
  (3, '远行的信',   'ep',          2024, NULL, '虚构演示 EP：用户 1 标记为想听',                 'synthetic', 'album-3'),
  (4, '午夜蓝调',   'album',       2021, NULL, '虚构演示专辑：听过但暂未评分',                   'synthetic', 'album-4'),
  (5, 'Open Window','single',      2025, NULL, '虚构演示单曲：用于多用户与新增收藏演示',         'synthetic', 'album-5'),
  (6, '回声精选',   'compilation', 2025, NULL, '虚构演示精选集：多艺人多角色、同歌曲多曲序收录', 'synthetic', 'album-6')
ON CONFLICT (album_id) DO NOTHING;

-- 10 首歌曲作品
INSERT INTO song(song_id, title, composer, lyricist, language, external_source, external_id) VALUES
  (1,  '第一班地铁', '纸飞机乐队', '纸飞机乐队', 'zh',           'synthetic-work', 'song-1'),
  (2,  '清晨的风',   '纸飞机乐队', '纸飞机乐队', 'zh',           'synthetic-work', 'song-2'),
  (3,  '河岸',       '林间回声',   '林间回声',   'zh',           'synthetic-work', 'song-3'),
  (4,  '慢慢走',     '林间回声',   '林间回声',   'zh',           'synthetic-work', 'song-4'),
  (5,  '邮票',       '纸飞机乐队', '纸飞机乐队', 'zh',           'synthetic-work', 'song-5'),
  (6,  '夜航',       '夜航四重奏', NULL,         'instrumental', 'synthetic-work', 'song-6'),
  (7,  '灯火',       '夜航四重奏', NULL,         'instrumental', 'synthetic-work', 'song-7'),
  (8,  'Open Window','Blue Window','Blue Window','en',           'synthetic-work', 'song-8'),
  (9,  '回声',       '林间回声',   '林间回声',   'zh',           'synthetic-work', 'song-9'),
  (10, '归途',       '纸飞机乐队', '纸飞机乐队', 'zh',           'synthetic-work', 'song-10')
ON CONFLICT (song_id) DO NOTHING;

-- 艺人参与专辑（专辑 6 演示同一艺人 1 兼任 primary 与 producer 两角色，且与艺人 2 合作）
INSERT INTO album_artist(album_id, artist_id, role) VALUES
  (1, 1, 'primary'),
  (2, 2, 'primary'),
  (3, 1, 'primary'),
  (4, 3, 'primary'),
  (5, 4, 'primary'),
  (6, 1, 'primary'),
  (6, 2, 'primary'),
  (6, 1, 'producer')
ON CONFLICT DO NOTHING;

-- 唱片公司发行专辑（专辑 6 演示多厂牌不同角色）
INSERT INTO album_label(album_id, label_id, label_role) VALUES
  (1, 1, 'release'),
  (2, 2, 'release'),
  (3, 1, 'release'),
  (4, 2, 'release'),
  (5, 3, 'release'),
  (6, 1, 'release'),
  (6, 2, 'production')
ON CONFLICT DO NOTHING;

-- 专辑收录曲目（专辑 6 演示同一歌曲 song_id=2 在曲序 2 和 3 重复收录且时长不同）
INSERT INTO album_song(album_id, song_id, disc_no, track_no, duration_sec) VALUES
  (1, 1, 1, 1, 210),
  (1, 2, 1, 2, 225),
  (2, 3, 1, 1, 240),
  (2, 4, 1, 2, 198),
  (3, 5, 1, 1, 183),
  (4, 6, 1, 1, 312),
  (4, 7, 1, 2, 288),
  (5, 8, 1, 1, 205),
  (6, 9, 1, 1, 219),
  (6, 2, 1, 2, 225),
  (6, 2, 1, 3, 240),
  (6, 10, 1, 4, 230)
ON CONFLICT DO NOTHING;

-- 个人收藏记录（调用存储过程 set_collection，自动触发听过时间补齐与 JSONB 审计快照）
-- 用户 1 共 4 条：听过 3（已评 9.5、8.5，均分 9.00；1 条听过未评分），想听 1
CALL set_collection(1::bigint, 1::bigint, 'listened', 9.5, '通勤时听，清晨氛围很舒服');
CALL set_collection(1::bigint, 2::bigint, 'listened', 8.5, '适合傍晚沿河散步');
CALL set_collection(1::bigint, 3::bigint, 'wish',     NULL, '准备周末听');
CALL set_collection(1::bigint, 4::bigint, 'listened', NULL, '听过一遍，暂未评分');

-- 用户 2 与用户 3 的独立收藏（演示多用户隔离）
CALL set_collection(2::bigint, 1::bigint, 'listened', 8.0, '用户 2 对同一逻辑专辑的独立评价');
CALL set_collection(2::bigint, 5::bigint, 'wish',     NULL, NULL);
CALL set_collection(3::bigint, 2::bigint, 'wish',     NULL, NULL);
CALL set_collection(3::bigint, 6::bigint, 'listened', 7.0, '精选辑整理得不错');

-- 专题清单（list_id=2 演示空清单；list_id=1 包含用户 1 未收藏的本地专辑 6）
INSERT INTO album_list(list_id, user_id, name, description) VALUES
  (1, 1, '通勤',     '日常通勤常听，也可放入本地未收藏的候选专辑'),
  (2, 1, '年度候选', '空清单示例：清单拥有独立生命周期'),
  (3, 2, '我的精选', '第二位用户的私人专题清单')
ON CONFLICT (list_id) DO NOTHING;

INSERT INTO album_list_item(list_id, album_id, display_order) VALUES
  (1, 1, 1),
  (1, 2, 2),
  (1, 6, 3),
  (3, 1, 1),
  (3, 5, 2)
ON CONFLICT (list_id, album_id) DO NOTHING;

-- 显式演示 ID 后同步 identity 序列，确保后续默认 INSERT 不与演示 ID 冲突
SELECT setval(pg_get_serial_sequence('album_wall.app_user', 'user_id'), COALESCE((SELECT MAX(user_id) FROM app_user), 1));
SELECT setval(pg_get_serial_sequence('album_wall.artist', 'artist_id'), COALESCE((SELECT MAX(artist_id) FROM artist), 1));
SELECT setval(pg_get_serial_sequence('album_wall.album', 'album_id'), COALESCE((SELECT MAX(album_id) FROM album), 1));
SELECT setval(pg_get_serial_sequence('album_wall.record_label', 'label_id'), COALESCE((SELECT MAX(label_id) FROM record_label), 1));
SELECT setval(pg_get_serial_sequence('album_wall.song', 'song_id'), COALESCE((SELECT MAX(song_id) FROM song), 1));
SELECT setval(pg_get_serial_sequence('album_wall.album_list', 'list_id'), COALESCE((SELECT MAX(list_id) FROM album_list), 1));

COMMIT;

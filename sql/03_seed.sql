-- ============================================================================
-- Album Wall 演示种子数据（PostgreSQL 16/17 原生 SQL，全部为真实专辑）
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

-- 6 位真实艺人（与内置备份共享 MusicBrainz 外部标识，导入备份时自动复用无重复）
INSERT INTO artist(artist_id, primary_name, local_name, sort_name, country, external_source, external_id) VALUES
  (1, '万能青年旅店', 'Omnipotent Youth Society', 'Omnipotent Youth Society', 'CN', 'musicbrainz', '4cd1ce8c-469e-4ff6-a987-59819b975a85'),
  (2, 'Laufey', '林冰', 'Laufey', 'IS', 'musicbrainz', '21a89505-10a9-4ac0-8388-833bc07b9f86'),
  (3, 'Frank Ocean', 'フランクオーシャン', 'Ocean, Frank', 'US', 'musicbrainz', 'e520459c-dff4-491d-a6e4-c97be35e0044'),
  (4, '宇多田ヒカル', 'Hikaru Utada', 'Utada, Hikaru', 'JP', 'musicbrainz', 'b539e453-c4fe-47e3-8a07-8517eac74429'),
  (5, '窦唯', 'Wei Dou', 'Dou, Wei', 'CN', 'musicbrainz', '57488107-e763-4955-abc2-f279548ffe9a'),
  (6, '大象體操', 'エレファントジム', 'Elephant Gym', 'TW', 'musicbrainz', '9fdc68d1-98ac-463c-a309-181b58c74aed')
ON CONFLICT DO NOTHING;

-- 6 家真实唱片公司
INSERT INTO record_label(label_id, name, country, website, external_source, external_id) VALUES
  (1, '音尚律动', NULL, 'http://www.52om.net/', 'musicbrainz', 'dabc1449-cda1-45af-8f67-c720ff0521aa'),
  (2, 'AWAL Recordings', NULL, NULL, 'musicbrainz', '19bd97af-e452-47b2-ba9a-e6d0605dd068'),
  (3, 'Boys Don’t Cry', NULL, NULL, 'musicbrainz', 'bec12346-21b4-4116-90ba-c222ce431967'),
  (4, 'EASTWORLD', 'JP', NULL, 'musicbrainz', '31af4a29-1d1a-46f4-bf47-a3e8e84dadfb'),
  (5, '滾石唱片', 'TW', 'https://rock.com.tw/', 'musicbrainz', '8792449b-3f29-4a41-8d8d-1edf7f41bb62'),
  (6, 'WORDS Recordings', 'JP', 'https://www.wordsrecordings.com/', 'musicbrainz', '9be03c65-ac63-4216-b08b-59601001bc13')
ON CONFLICT DO NOTHING;

-- 6 张真实逻辑专辑
INSERT INTO album(album_id, title, album_type, first_release_year, cover_url, description, external_source, external_id) VALUES
  (1, '万能青年旅店', 'album', 2010, NULL, '别名：萬能青年旅店', 'musicbrainz', '860dc2de-b1d5-4fc2-b872-f7072316cac1'),
  (2, 'Everything I Know About Love', 'album', 2022, NULL, NULL, 'musicbrainz', '53dab9a8-4fc7-45f9-b667-79da8bb85a71'),
  (3, 'Blonde', 'album', 2016, NULL, '别名：Blond', 'musicbrainz', '0da340a0-6ad7-4fc2-a272-6f94393a7831'),
  (4, 'Distance', 'album', 2001, NULL, NULL, 'musicbrainz', '0f9f92ed-d6fe-3b52-8cdf-262410f6a77a'),
  (5, '黑夢', 'album', 1994, NULL, '别名：Black Dream / 黑梦', 'musicbrainz', '8043919f-01c8-3a48-be8c-ded6b3411399'),
  (6, '夢境', 'album', 2022, NULL, '别名：Dreams', 'musicbrainz', 'e5c00483-80f6-440f-8bdc-ac070010eebf')
ON CONFLICT DO NOTHING;

-- 78 首真实曲目作品
INSERT INTO song(song_id, title, composer, lyricist, language, external_source, external_id) VALUES
  (1, '狗尿馆', NULL, NULL, NULL, NULL, NULL),
  (2, '不万能的喜剧', NULL, NULL, NULL, NULL, NULL),
  (3, '揪心的玩笑与漫长的白日梦', NULL, NULL, NULL, NULL, NULL),
  (4, '大石碎胸口', NULL, NULL, NULL, NULL, NULL),
  (5, '洋鸟消夏录', NULL, NULL, NULL, NULL, NULL),
  (6, '秦皇岛', NULL, NULL, NULL, NULL, NULL),
  (7, '十万嬉皮', NULL, NULL, NULL, NULL, NULL),
  (8, '在这颗行星所有的酒馆', NULL, NULL, NULL, NULL, NULL),
  (9, '杀死那个石家庄人', NULL, NULL, NULL, NULL, NULL),
  (10, 'Fragile', NULL, NULL, NULL, NULL, NULL),
  (11, 'Beautiful Stranger', NULL, NULL, NULL, NULL, NULL),
  (12, 'Valentine', NULL, NULL, NULL, NULL, NULL),
  (13, 'Above the Chinese Restaurant', NULL, NULL, NULL, NULL, NULL),
  (14, 'Dear Soulmate', NULL, NULL, NULL, NULL, NULL),
  (15, 'What Love Will Do to You', NULL, NULL, NULL, NULL, NULL),
  (16, 'I''ve Never Been in Love Before', NULL, NULL, NULL, NULL, NULL),
  (17, 'Just Like Chet', NULL, NULL, NULL, NULL, NULL),
  (18, 'Everything I Know About Love', NULL, NULL, NULL, NULL, NULL),
  (19, 'Falling Behind', NULL, NULL, NULL, NULL, NULL),
  (20, 'Hi', NULL, NULL, NULL, NULL, NULL),
  (21, 'Dance with You Tonight', NULL, NULL, NULL, NULL, NULL),
  (22, 'Night Light', NULL, NULL, NULL, NULL, NULL),
  (23, 'Slow Down', NULL, NULL, NULL, NULL, NULL),
  (24, 'Lucky for Me', NULL, NULL, NULL, NULL, NULL),
  (25, 'Questions for the Universe', NULL, NULL, NULL, NULL, NULL),
  (26, 'Nikes', NULL, NULL, NULL, NULL, NULL),
  (27, 'Ivy', NULL, NULL, NULL, NULL, NULL),
  (28, 'Pink + White', NULL, NULL, NULL, NULL, NULL),
  (29, 'Be Yourself', NULL, NULL, NULL, NULL, NULL),
  (30, 'Solo', NULL, NULL, NULL, NULL, NULL),
  (31, 'Skyline To', NULL, NULL, NULL, NULL, NULL),
  (32, 'Self Control', NULL, NULL, NULL, NULL, NULL),
  (33, 'Good Guy', NULL, NULL, NULL, NULL, NULL),
  (34, 'Nights', NULL, NULL, NULL, NULL, NULL),
  (35, 'Solo (reprise)', NULL, NULL, NULL, NULL, NULL),
  (36, 'Pretty Sweet', NULL, NULL, NULL, NULL, NULL),
  (37, 'Facebook Story', NULL, NULL, NULL, NULL, NULL),
  (38, 'Close to You', NULL, NULL, NULL, NULL, NULL),
  (39, 'White Ferrari', NULL, NULL, NULL, NULL, NULL),
  (40, 'Seigfried', NULL, NULL, NULL, NULL, NULL),
  (41, 'Godspeed', NULL, NULL, NULL, NULL, NULL),
  (42, 'Futura Free', NULL, NULL, NULL, NULL, NULL),
  (43, 'Wait & See 〜リスク〜', NULL, NULL, NULL, NULL, NULL),
  (44, 'Can You Keep A Secret?', NULL, NULL, NULL, NULL, NULL),
  (45, 'DISTANCE', NULL, NULL, NULL, NULL, NULL),
  (46, 'サングラス', NULL, NULL, NULL, NULL, NULL),
  (47, 'ドラマ', NULL, NULL, NULL, NULL, NULL),
  (48, 'Eternally', NULL, NULL, NULL, NULL, NULL),
  (49, 'Addicted To You (UP-IN-HEAVEN MIX)', NULL, NULL, NULL, NULL, NULL),
  (50, 'For You', NULL, NULL, NULL, NULL, NULL),
  (51, '蹴っ飛ばせ!', NULL, NULL, NULL, NULL, NULL),
  (52, 'Parody', NULL, NULL, NULL, NULL, NULL),
  (53, 'タイム・リミット', NULL, NULL, NULL, NULL, NULL),
  (54, '言葉にならない気持ち', NULL, NULL, NULL, NULL, NULL),
  (55, 'HAYATOCHI-REMIX', NULL, NULL, NULL, NULL, NULL),
  (56, 'はやとちり', NULL, NULL, NULL, NULL, NULL),
  (57, '明天更漫長', NULL, NULL, NULL, NULL, NULL),
  (58, '黑色夢中', NULL, NULL, NULL, NULL, NULL),
  (59, '還有你', NULL, NULL, NULL, NULL, NULL),
  (60, '開心電話', NULL, NULL, NULL, NULL, NULL),
  (61, '從命', NULL, NULL, NULL, NULL, NULL),
  (62, '感覺時刻', NULL, NULL, NULL, NULL, NULL),
  (63, '悲傷的夢', NULL, NULL, NULL, NULL, NULL),
  (64, '噢！乖', NULL, NULL, NULL, NULL, NULL),
  (65, '高級動物', NULL, NULL, NULL, NULL, NULL),
  (66, '上帝保佑', NULL, NULL, NULL, NULL, NULL),
  (67, '阿尼瑪', NULL, NULL, NULL, NULL, NULL),
  (68, '穿過夜晚', NULL, NULL, NULL, NULL, NULL),
  (69, '影子', NULL, NULL, NULL, NULL, NULL),
  (70, '女巫', NULL, NULL, NULL, NULL, NULL),
  (71, '如夢一般', NULL, NULL, NULL, NULL, NULL),
  (72, '振翅', NULL, NULL, NULL, NULL, NULL),
  (73, 'Happy but Sad', NULL, NULL, NULL, NULL, NULL),
  (74, '眾神的派對', NULL, NULL, NULL, NULL, NULL),
  (75, '敬啟者 (Japanese version)', NULL, NULL, NULL, NULL, NULL),
  (76, '凝視 (2022 version)', NULL, NULL, NULL, NULL, NULL),
  (77, '托夢', NULL, NULL, NULL, NULL, NULL),
  (78, '發夢到你', NULL, NULL, NULL, NULL, NULL)
ON CONFLICT (song_id) DO NOTHING;

-- 艺人参与专辑
INSERT INTO album_artist(album_id, artist_id, role) VALUES
  (1, 1, 'primary'),
  (2, 2, 'primary'),
  (3, 3, 'primary'),
  (4, 4, 'primary'),
  (5, 5, 'primary'),
  (6, 6, 'primary')
ON CONFLICT DO NOTHING;

-- 唱片公司发行专辑
INSERT INTO album_label(album_id, label_id, label_role) VALUES
  (1, 1, 'release'),
  (2, 2, 'release'),
  (3, 3, 'release'),
  (4, 4, 'release'),
  (5, 5, 'release'),
  (6, 6, 'release')
ON CONFLICT DO NOTHING;

-- 专辑收录曲目
INSERT INTO album_song(album_id, song_id, disc_no, track_no, duration_sec) VALUES
  (1, 1, 1, 1, 117),
  (1, 2, 1, 2, 335),
  (1, 3, 1, 3, 335),
  (1, 4, 1, 4, 424),
  (1, 5, 1, 5, 71),
  (1, 6, 1, 6, 481),
  (1, 7, 1, 7, 285),
  (1, 8, 1, 8, 549),
  (1, 9, 1, 9, 344),
  (2, 10, 1, 1, 241),
  (2, 11, 1, 2, 201),
  (2, 12, 1, 3, 169),
  (2, 13, 1, 4, 223),
  (2, 14, 1, 5, 260),
  (2, 15, 1, 6, 171),
  (2, 16, 1, 7, 222),
  (2, 17, 1, 8, 216),
  (2, 18, 1, 9, 210),
  (2, 19, 1, 10, 174),
  (2, 20, 1, 11, 194),
  (2, 21, 1, 12, 159),
  (2, 22, 1, 13, 242),
  (2, 23, 1, 14, 145),
  (2, 24, 1, 15, 144),
  (2, 25, 1, 16, 204),
  (3, 26, 1, 1, 314),
  (3, 27, 1, 2, 249),
  (3, 28, 1, 3, 184),
  (3, 29, 1, 4, 86),
  (3, 30, 1, 5, 257),
  (3, 31, 1, 6, 184),
  (3, 32, 1, 7, 249),
  (3, 33, 1, 8, 66),
  (3, 34, 1, 9, 307),
  (3, 35, 1, 10, 78),
  (3, 36, 1, 11, 158),
  (3, 37, 1, 12, 68),
  (3, 38, 1, 13, 85),
  (3, 39, 1, 14, 248),
  (3, 40, 1, 15, 334),
  (3, 41, 1, 16, 177),
  (3, 42, 1, 17, 564),
  (4, 43, 1, 1, 288),
  (4, 44, 1, 2, 308),
  (4, 45, 1, 3, 330),
  (4, 46, 1, 4, 286),
  (4, 47, 1, 5, 276),
  (4, 48, 1, 6, 285),
  (4, 49, 1, 7, 319),
  (4, 50, 1, 8, 322),
  (4, 51, 1, 9, 271),
  (4, 52, 1, 10, 325),
  (4, 53, 1, 11, 295),
  (4, 54, 1, 12, 303),
  (4, 55, 1, 13, 257),
  (4, 56, 1, 14, 257),
  (5, 57, 1, 1, 272),
  (5, 58, 1, 2, 285),
  (5, 59, 1, 3, 352),
  (5, 60, 1, 4, 235),
  (5, 61, 1, 5, 276),
  (5, 62, 1, 6, 227),
  (5, 63, 1, 7, 367),
  (5, 64, 1, 8, 321),
  (5, 65, 1, 9, 277),
  (5, 66, 1, 10, 223),
  (6, 67, 1, 1, 160),
  (6, 68, 1, 2, 233),
  (6, 69, 1, 3, 226),
  (6, 70, 1, 4, 231),
  (6, 71, 1, 5, 216),
  (6, 72, 1, 6, 231),
  (6, 73, 1, 7, 119),
  (6, 74, 1, 8, 186),
  (6, 75, 1, 9, 223),
  (6, 76, 1, 10, 235),
  (6, 77, 1, 11, 178),
  (6, 78, 1, 12, 250)
ON CONFLICT DO NOTHING;

-- 个人收藏记录（调用存储过程 set_collection）
-- 用户 1 共 4 条：听过 3（已评 9.5、8.5，均分 9.00；1 条听过未评分），想听 1
CALL set_collection(1::bigint, 1::bigint, 'listened', 9.5, '器乐编排与氛围感非常出色');
CALL set_collection(1::bigint, 2::bigint, 'listened', 8.5, '复古爵士流行，适合傍晚收听');
CALL set_collection(1::bigint, 3::bigint, 'wish',     NULL, '准备周末静下心听完');
CALL set_collection(1::bigint, 4::bigint, 'listened', NULL, '听过一遍，暂未评分');

-- 用户 2 与用户 3 的独立收藏（多用户隔离）
CALL set_collection(2::bigint, 1::bigint, 'listened', 8.0, '经典华语摇滚专辑');
CALL set_collection(2::bigint, 5::bigint, 'wish',     NULL, NULL);
CALL set_collection(3::bigint, 2::bigint, 'wish',     NULL, NULL);
CALL set_collection(3::bigint, 6::bigint, 'listened', 7.0, '器乐律动很有意思');

-- 专题清单（list_id=2 为空清单；list_id=1 包含用户 1 尚未收藏的本地专辑 6）
INSERT INTO album_list(list_id, user_id, name, description) VALUES
  (1, 1, '通勤',     '日常通勤常听的专辑'),
  (2, 1, '年度候选', '待整理的年度候选清单'),
  (3, 2, '我的精选', '个人精选唱片')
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

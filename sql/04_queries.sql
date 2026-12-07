-- ============================================================================
-- Album Wall 典型业务查询与操作 SQL 示范（PostgreSQL 16/17 原生 SQL）
-- 说明：所有写操作示例包裹在事务内并在末尾 ROLLBACK，运行后不污染种子数据。
-- ============================================================================

BEGIN;
SET LOCAL search_path = album_wall, public;

-- Q1: 组合筛选与唱片墙查询（EXISTS 防止多艺人/多厂牌连接放大结果行）
SELECT
  v.album_id, v.title, v.album_type, v.first_release_year,
  v.artist_names, v.label_names, v.track_count,
  v.status, v.rating, v.review, v.added_at, v.listened_at
FROM v_user_collection_wall v
WHERE v.user_id = 1
  AND v.first_release_year BETWEEN 2021 AND 2024
  AND v.status = 'listened'
  AND v.rating BETWEEN 8.0 AND 10.0
  AND EXISTS (
    SELECT 1 FROM album_list_item li
    JOIN album_list l ON l.list_id = li.list_id
    WHERE li.album_id = v.album_id AND li.list_id = 1 AND l.user_id = 1
  )
ORDER BY v.added_at DESC, v.album_id ASC;

-- Q2: 专辑曲目清单查询（专辑 6 中同一作品 song_id=2 出现两次且时长不同）
SELECT x.disc_no, x.track_no, s.song_id, s.title, s.composer, s.lyricist, s.language, x.duration_sec
FROM album_song x
JOIN song s ON s.song_id = x.song_id
WHERE x.album_id = 6
ORDER BY x.disc_no ASC, x.track_no ASC;

-- Q3: 用户基础收藏统计（调用 FILTER 聚合视图与存储函数；用户 1 预期 4 收藏/3 听过/2 已评/均分 9.00）
SELECT
  collection_count, listened_count, wish_count, rated_count, average_rating,
  fn_user_avg_rating(user_id) AS fn_avg_rating
FROM v_user_stats
WHERE user_id = 1;

-- Q4: 艺人收藏排行（先按 DISTINCT (album_id, artist_id) 去重，多角色不重复计数）
WITH participants AS (
  SELECT DISTINCT album_id, artist_id FROM album_artist
)
SELECT
  ar.artist_id,
  ar.primary_name,
  COUNT(*) AS collected_album_count,
  COUNT(*) FILTER (WHERE c.status = 'listened') AS listened_count,
  COUNT(c.rating) AS rated_count,
  ROUND(AVG(c.rating), 2) AS average_rating
FROM collection_record c
JOIN participants p ON p.album_id = c.album_id
JOIN artist ar ON ar.artist_id = p.artist_id
WHERE c.user_id = 1
GROUP BY ar.artist_id, ar.primary_name
ORDER BY collected_album_count DESC, average_rating DESC NULLS LAST, ar.artist_id ASC;

-- Q5: 专题清单内容查询（含本地未收藏专辑 6，其收藏状态与评分为 NULL）
SELECT
  l.list_id, l.name AS list_name, li.display_order,
  a.album_id, a.title, c.status, c.rating
FROM album_list l
JOIN album_list_item li ON li.list_id = l.list_id
JOIN album a ON a.album_id = li.album_id
LEFT JOIN collection_record c ON c.album_id = a.album_id AND c.user_id = l.user_id
WHERE l.user_id = 1 AND l.list_id = 1
ORDER BY li.display_order ASC;

-- Q6: 专题清单概览（包含空清单 list_id=2）
SELECT
  l.list_id, l.name, l.description,
  COUNT(li.album_id) AS item_count,
  COUNT(c.album_id) AS collected_count,
  ROUND(AVG(c.rating), 2) AS average_rating
FROM album_list l
LEFT JOIN album_list_item li ON li.list_id = l.list_id
LEFT JOIN collection_record c ON c.album_id = li.album_id AND c.user_id = l.user_id
WHERE l.user_id = 1
GROUP BY l.list_id, l.name, l.description
ORDER BY l.list_id ASC;

-- Q7: 收藏 JSONB 审计历史查询
SELECT history_id, user_id, album_id, operation, old_data, new_data, changed_at
FROM collection_history
WHERE user_id = 1
ORDER BY changed_at DESC, history_id DESC
LIMIT 20;

-- Q8: 物理设计存取方法与索引执行计划验证（EXPLAIN ANALYZE）
EXPLAIN (ANALYZE, BUFFERS)
SELECT c.album_id, c.status, c.rating
FROM collection_record c
WHERE c.user_id = 1 AND c.status = 'listened' AND c.rating >= 8.0;

EXPLAIN (ANALYZE, BUFFERS)
SELECT a.album_id, a.title, a.first_release_year
FROM album a
WHERE a.title ILIKE '%清晨%';

-- U1 - U4: 事务演示（收藏维护、DEFERRABLE 清单交换、多表导入后统一回滚）
CALL set_collection(1::bigint, 5::bigint, 'listened', 8.5, '事务演示新增收藏');
CALL set_collection(1::bigint, 5::bigint, 'wish', NULL, '事务演示切换回想听');
DELETE FROM collection_record WHERE user_id = 1 AND album_id = 5;

-- 交换清单 1 中专辑 1 与专辑 2 的展示顺序（内部使用 SET CONSTRAINTS ... DEFERRED）
CALL swap_list_items(1::bigint, 1::bigint, 1::bigint, 2::bigint);

-- 多表专辑导入骨架（RETURNING 子句一步获取生成的主键）
DO $$
DECLARE
  v_artist bigint; v_label bigint; v_album bigint; v_song bigint;
BEGIN
  INSERT INTO artist(primary_name, country) VALUES ('事务演示艺人', 'CN') RETURNING artist_id INTO v_artist;
  INSERT INTO record_label(name, country) VALUES ('事务演示厂牌', 'CN') RETURNING label_id INTO v_label;
  INSERT INTO album(title, album_type, first_release_year) VALUES ('事务演示专辑', 'album', 2026) RETURNING album_id INTO v_album;
  INSERT INTO song(title, language) VALUES ('事务演示歌曲', 'zh') RETURNING song_id INTO v_song;
  INSERT INTO album_artist(album_id, artist_id, role) VALUES (v_album, v_artist, 'primary');
  INSERT INTO album_label(album_id, label_id, label_role) VALUES (v_album, v_label, 'release');
  INSERT INTO album_song(album_id, song_id, disc_no, track_no, duration_sec) VALUES (v_album, v_song, 1, 1, 180);
END;
$$;

ROLLBACK;

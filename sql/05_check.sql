-- ============================================================================
-- Album Wall 数据库约束、触发器、存储过程与事务回滚自检脚本（PostgreSQL 16/17）
-- 执行顺序：01_schema.sql -> 02_routines.sql -> 03_seed.sql -> 05_check.sql
-- 任意断言失败均会 RAISE EXCEPTION 中止；全部测试写入最终 ROLLBACK。
-- ============================================================================

BEGIN;
SET LOCAL search_path = album_wall, public;

DO $$
DECLARE
  v_count integer;
  v_mean numeric;
  v_dur integer;
  v_before bigint;
  v_rating numeric;
  v_album bigint;
  v_song bigint;
  v_ord1 integer;
  v_ord2 integer;
BEGIN
  -- T00: 种子数据基础断言与辅助存储函数验证
  SELECT COUNT(*), ROUND(AVG(rating), 2) INTO v_count, v_mean
  FROM collection_record WHERE user_id = 1;
  IF v_count <> 4 OR v_mean IS DISTINCT FROM 9.00 THEN
    RAISE EXCEPTION 'FAIL T00: 用户 1 种子统计不符（预期 4 条收藏、已评均分 9.00，实际 % / %）', v_count, v_mean;
  END IF;

  IF fn_user_avg_rating(1) IS DISTINCT FROM 9.00 THEN
    RAISE EXCEPTION 'FAIL T00b: fn_user_avg_rating(1) 应为 9.00';
  END IF;

  v_dur := fn_album_duration_sec(1);
  IF v_dur <> 435 THEN
    RAISE EXCEPTION 'FAIL T00c: fn_album_duration_sec(1) 应为 435 秒，实际 %', v_dur;
  END IF;

  -- T01: 重复收藏同一专辑被主键拒绝
  BEGIN
    INSERT INTO collection_record(user_id, album_id, status) VALUES (1, 1, 'wish');
    RAISE EXCEPTION 'FAIL T01: 重复收藏未被主键拒绝';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  -- T02a: 想听状态直接写入评分被 CHECK 拒绝
  BEGIN
    UPDATE collection_record SET rating = 8.0 WHERE user_id = 1 AND album_id = 3;
    RAISE EXCEPTION 'FAIL T02a: 想听状态评分未被 CHECK 拒绝';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- T02b: 非 0.5 步进评分被 CHECK 拒绝
  BEGIN
    UPDATE collection_record SET rating = 8.3 WHERE user_id = 1 AND album_id = 1;
    RAISE EXCEPTION 'FAIL T02b: 非 0.5 步进评分未被 CHECK 拒绝';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- T02c: 存储过程拒绝想听状态评分
  BEGIN
    CALL set_collection(1::bigint, 5::bigint, 'wish', 7.5, '非法参数');
    RAISE EXCEPTION 'FAIL T02c: set_collection 未拒绝想听状态评分';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;

  -- T03: 同歌曲多曲序收录允许，但同专辑同碟同曲序被主键拒绝
  IF (SELECT COUNT(*) FROM album_song WHERE album_id = 6 AND song_id = 2) <> 2 THEN
    RAISE EXCEPTION 'FAIL T03a: 专辑 6 缺少同歌曲多曲序收录示例';
  END IF;
  BEGIN
    INSERT INTO album_song(album_id, song_id, disc_no, track_no) VALUES (6, 1, 1, 2);
    RAISE EXCEPTION 'FAIL T03b: 同专辑同碟同曲序未被主键拒绝';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  -- T04: 空清单与含未收藏专辑清单校验
  IF NOT EXISTS (
    SELECT 1 FROM album_list l
    WHERE l.list_id = 2 AND NOT EXISTS (SELECT 1 FROM album_list_item li WHERE li.list_id = l.list_id)
  ) THEN
    RAISE EXCEPTION 'FAIL T04a: 空清单应能独立存在';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM album_list_item WHERE list_id = 1 AND album_id = 6)
     OR EXISTS (SELECT 1 FROM collection_record WHERE user_id = 1 AND album_id = 6) THEN
    RAISE EXCEPTION 'FAIL T04b: 清单应允许包含本地未收藏专辑';
  END IF;

  -- T05: 重复清单展示序号被 UNIQUE 拒绝；越权交换被过程拒绝
  BEGIN
    INSERT INTO album_list_item(list_id, album_id, display_order) VALUES (1, 3, 1);
    RAISE EXCEPTION 'FAIL T05a: 同清单重复 display_order 未被拒绝';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    CALL swap_list_items(2::bigint, 1::bigint, 1::bigint, 2::bigint);
    RAISE EXCEPTION 'FAIL T05b: 越权用户交换他人清单未被拒绝';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;

  -- T06: 外键 RESTRICT 保护被收藏的专辑与被引用的共享歌曲
  BEGIN
    DELETE FROM album WHERE album_id = 1;
    RAISE EXCEPTION 'FAIL T06a: 被收藏专辑删除未被外键 RESTRICT 拒绝';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    DELETE FROM song WHERE song_id = 2;
    RAISE EXCEPTION 'FAIL T06b: 被收录歌曲删除未被外键 RESTRICT 拒绝';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  -- T07: 来源去重与空白外部来源检查
  BEGIN
    INSERT INTO album(title, external_source, external_id) VALUES ('重复来源', 'synthetic', 'album-1');
    RAISE EXCEPTION 'FAIL T07a: 重复 (external_source, external_id) 未被拒绝';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO album(title, external_source, external_id) VALUES ('空白来源', ' ', ' ');
    RAISE EXCEPTION 'FAIL T07b: 空白外部来源未被 CHECK 拒绝';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO artist(primary_name, country) VALUES ('非法国家代码艺人', '1a');
    RAISE EXCEPTION 'FAIL T07c: 非两位大写国家代码未被 CHECK 拒绝';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- T08: 触发器自动补齐 listened_at、存储过程状态往返、JSONB 审计与子事务回滚
  SELECT COUNT(*) INTO v_before FROM collection_history WHERE user_id = 1 AND album_id = 5;
  CALL set_collection(1::bigint, 5::bigint, 'listened', 8.5, '检查新增');
  IF NOT EXISTS (
    SELECT 1 FROM collection_record
    WHERE user_id = 1 AND album_id = 5 AND status = 'listened' AND rating = 8.5 AND listened_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'FAIL T08a: set_collection 新增听过记录失败';
  END IF;

  CALL set_collection(1::bigint, 5::bigint, 'wish', NULL, '检查切回想听');
  IF NOT EXISTS (
    SELECT 1 FROM collection_record
    WHERE user_id = 1 AND album_id = 5 AND status = 'wish' AND rating IS NULL AND listened_at IS NULL
  ) THEN
    RAISE EXCEPTION 'FAIL T08b: 切换回想听未清空评分与听过时间';
  END IF;

  DELETE FROM collection_record WHERE user_id = 1 AND album_id = 5;
  IF (SELECT COUNT(*) FROM collection_history WHERE user_id = 1 AND album_id = 5) <> v_before + 3 THEN
    RAISE EXCEPTION 'FAIL T08c: INSERT/UPDATE/DELETE 三条 JSONB 审计记录不完整';
  END IF;

  -- 验证审计与业务写入同处一个事务：制造子事务异常后二者同时回滚
  SELECT COUNT(*) INTO v_before FROM collection_history WHERE user_id = 1 AND album_id = 1;
  SELECT rating INTO v_rating FROM collection_record WHERE user_id = 1 AND album_id = 1;
  BEGIN
    UPDATE collection_record SET rating = CASE WHEN rating = 9.5 THEN 9.0 ELSE 9.5 END
    WHERE user_id = 1 AND album_id = 1;
    RAISE EXCEPTION '测试制造回滚' USING ERRCODE = 'ZX001';
  EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL;
  END;
  IF (SELECT COUNT(*) FROM collection_history WHERE user_id = 1 AND album_id = 1) <> v_before
     OR (SELECT rating FROM collection_record WHERE user_id = 1 AND album_id = 1) IS DISTINCT FROM v_rating THEN
    RAISE EXCEPTION 'FAIL T08d: 子事务回滚后业务或审计仍有残留';
  END IF;

  -- T09: 利用 PostgreSQL DEFERRABLE 延迟唯一约束原子交换清单顺序
  CALL swap_list_items(1::bigint, 1::bigint, 1::bigint, 2::bigint);
  SELECT display_order INTO v_ord1 FROM album_list_item WHERE list_id = 1 AND album_id = 1;
  SELECT display_order INTO v_ord2 FROM album_list_item WHERE list_id = 1 AND album_id = 2;
  IF v_ord1 <> 2 OR v_ord2 <> 1 THEN
    RAISE EXCEPTION 'FAIL T09: DEFERRABLE 清单顺序原子交换失败';
  END IF;

  -- T10: 多表导入事务失败子事务回滚（非法曲序 0 导致前序写入全部撤销）
  BEGIN
    INSERT INTO album(title, external_source, external_id)
    VALUES ('回滚检查专辑', 'check', 'rollback-album') RETURNING album_id INTO v_album;
    INSERT INTO song(title, external_source, external_id)
    VALUES ('回滚检查歌曲', 'check', 'rollback-song') RETURNING song_id INTO v_song;
    INSERT INTO album_song(album_id, song_id, disc_no, track_no) VALUES (v_album, v_song, 1, 0);
    RAISE EXCEPTION 'FAIL T10a: 非法曲序 0 未触发 CHECK 异常';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM album WHERE external_source = 'check' AND external_id = 'rollback-album')
     OR EXISTS (SELECT 1 FROM song WHERE external_source = 'check' AND external_id = 'rollback-song') THEN
    RAISE EXCEPTION 'FAIL T10b: 多表事务回滚后仍残留记录';
  END IF;

  -- T11: 删除用户级联清理其收藏与清单，但不删除共享专辑且保留审计历史
  DECLARE
    v_tmp_user bigint;
    v_tmp_list bigint;
  BEGIN
    INSERT INTO app_user(username, password_hash) VALUES ('tmp_cascade_user', 'hash_placeholder')
    RETURNING user_id INTO v_tmp_user;
    CALL set_collection(v_tmp_user, 1::bigint, 'listened', 9.0, '级联删除检查');
    INSERT INTO album_list(user_id, name) VALUES (v_tmp_user, '临时清单') RETURNING list_id INTO v_tmp_list;
    CALL add_album_to_list(v_tmp_user, v_tmp_list, 1::bigint);
    DELETE FROM app_user WHERE user_id = v_tmp_user;
    IF EXISTS (SELECT 1 FROM collection_record WHERE user_id = v_tmp_user)
       OR EXISTS (SELECT 1 FROM album_list WHERE list_id = v_tmp_list)
       OR EXISTS (SELECT 1 FROM album_list_item WHERE list_id = v_tmp_list) THEN
      RAISE EXCEPTION 'FAIL T11a: 删除用户未级联清理收藏与专题清单';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM album WHERE album_id = 1) THEN
      RAISE EXCEPTION 'FAIL T11b: 删除用户误删了共享专辑';
    END IF;
    IF (SELECT COUNT(*) FROM collection_history WHERE user_id = v_tmp_user) < 2 THEN
      RAISE EXCEPTION 'FAIL T11c: 删除用户后审计历史（INSERT+DELETE）未保留';
    END IF;
  END;
END;
$$;

SELECT 'ALL CHECKS PASSED (T00 - T11): PostgreSQL 6 entities, 11 business tables, DEFERRABLE swap, JSONB audit, CASCADE/RESTRICT, triggers, procedures & rollback verified!' AS check_result;

ROLLBACK;

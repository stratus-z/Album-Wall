-- ============================================================================
-- Album Wall 数据库约束、触发器、存储过程与事务回滚自检脚本（PostgreSQL 16/17）
-- 特点：在事务内自建完全隔离的临时测试夹具，不依赖任何演示账号或种子行状态；
--       无论库为空库、种子库或已进行任意正常增删改操作，均随时可重复运行。
--       任意断言失败均 RAISE EXCEPTION 中止；末尾 ROLLBACK 零残留、不污染业务数据。
-- ============================================================================

BEGIN;
SET LOCAL search_path = album_wall, public;

DO $$
DECLARE
  v_u1 bigint;
  v_u2 bigint;
  v_u3 bigint;
  v_a1 bigint;
  v_a2 bigint;
  v_a3 bigint;
  v_a4 bigint;
  v_a5 bigint;
  v_a6 bigint;
  v_s1 bigint;
  v_s2 bigint;
  v_l1 bigint;
  v_l2 bigint;
  v_tmp_list bigint;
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
  -- --------------------------------------------------------------------------
  -- 构造事务内隔离测试夹具（全部随末尾 ROLLBACK 撤销，与真实业务数据零耦合）
  -- --------------------------------------------------------------------------
  INSERT INTO app_user(username, password_hash)
  VALUES ('__chk_user_1', 'scrypt$chk$placeholder1') RETURNING user_id INTO v_u1;
  INSERT INTO app_user(username, password_hash)
  VALUES ('__chk_user_2', 'scrypt$chk$placeholder2') RETURNING user_id INTO v_u2;

  INSERT INTO album(title, album_type, first_release_year, external_source, external_id)
  VALUES ('__chk_专辑1', 'album', 2022, '__chk_isolated', 'chk-album-1') RETURNING album_id INTO v_a1;
  INSERT INTO album(title, album_type, first_release_year)
  VALUES ('__chk_专辑2', 'album', 2023) RETURNING album_id INTO v_a2;
  INSERT INTO album(title, album_type, first_release_year)
  VALUES ('__chk_专辑3', 'ep', 2024) RETURNING album_id INTO v_a3;
  INSERT INTO album(title, album_type, first_release_year)
  VALUES ('__chk_专辑4', 'album', 2021) RETURNING album_id INTO v_a4;
  INSERT INTO album(title, album_type, first_release_year)
  VALUES ('__chk_专辑5', 'single', 2025) RETURNING album_id INTO v_a5;
  INSERT INTO album(title, album_type, first_release_year)
  VALUES ('__chk_专辑6', 'compilation', 2024) RETURNING album_id INTO v_a6;

  INSERT INTO song(title, language) VALUES ('__chk_歌曲1', 'zh') RETURNING song_id INTO v_s1;
  INSERT INTO song(title, language) VALUES ('__chk_歌曲2', 'zh') RETURNING song_id INTO v_s2;

  INSERT INTO album_song(album_id, song_id, disc_no, track_no, duration_sec)
  VALUES
    (v_a1, v_s1, 1, 1, 210),
    (v_a1, v_s2, 1, 2, 225),
    (v_a6, v_s2, 1, 2, 225),
    (v_a6, v_s2, 1, 3, 240);

  INSERT INTO collection_record(user_id, album_id, status, rating, review, listened_at)
  VALUES
    (v_u1, v_a1, 'listened', 9.5, '夹具已评1', CURRENT_TIMESTAMP),
    (v_u1, v_a2, 'listened', 8.5, '夹具已评2', CURRENT_TIMESTAMP),
    (v_u1, v_a3, 'wish',     NULL, '夹具想听', NULL),
    (v_u1, v_a4, 'listened', NULL, '夹具听过未评', CURRENT_TIMESTAMP);

  INSERT INTO album_list(user_id, name, description)
  VALUES (v_u1, '__chk_清单1', '含未收藏专辑') RETURNING list_id INTO v_l1;
  INSERT INTO album_list(user_id, name, description)
  VALUES (v_u1, '__chk_清单2', '空清单') RETURNING list_id INTO v_l2;

  INSERT INTO album_list_item(list_id, album_id, display_order)
  VALUES (v_l1, v_a1, 1), (v_l1, v_a2, 2), (v_l1, v_a6, 3);

  -- --------------------------------------------------------------------------
  -- T00: 聚合统计口径（忽略 NULL 评分）与辅助存储函数验证
  -- --------------------------------------------------------------------------
  SELECT COUNT(*), ROUND(AVG(rating), 2) INTO v_count, v_mean
  FROM collection_record WHERE user_id = v_u1;
  IF v_count <> 4 OR v_mean IS DISTINCT FROM 9.00 THEN
    RAISE EXCEPTION 'FAIL T00: 测试夹具统计不符（预期 4 条收藏、已评均分 9.00，实际 % / %）', v_count, v_mean;
  END IF;

  IF fn_user_avg_rating(v_u1) IS DISTINCT FROM 9.00 THEN
    RAISE EXCEPTION 'FAIL T00b: fn_user_avg_rating 应为 9.00';
  END IF;

  v_dur := fn_album_duration_sec(v_a1);
  IF v_dur <> 435 THEN
    RAISE EXCEPTION 'FAIL T00c: fn_album_duration_sec 应为 435 秒，实际 %', v_dur;
  END IF;

  -- T01: 重复收藏同一专辑被主键拒绝
  BEGIN
    INSERT INTO collection_record(user_id, album_id, status) VALUES (v_u1, v_a1, 'wish');
    RAISE EXCEPTION 'FAIL T01: 重复收藏未被主键拒绝';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  -- T02a: 想听状态直接写入评分被 CHECK 拒绝
  BEGIN
    UPDATE collection_record SET rating = 8.0 WHERE user_id = v_u1 AND album_id = v_a3;
    RAISE EXCEPTION 'FAIL T02a: 想听状态评分未被 CHECK 拒绝';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- T02b: 非 0.5 步进评分被 CHECK 拒绝
  BEGIN
    UPDATE collection_record SET rating = 8.3 WHERE user_id = v_u1 AND album_id = v_a1;
    RAISE EXCEPTION 'FAIL T02b: 非 0.5 步进评分未被 CHECK 拒绝';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- T02c: 存储过程拒绝想听状态评分
  BEGIN
    CALL set_collection(v_u1, v_a5, 'wish', 7.5, '非法参数');
    RAISE EXCEPTION 'FAIL T02c: set_collection 未拒绝想听状态评分';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;

  -- T03: 同歌曲多曲序收录允许，但同专辑同碟同曲序被主键拒绝
  IF (SELECT COUNT(*) FROM album_song WHERE album_id = v_a6 AND song_id = v_s2) <> 2 THEN
    RAISE EXCEPTION 'FAIL T03a: 同歌曲多曲序收录写入异常';
  END IF;
  BEGIN
    INSERT INTO album_song(album_id, song_id, disc_no, track_no) VALUES (v_a6, v_s1, 1, 2);
    RAISE EXCEPTION 'FAIL T03b: 同专辑同碟同曲序未被主键拒绝';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;

  -- T04: 空清单与含未收藏专辑清单校验
  IF NOT EXISTS (
    SELECT 1 FROM album_list l
    WHERE l.list_id = v_l2 AND NOT EXISTS (SELECT 1 FROM album_list_item li WHERE li.list_id = l.list_id)
  ) THEN
    RAISE EXCEPTION 'FAIL T04a: 空清单应能独立存在';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM album_list_item WHERE list_id = v_l1 AND album_id = v_a6)
     OR EXISTS (SELECT 1 FROM collection_record WHERE user_id = v_u1 AND album_id = v_a6) THEN
    RAISE EXCEPTION 'FAIL T04b: 清单应允许包含本地未收藏专辑';
  END IF;

  -- T05: 重复清单展示序号被 UNIQUE 拒绝；越权交换被过程拒绝
  BEGIN
    INSERT INTO album_list_item(list_id, album_id, display_order) VALUES (v_l1, v_a3, 1);
    RAISE EXCEPTION 'FAIL T05a: 同清单重复 display_order 未被拒绝';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    CALL swap_list_items(v_u2, v_l1, v_a1, v_a2);
    RAISE EXCEPTION 'FAIL T05b: 越权用户交换他人清单未被拒绝';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;

  -- T06: 外键 RESTRICT 保护被收藏的专辑与被引用的共享歌曲
  BEGIN
    DELETE FROM album WHERE album_id = v_a1;
    RAISE EXCEPTION 'FAIL T06a: 被收藏专辑删除未被外键 RESTRICT 拒绝';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  BEGIN
    DELETE FROM song WHERE song_id = v_s2;
    RAISE EXCEPTION 'FAIL T06b: 被收录歌曲删除未被外键 RESTRICT 拒绝';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;

  -- T07: 外部来源去重、空白外部来源与 2 位大写国家代码检查
  BEGIN
    INSERT INTO album(title, external_source, external_id)
    VALUES ('重复来源', '__chk_isolated', 'chk-album-1');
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
    RAISE EXCEPTION 'FAIL T07c: 艺人非两位大写国家代码未被 CHECK 拒绝';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO record_label(name, country) VALUES ('非法国家代码厂牌', '1a');
    RAISE EXCEPTION 'FAIL T07d: 厂牌非两位大写国家代码未被 CHECK 拒绝';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  -- T08: 触发器自动补齐 listened_at、存储过程状态往返、JSONB 审计与子事务回滚
  SELECT COUNT(*) INTO v_before FROM collection_history WHERE user_id = v_u1 AND album_id = v_a5;
  CALL set_collection(v_u1, v_a5, 'listened', 8.5, '检查新增');
  IF NOT EXISTS (
    SELECT 1 FROM collection_record
    WHERE user_id = v_u1 AND album_id = v_a5 AND status = 'listened' AND rating = 8.5 AND listened_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'FAIL T08a: set_collection 新增听过记录失败';
  END IF;

  CALL set_collection(v_u1, v_a5, 'wish', NULL, '检查切回想听');
  IF NOT EXISTS (
    SELECT 1 FROM collection_record
    WHERE user_id = v_u1 AND album_id = v_a5 AND status = 'wish' AND rating IS NULL AND listened_at IS NULL
  ) THEN
    RAISE EXCEPTION 'FAIL T08b: 切换回想听未清空评分与听过时间';
  END IF;

  DELETE FROM collection_record WHERE user_id = v_u1 AND album_id = v_a5;
  IF (SELECT COUNT(*) FROM collection_history WHERE user_id = v_u1 AND album_id = v_a5) <> v_before + 3 THEN
    RAISE EXCEPTION 'FAIL T08c: INSERT/UPDATE/DELETE 三条 JSONB 审计记录不完整';
  END IF;

  -- 验证审计与业务写入同处一个事务：制造子事务异常后二者同时回滚
  SELECT COUNT(*) INTO v_before FROM collection_history WHERE user_id = v_u1 AND album_id = v_a1;
  SELECT rating INTO v_rating FROM collection_record WHERE user_id = v_u1 AND album_id = v_a1;
  BEGIN
    UPDATE collection_record SET rating = CASE WHEN rating = 9.5 THEN 9.0 ELSE 9.5 END
    WHERE user_id = v_u1 AND album_id = v_a1;
    RAISE EXCEPTION '测试制造回滚' USING ERRCODE = 'ZX001';
  EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL;
  END;
  IF (SELECT COUNT(*) FROM collection_history WHERE user_id = v_u1 AND album_id = v_a1) <> v_before
     OR (SELECT rating FROM collection_record WHERE user_id = v_u1 AND album_id = v_a1) IS DISTINCT FROM v_rating THEN
    RAISE EXCEPTION 'FAIL T08d: 子事务回滚后业务或审计仍有残留';
  END IF;

  -- T09: 利用 PostgreSQL DEFERRABLE 延迟唯一约束原子交换清单顺序
  CALL swap_list_items(v_u1, v_l1, v_a1, v_a2);
  SELECT display_order INTO v_ord1 FROM album_list_item WHERE list_id = v_l1 AND album_id = v_a1;
  SELECT display_order INTO v_ord2 FROM album_list_item WHERE list_id = v_l1 AND album_id = v_a2;
  IF v_ord1 <> 2 OR v_ord2 <> 1 THEN
    RAISE EXCEPTION 'FAIL T09: DEFERRABLE 清单顺序原子交换失败';
  END IF;

  -- T10: 多表导入事务失败子事务回滚（非法曲序 0 导致前序写入全部撤销）
  BEGIN
    INSERT INTO album(title, external_source, external_id)
    VALUES ('回滚检查专辑', '__chk_isolated', 'chk-rollback-album') RETURNING album_id INTO v_album;
    INSERT INTO song(title, external_source, external_id)
    VALUES ('回滚检查歌曲', '__chk_isolated', 'chk-rollback-song') RETURNING song_id INTO v_song;
    INSERT INTO album_song(album_id, song_id, disc_no, track_no) VALUES (v_album, v_song, 1, 0);
    RAISE EXCEPTION 'FAIL T10a: 非法曲序 0 未触发 CHECK 异常';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM album WHERE external_source = '__chk_isolated' AND external_id = 'chk-rollback-album')
     OR EXISTS (SELECT 1 FROM song WHERE external_source = '__chk_isolated' AND external_id = 'chk-rollback-song') THEN
    RAISE EXCEPTION 'FAIL T10b: 多表事务回滚后仍残留记录';
  END IF;

  -- T11: 删除用户级联清理其收藏与清单，但不删除共享专辑且保留审计历史
  INSERT INTO app_user(username, password_hash)
  VALUES ('__chk_cascade_user', 'scrypt$chk$placeholder3') RETURNING user_id INTO v_u3;
  CALL set_collection(v_u3, v_a1, 'listened', 9.0, '级联删除检查');
  INSERT INTO album_list(user_id, name) VALUES (v_u3, '__chk_临时清单') RETURNING list_id INTO v_tmp_list;
  CALL add_album_to_list(v_u3, v_tmp_list, v_a1);
  DELETE FROM app_user WHERE user_id = v_u3;
  IF EXISTS (SELECT 1 FROM collection_record WHERE user_id = v_u3)
     OR EXISTS (SELECT 1 FROM album_list WHERE list_id = v_tmp_list)
     OR EXISTS (SELECT 1 FROM album_list_item WHERE list_id = v_tmp_list) THEN
    RAISE EXCEPTION 'FAIL T11a: 删除用户未级联清理收藏与专题清单';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM album WHERE album_id = v_a1) THEN
    RAISE EXCEPTION 'FAIL T11b: 删除用户误删了共享专辑';
  END IF;
  IF (SELECT COUNT(*) FROM collection_history WHERE user_id = v_u3) < 2 THEN
    RAISE EXCEPTION 'FAIL T11c: 删除用户后审计历史（INSERT+DELETE）未保留';
  END IF;
END;
$$;

SELECT 'ALL CHECKS PASSED (T00 - T11): PostgreSQL 6 entities, 11 business tables, DEFERRABLE swap, JSONB audit, CASCADE/RESTRICT, triggers, procedures & rollback verified!' AS check_result;

ROLLBACK;

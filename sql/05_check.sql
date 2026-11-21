-- ============================================================================
-- Album Wall 数据库约束、触发器、存储过程与事务回滚自检脚本（MySQL 8.4）
-- 执行顺序：01_schema.sql -> 02_routines.sql -> 03_seed.sql -> 05_check.sql
-- 任意断言失败均会通过 SIGNAL SQLSTATE '45000' 中止执行；全部测试写入最终 ROLLBACK。
-- ============================================================================

USE album_wall;

DROP PROCEDURE IF EXISTS sp_run_self_check;

DELIMITER $$

CREATE PROCEDURE sp_run_self_check()
BEGIN
  DECLARE v_count INT;
  DECLARE v_mean DECIMAL(4,2);
  DECLARE v_dur INT;
  DECLARE v_before INT;
  DECLARE v_caught INT DEFAULT 0;
  DECLARE v_ord1 INT;
  DECLARE v_ord2 INT;
  DECLARE v_album BIGINT;
  DECLARE v_song BIGINT;

  -- T00: 种子数据基础断言
  SELECT COUNT(*), ROUND(AVG(rating), 2) INTO v_count, v_mean
  FROM collection_record WHERE user_id = 1;
  IF v_count <> 4 OR v_mean <> 9.00 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T00: 用户 1 种子统计不符（预期 4 条收藏、已评均分 9.00）';
  END IF;

  IF fn_user_avg_rating(1) <> 9.00 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T00b: fn_user_avg_rating(1) 应为 9.00';
  END IF;

  SET v_dur = fn_album_duration_sec(1);
  IF v_dur <> 435 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T00c: fn_album_duration_sec(1) 应为 435 秒';
  END IF;

  -- T01: 重复收藏同一专辑被主键拒绝
  SET v_caught = 0;
  BEGIN
    DECLARE CONTINUE HANDLER FOR 1062 SET v_caught = 1;
    INSERT INTO collection_record(user_id, album_id, status) VALUES (1, 1, 'wish');
  END;
  IF v_caught <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T01: 重复收藏未被主键拒绝';
  END IF;

  -- T02a: 想听状态写入评分被 CHECK 拒绝
  SET v_caught = 0;
  BEGIN
    DECLARE CONTINUE HANDLER FOR 3819 SET v_caught = 1;
    UPDATE collection_record SET rating = 8.0 WHERE user_id = 1 AND album_id = 3;
  END;
  IF v_caught <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T02a: 想听状态直接评分未被 CHECK 拒绝';
  END IF;

  -- T02b: 超出 0-10 或非 0.5 步进评分被 CHECK 拒绝
  SET v_caught = 0;
  BEGIN
    DECLARE CONTINUE HANDLER FOR 3819 SET v_caught = 1;
    UPDATE collection_record SET rating = 8.3 WHERE user_id = 1 AND album_id = 1;
  END;
  IF v_caught <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T02b: 非 0.5 步进评分未被 CHECK 拒绝';
  END IF;

  -- T02c: 存储过程拒绝想听状态评分
  SET v_caught = 0;
  BEGIN
    DECLARE CONTINUE HANDLER FOR SQLSTATE '45000' SET v_caught = 1;
    CALL sp_set_collection(1, 5, 'wish', 7.5, '非法参数');
  END;
  IF v_caught <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T02c: sp_set_collection 未拒绝想听状态评分';
  END IF;

  -- T03: 重复曲序被主键拒绝；同歌曲出现在多曲序允许（专辑 6 已有 2 条 song_id=2）
  SELECT COUNT(*) INTO v_count FROM album_song WHERE album_id = 6 AND song_id = 2;
  IF v_count <> 2 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T03a: 专辑 6 缺少同歌曲多曲序收录示例';
  END IF;
  SET v_caught = 0;
  BEGIN
    DECLARE CONTINUE HANDLER FOR 1062 SET v_caught = 1;
    INSERT INTO album_song(album_id, song_id, disc_no, track_no) VALUES (6, 1, 1, 2);
  END;
  IF v_caught <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T03b: 同专辑同碟同曲序未被拒绝';
  END IF;

  -- T04: 空清单与含未收藏专辑清单校验
  SELECT COUNT(*) INTO v_count
  FROM album_list l
  WHERE l.list_id = 2 AND NOT EXISTS (SELECT 1 FROM album_list_item li WHERE li.list_id = l.list_id);
  IF v_count <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T04a: 空清单应能独立存在';
  END IF;
  SELECT COUNT(*) INTO v_count FROM album_list_item WHERE list_id = 1 AND album_id = 6;
  IF v_count <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T04b: 清单应允许包含本地未收藏专辑';
  END IF;

  -- T05: 重复清单展示序号被 UNIQUE 拒绝；越权交换被过程拒绝
  SET v_caught = 0;
  BEGIN
    DECLARE CONTINUE HANDLER FOR 1062 SET v_caught = 1;
    INSERT INTO album_list_item(list_id, album_id, display_order) VALUES (1, 3, 1);
  END;
  IF v_caught <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T05a: 同清单重复 display_order 未被拒绝';
  END IF;
  SET v_caught = 0;
  BEGIN
    DECLARE CONTINUE HANDLER FOR SQLSTATE '45000' SET v_caught = 1;
    CALL sp_swap_list_items(2, 1, 1, 2);
  END;
  IF v_caught <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T05b: 越权用户交换他人清单未被拒绝';
  END IF;

  -- T06: 外键 RESTRICT 保护被收藏的专辑与被引用的歌曲
  SET v_caught = 0;
  BEGIN
    DECLARE CONTINUE HANDLER FOR 1451 SET v_caught = 1;
    DELETE FROM album WHERE album_id = 1;
  END;
  IF v_caught <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T06a: 被收藏专辑删除未被外键 RESTRICT 拒绝';
  END IF;
  SET v_caught = 0;
  BEGIN
    DECLARE CONTINUE HANDLER FOR 1451 SET v_caught = 1;
    DELETE FROM song WHERE song_id = 2;
  END;
  IF v_caught <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T06b: 被收录歌曲删除未被外键 RESTRICT 拒绝';
  END IF;

  -- T07: 来源去重与空白外部来源检查
  SET v_caught = 0;
  BEGIN
    DECLARE CONTINUE HANDLER FOR 1062 SET v_caught = 1;
    INSERT INTO album(title, external_source, external_id) VALUES ('重复来源', 'synthetic', 'album-1');
  END;
  IF v_caught <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T07a: 重复 (external_source, external_id) 未被拒绝';
  END IF;
  SET v_caught = 0;
  BEGIN
    DECLARE CONTINUE HANDLER FOR 3819 SET v_caught = 1;
    INSERT INTO album(title, external_source, external_id) VALUES ('空白来源', ' ', ' ');
  END;
  IF v_caught <> 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T07b: 空白 external_source/id 未被 CHECK 拒绝';
  END IF;

  -- T08: 触发器自动补齐 listened_at、存储过程状态往返与审计日志完整性
  START TRANSACTION;
    SELECT COUNT(*) INTO v_before FROM collection_history WHERE user_id = 1 AND album_id = 5;
    CALL sp_set_collection(1, 5, 'listened', 8.5, '检查新增');
    SELECT COUNT(*) INTO v_count FROM collection_record
    WHERE user_id = 1 AND album_id = 5 AND status = 'listened' AND rating = 8.5 AND listened_at IS NOT NULL;
    IF v_count <> 1 THEN
      ROLLBACK;
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T08a: sp_set_collection 新增听过记录失败';
    END IF;

    CALL sp_set_collection(1, 5, 'wish', NULL, '检查切回想听');
    SELECT COUNT(*) INTO v_count FROM collection_record
    WHERE user_id = 1 AND album_id = 5 AND status = 'wish' AND rating IS NULL AND listened_at IS NULL;
    IF v_count <> 1 THEN
      ROLLBACK;
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T08b: 切换回想听未清空评分与听过时间';
    END IF;

    DELETE FROM collection_record WHERE user_id = 1 AND album_id = 5;
    SELECT COUNT(*) INTO v_count FROM collection_history WHERE user_id = 1 AND album_id = 5;
    IF v_count <> v_before + 3 THEN
      ROLLBACK;
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T08c: INSERT/UPDATE/DELETE 三条审计记录不完整';
    END IF;

    -- T09: 专题清单合法交换顺序
    CALL sp_swap_list_items(1, 1, 1, 2);
    SELECT display_order INTO v_ord1 FROM album_list_item WHERE list_id = 1 AND album_id = 1;
    SELECT display_order INTO v_ord2 FROM album_list_item WHERE list_id = 1 AND album_id = 2;
    IF v_ord1 <> 2 OR v_ord2 <> 1 THEN
      ROLLBACK;
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T09: 清单顺序原子交换失败';
    END IF;
  ROLLBACK;

  -- T10: 多表导入事务失败回滚（验证前半段插入全部撤销，无半成品残留）
  START TRANSACTION;
    INSERT INTO album(title, external_source, external_id) VALUES ('回滚检查专辑', 'check', 'rollback-album');
    SET v_album = LAST_INSERT_ID();
    INSERT INTO song(title, external_source, external_id) VALUES ('回滚检查歌曲', 'check', 'rollback-song');
    SET v_song = LAST_INSERT_ID();
    SET v_caught = 0;
    BEGIN
      DECLARE CONTINUE HANDLER FOR 3819 SET v_caught = 1;
      INSERT INTO album_song(album_id, song_id, disc_no, track_no) VALUES (v_album, v_song, 1, 0);
    END;
    IF v_caught = 1 THEN
      ROLLBACK;
    ELSE
      ROLLBACK;
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T10a: 非法曲序 0 未触发 CHECK 异常';
    END IF;

  SELECT COUNT(*) INTO v_count
  FROM album WHERE external_source = 'check' AND external_id = 'rollback-album';
  IF v_count <> 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'FAIL T10b: 事务回滚后仍残留专辑记录';
  END IF;

  SELECT 'ALL CHECKS PASSED (T00 - T10): 6 entities, 11 business tables, triggers, procedures, functions, constraints & rollback verified!' AS check_result;
END$$

DELIMITER ;

CALL sp_run_self_check();
DROP PROCEDURE IF EXISTS sp_run_self_check;

-- ============================================================================
-- Album Wall 触发器、存储过程与辅助函数（MySQL 8.4 原生 SQL）
-- 先执行 01_schema.sql，再执行本文件。
-- ============================================================================

USE album_wall;

DROP TRIGGER IF EXISTS trg_collection_bi;
DROP TRIGGER IF EXISTS trg_collection_bu;
DROP TRIGGER IF EXISTS trg_collection_ai;
DROP TRIGGER IF EXISTS trg_collection_au;
DROP TRIGGER IF EXISTS trg_collection_ad;
DROP PROCEDURE IF EXISTS sp_set_collection;
DROP PROCEDURE IF EXISTS sp_swap_list_items;
DROP PROCEDURE IF EXISTS sp_add_album_to_list;
DROP FUNCTION IF EXISTS fn_user_avg_rating;
DROP FUNCTION IF EXISTS fn_album_duration_sec;

DELIMITER $$

-- ----------------------------------------------------------------------------
-- 一、触发器：状态/听过时间自动维护与收藏变更审计
-- ----------------------------------------------------------------------------

-- 1. 插入收藏前：若状态为 listened 且未传入 listened_at，自动补齐为当前时刻
CREATE TRIGGER trg_collection_bi
BEFORE INSERT ON collection_record
FOR EACH ROW
BEGIN
  IF NEW.status = 'listened' AND NEW.listened_at IS NULL THEN
    SET NEW.listened_at = CURRENT_TIMESTAMP;
  END IF;
  -- wish 携带评分/听过时间或评分越界交由表级 CHECK 约束严格拒绝，不静默吞错
END$$

-- 2. 更新收藏前：若状态为 listened 且 listened_at 为空，自动补齐；维护 updated_at
CREATE TRIGGER trg_collection_bu
BEFORE UPDATE ON collection_record
FOR EACH ROW
BEGIN
  IF NEW.status = 'listened' AND NEW.listened_at IS NULL THEN
    SET NEW.listened_at = CURRENT_TIMESTAMP;
  END IF;
  SET NEW.updated_at = CURRENT_TIMESTAMP;
END$$

-- 3. 插入收藏后：写入 INSERT 审计快照
CREATE TRIGGER trg_collection_ai
AFTER INSERT ON collection_record
FOR EACH ROW
BEGIN
  INSERT INTO collection_history(user_id, album_id, operation, old_data, new_data)
  VALUES (
    NEW.user_id,
    NEW.album_id,
    'INSERT',
    NULL,
    JSON_OBJECT(
      'status', NEW.status,
      'rating', NEW.rating,
      'review', NEW.review,
      'added_at', DATE_FORMAT(NEW.added_at, '%Y-%m-%d %H:%i:%s'),
      'listened_at', IF(NEW.listened_at IS NULL, NULL, DATE_FORMAT(NEW.listened_at, '%Y-%m-%d %H:%i:%s'))
    )
  );
END$$

-- 4. 更新收藏后：仅当业务字段（状态/评分/评论/听过时间）确有变化时写入 UPDATE 审计快照
CREATE TRIGGER trg_collection_au
AFTER UPDATE ON collection_record
FOR EACH ROW
BEGIN
  IF NOT (
    OLD.status <=> NEW.status
    AND OLD.rating <=> NEW.rating
    AND OLD.review <=> NEW.review
    AND OLD.listened_at <=> NEW.listened_at
  ) THEN
    INSERT INTO collection_history(user_id, album_id, operation, old_data, new_data)
    VALUES (
      NEW.user_id,
      NEW.album_id,
      'UPDATE',
      JSON_OBJECT(
        'status', OLD.status,
        'rating', OLD.rating,
        'review', OLD.review,
        'added_at', DATE_FORMAT(OLD.added_at, '%Y-%m-%d %H:%i:%s'),
        'listened_at', IF(OLD.listened_at IS NULL, NULL, DATE_FORMAT(OLD.listened_at, '%Y-%m-%d %H:%i:%s'))
      ),
      JSON_OBJECT(
        'status', NEW.status,
        'rating', NEW.rating,
        'review', NEW.review,
        'added_at', DATE_FORMAT(NEW.added_at, '%Y-%m-%d %H:%i:%s'),
        'listened_at', IF(NEW.listened_at IS NULL, NULL, DATE_FORMAT(NEW.listened_at, '%Y-%m-%d %H:%i:%s'))
      )
    );
  END IF;
END$$

-- 5. 删除收藏后：写入 DELETE 审计快照（无外键约束，删除后历史仍保留）
CREATE TRIGGER trg_collection_ad
AFTER DELETE ON collection_record
FOR EACH ROW
BEGIN
  INSERT INTO collection_history(user_id, album_id, operation, old_data, new_data)
  VALUES (
    OLD.user_id,
    OLD.album_id,
    'DELETE',
    JSON_OBJECT(
      'status', OLD.status,
      'rating', OLD.rating,
      'review', OLD.review,
      'added_at', DATE_FORMAT(OLD.added_at, '%Y-%m-%d %H:%i:%s'),
      'listened_at', IF(OLD.listened_at IS NULL, NULL, DATE_FORMAT(OLD.listened_at, '%Y-%m-%d %H:%i:%s'))
    ),
    NULL
  );
END$$

-- ----------------------------------------------------------------------------
-- 二、存储过程：收藏维护、清单追加与顺序交换
-- ----------------------------------------------------------------------------

-- 1. 统一收藏维护入口：新增或更新收藏，严格校验想听/听过与 0–10（0.5 步进）评分一致性
--    不自行 COMMIT，便于调用者与专辑导入等步骤组合在同一事务中
CREATE PROCEDURE sp_set_collection(
  IN p_user_id BIGINT,
  IN p_album_id BIGINT,
  IN p_status VARCHAR(16),
  IN p_rating DECIMAL(3,1),
  IN p_review TEXT
)
BEGIN
  DECLARE v_now DATETIME DEFAULT CURRENT_TIMESTAMP;

  IF p_status IS NULL OR p_status NOT IN ('wish', 'listened') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '收藏状态必须为 wish（想听）或 listened（听过）';
  END IF;

  IF p_rating IS NOT NULL THEN
    IF p_status <> 'listened' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '想听（wish）状态不允许评分，请先标记为听过（listened）';
    END IF;
    IF p_rating < 0.0 OR p_rating > 10.0 OR MOD(p_rating * 10, 5) <> 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '评分必须为 0.0 至 10.0 之间、以 0.5 为步进的数值';
    END IF;
  END IF;

  INSERT INTO collection_record(user_id, album_id, status, rating, review, listened_at)
  VALUES (
    p_user_id,
    p_album_id,
    p_status,
    CASE WHEN p_status = 'wish' THEN NULL ELSE p_rating END,
    p_review,
    CASE WHEN p_status = 'listened' THEN v_now ELSE NULL END
  )
  ON DUPLICATE KEY UPDATE
    status = VALUES(status),
    rating = CASE WHEN VALUES(status) = 'wish' THEN NULL ELSE VALUES(rating) END,
    review = VALUES(review),
    listened_at = CASE
      WHEN VALUES(status) = 'wish' THEN NULL
      ELSE COALESCE(collection_record.listened_at, v_now)
    END;
END$$

-- 2. 向专题清单末尾追加专辑（同时校验清单所有权）
CREATE PROCEDURE sp_add_album_to_list(
  IN p_user_id BIGINT,
  IN p_list_id BIGINT,
  IN p_album_id BIGINT
)
BEGIN
  DECLARE v_owner BIGINT;
  DECLARE v_next_order INT;

  SELECT user_id INTO v_owner
  FROM album_list
  WHERE list_id = p_list_id
  FOR UPDATE;

  IF v_owner IS NULL OR v_owner <> p_user_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '无权操作该专题清单或清单不存在';
  END IF;

  SELECT COALESCE(MAX(display_order), 0) + 1 INTO v_next_order
  FROM album_list_item
  WHERE list_id = p_list_id;

  INSERT INTO album_list_item(list_id, album_id, display_order)
  VALUES (p_list_id, p_album_id, v_next_order);
END$$

-- 3. 原子交换专题清单内两张专辑的展示顺序
--    MySQL 不支持 DEFERRABLE UNIQUE 约束，因此使用临时正整数槽位 (MAX+1) 在事务内完成三步无冲突交换
CREATE PROCEDURE sp_swap_list_items(
  IN p_user_id BIGINT,
  IN p_list_id BIGINT,
  IN p_album_id_a BIGINT,
  IN p_album_id_b BIGINT
)
BEGIN
  DECLARE v_owner BIGINT;
  DECLARE v_order_a INT;
  DECLARE v_order_b INT;
  DECLARE v_temp_order INT;

  SELECT user_id INTO v_owner
  FROM album_list
  WHERE list_id = p_list_id
  FOR UPDATE;

  IF v_owner IS NULL OR v_owner <> p_user_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '无权操作该专题清单或清单不存在';
  END IF;

  IF p_album_id_a = p_album_id_b THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '交换的两张专辑不能相同';
  END IF;

  SELECT display_order INTO v_order_a
  FROM album_list_item
  WHERE list_id = p_list_id AND album_id = p_album_id_a;

  SELECT display_order INTO v_order_b
  FROM album_list_item
  WHERE list_id = p_list_id AND album_id = p_album_id_b;

  IF v_order_a IS NULL OR v_order_b IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = '待交换的专辑不在该专题清单中';
  END IF;

  SELECT COALESCE(MAX(display_order), 0) + 1 INTO v_temp_order
  FROM album_list_item
  WHERE list_id = p_list_id;

  UPDATE album_list_item SET display_order = v_temp_order
  WHERE list_id = p_list_id AND album_id = p_album_id_a;

  UPDATE album_list_item SET display_order = v_order_a
  WHERE list_id = p_list_id AND album_id = p_album_id_b;

  UPDATE album_list_item SET display_order = v_order_b
  WHERE list_id = p_list_id AND album_id = p_album_id_a;
END$$

-- ----------------------------------------------------------------------------
-- 三、辅助存储函数：统计计算
-- ----------------------------------------------------------------------------

-- 计算某用户已评分收藏的平均分（忽略未评分记录）
CREATE FUNCTION fn_user_avg_rating(p_user_id BIGINT)
RETURNS DECIMAL(4,2)
READS SQL DATA
BEGIN
  DECLARE v_avg DECIMAL(4,2);
  SELECT ROUND(AVG(rating), 2) INTO v_avg
  FROM collection_record
  WHERE user_id = p_user_id AND rating IS NOT NULL;
  RETURN v_avg;
END$$

-- 计算某专辑已录入曲目的总时长（秒）
CREATE FUNCTION fn_album_duration_sec(p_album_id BIGINT)
RETURNS INT
READS SQL DATA
BEGIN
  DECLARE v_total INT;
  SELECT COALESCE(SUM(duration_sec), 0) INTO v_total
  FROM album_song
  WHERE album_id = p_album_id;
  RETURN v_total;
END$$

DELIMITER ;

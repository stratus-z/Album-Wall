-- ============================================================================
-- Album Wall 触发器、存储过程与辅助函数（PostgreSQL 16/17 原生 SQL / PL/pgSQL）
-- 先执行 01_schema.sql，再执行本文件。
-- ============================================================================

BEGIN;
SET LOCAL search_path = album_wall, public;

-- ----------------------------------------------------------------------------
-- 一、触发器函数与触发器：跨表复用更新时间、收藏状态补齐、JSONB 差集审计
-- ----------------------------------------------------------------------------

-- 1. 通用 updated_at 触发器函数（PostgreSQL 支持跨 6 张实体表复用同一函数）
CREATE OR REPLACE FUNCTION touch_updated_at() RETURNS trigger
LANGUAGE plpgsql SET search_path = album_wall, pg_temp AS $$
BEGIN
  NEW.updated_at := CURRENT_TIMESTAMP;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_user_updated ON app_user;
CREATE TRIGGER trg_user_updated BEFORE UPDATE ON app_user FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

DROP TRIGGER IF EXISTS trg_artist_updated ON artist;
CREATE TRIGGER trg_artist_updated BEFORE UPDATE ON artist FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

DROP TRIGGER IF EXISTS trg_album_updated ON album;
CREATE TRIGGER trg_album_updated BEFORE UPDATE ON album FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

DROP TRIGGER IF EXISTS trg_label_updated ON record_label;
CREATE TRIGGER trg_label_updated BEFORE UPDATE ON record_label FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

DROP TRIGGER IF EXISTS trg_song_updated ON song;
CREATE TRIGGER trg_song_updated BEFORE UPDATE ON song FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

DROP TRIGGER IF EXISTS trg_list_updated ON album_list;
CREATE TRIGGER trg_list_updated BEFORE UPDATE ON album_list FOR EACH ROW EXECUTE FUNCTION touch_updated_at();

-- 2. 收藏状态维护触发器：标记为 listened 且缺失 listened_at 时自动补齐当前时刻
CREATE OR REPLACE FUNCTION maintain_collection_state() RETURNS trigger
LANGUAGE plpgsql SET search_path = album_wall, pg_temp AS $$
BEGIN
  IF NEW.status = 'listened' AND NEW.listened_at IS NULL THEN
    NEW.listened_at := CURRENT_TIMESTAMP;
  END IF;
  NEW.updated_at := CURRENT_TIMESTAMP;
  -- wish 携带评分/听过时间或评分越界由表级 CHECK 约束严格拒绝，不静默吞错
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_collection_state ON collection_record;
CREATE TRIGGER trg_collection_state
BEFORE INSERT OR UPDATE ON collection_record
FOR EACH ROW EXECUTE FUNCTION maintain_collection_state();

-- 3. 收藏审计触发器：基于 PostgreSQL JSONB 键差集，仅在业务字段确有变化时写入快照
CREATE OR REPLACE FUNCTION audit_collection() RETURNS trigger
LANGUAGE plpgsql SET search_path = album_wall, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO collection_history(user_id, album_id, operation, old_data, new_data)
    VALUES (NEW.user_id, NEW.album_id, 'INSERT', NULL, to_jsonb(NEW));
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO collection_history(user_id, album_id, operation, old_data, new_data)
    VALUES (OLD.user_id, OLD.album_id, 'DELETE', to_jsonb(OLD), NULL);
    RETURN OLD;
  ELSE
    IF (to_jsonb(OLD) - 'updated_at') IS DISTINCT FROM (to_jsonb(NEW) - 'updated_at') THEN
      INSERT INTO collection_history(user_id, album_id, operation, old_data, new_data)
      VALUES (NEW.user_id, NEW.album_id, 'UPDATE', to_jsonb(OLD), to_jsonb(NEW));
    END IF;
    RETURN NEW;
  END IF;
END;
$$;

DROP TRIGGER IF EXISTS trg_collection_audit ON collection_record;
CREATE TRIGGER trg_collection_audit
AFTER INSERT OR UPDATE OR DELETE ON collection_record
FOR EACH ROW EXECUTE FUNCTION audit_collection();

-- ----------------------------------------------------------------------------
-- 二、存储过程：收藏维护、清单追加与基于 DEFERRABLE 约束的原子换序
-- ----------------------------------------------------------------------------

-- 1. 统一收藏维护入口：显式 ON CONFLICT (user_id, album_id) upsert，不自行 COMMIT
CREATE OR REPLACE PROCEDURE set_collection(
  p_user_id bigint,
  p_album_id bigint,
  p_status text,
  p_rating numeric DEFAULT NULL,
  p_review text DEFAULT NULL
) LANGUAGE plpgsql SET search_path = album_wall, pg_temp AS $$
DECLARE
  v_rating numeric(3,1);
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('wish', 'listened') THEN
    RAISE EXCEPTION '收藏状态必须为 wish（想听）或 listened（听过）' USING ERRCODE = '22023';
  END IF;

  IF p_rating IS NOT NULL THEN
    IF p_status <> 'listened' THEN
      RAISE EXCEPTION '想听（wish）状态不允许评分，请先标记为听过（listened）' USING ERRCODE = '22023';
    END IF;
    IF p_rating < 0.0 OR p_rating > 10.0 OR MOD(p_rating * 10, 5) <> 0 THEN
      RAISE EXCEPTION '评分必须为 0.0 至 10.0 之间、以 0.5 为步进的数值' USING ERRCODE = '22023';
    END IF;
    v_rating := p_rating::numeric(3,1);
  ELSE
    v_rating := NULL;
  END IF;

  INSERT INTO collection_record(user_id, album_id, status, rating, review, listened_at)
  VALUES (
    p_user_id,
    p_album_id,
    p_status,
    CASE WHEN p_status = 'wish' THEN NULL ELSE v_rating END,
    p_review,
    CASE WHEN p_status = 'listened' THEN CURRENT_TIMESTAMP ELSE NULL END
  )
  ON CONFLICT (user_id, album_id) DO UPDATE SET
    status = EXCLUDED.status,
    rating = CASE WHEN EXCLUDED.status = 'wish' THEN NULL ELSE EXCLUDED.rating END,
    review = EXCLUDED.review,
    listened_at = CASE
      WHEN EXCLUDED.status = 'wish' THEN NULL
      ELSE COALESCE(collection_record.listened_at, EXCLUDED.listened_at)
    END;
END;
$$;

-- 2. 向专题清单末尾追加专辑（行锁校验所有权）
CREATE OR REPLACE PROCEDURE add_album_to_list(
  p_user_id bigint,
  p_list_id bigint,
  p_album_id bigint
) LANGUAGE plpgsql SET search_path = album_wall, pg_temp AS $$
DECLARE
  v_owner bigint;
  v_next_order integer;
BEGIN
  SELECT user_id INTO v_owner
  FROM album_list
  WHERE list_id = p_list_id
  FOR UPDATE;

  IF v_owner IS NULL OR v_owner <> p_user_id THEN
    RAISE EXCEPTION '无权操作该专题清单或清单不存在' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(MAX(display_order), 0) + 1 INTO v_next_order
  FROM album_list_item
  WHERE list_id = p_list_id;

  INSERT INTO album_list_item(list_id, album_id, display_order)
  VALUES (p_list_id, p_album_id, v_next_order);
END;
$$;

-- 3. 原子交换专题清单内两张专辑的展示顺序
--    利用 PostgreSQL DEFERRABLE 延迟唯一约束，单条 UPDATE 直接交换，无须临时槽位
CREATE OR REPLACE PROCEDURE swap_list_items(
  p_user_id bigint,
  p_list_id bigint,
  p_album_id_a bigint,
  p_album_id_b bigint
) LANGUAGE plpgsql SET search_path = album_wall, pg_temp AS $$
DECLARE
  v_owner bigint;
  v_order_a integer;
  v_order_b integer;
BEGIN
  SELECT user_id INTO v_owner
  FROM album_list
  WHERE list_id = p_list_id
  FOR UPDATE;

  IF v_owner IS NULL OR v_owner <> p_user_id THEN
    RAISE EXCEPTION '无权操作该专题清单或清单不存在' USING ERRCODE = '22023';
  END IF;

  IF p_album_id_a = p_album_id_b THEN
    RAISE EXCEPTION '交换的两张专辑不能相同' USING ERRCODE = '22023';
  END IF;

  SELECT display_order INTO v_order_a
  FROM album_list_item
  WHERE list_id = p_list_id AND album_id = p_album_id_a;

  SELECT display_order INTO v_order_b
  FROM album_list_item
  WHERE list_id = p_list_id AND album_id = p_album_id_b;

  IF v_order_a IS NULL OR v_order_b IS NULL THEN
    RAISE EXCEPTION '待交换的专辑不在该专题清单中' USING ERRCODE = '22023';
  END IF;

  SET CONSTRAINTS album_list_item_order_unique DEFERRED;
  UPDATE album_list_item
  SET display_order = CASE album_id
    WHEN p_album_id_a THEN v_order_b
    WHEN p_album_id_b THEN v_order_a
  END
  WHERE list_id = p_list_id AND album_id IN (p_album_id_a, p_album_id_b);
  SET CONSTRAINTS album_list_item_order_unique IMMEDIATE;
END;
$$;

-- ----------------------------------------------------------------------------
-- 三、辅助存储函数：统计计算
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION fn_user_avg_rating(p_user_id bigint)
RETURNS numeric(4,2)
LANGUAGE sql STABLE SET search_path = album_wall, pg_temp AS $$
  SELECT ROUND(AVG(rating), 2)::numeric(4,2)
  FROM collection_record
  WHERE user_id = p_user_id AND rating IS NOT NULL;
$$;

CREATE OR REPLACE FUNCTION fn_album_duration_sec(p_album_id bigint)
RETURNS integer
LANGUAGE sql STABLE SET search_path = album_wall, pg_temp AS $$
  SELECT COALESCE(SUM(duration_sec), 0)::integer
  FROM album_song
  WHERE album_id = p_album_id;
$$;

COMMIT;

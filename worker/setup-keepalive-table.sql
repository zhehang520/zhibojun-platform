-- ============================================================
-- 植播君 Supabase 保活表
-- 在 Supabase Dashboard -> SQL Editor 中执行
-- ============================================================

-- 1. 创建保活表（记录每次心跳，产生真实数据库写入活动）
CREATE TABLE IF NOT EXISTS public.keepalive (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pinged_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  source TEXT NOT NULL DEFAULT 'cloudflare-worker-cron'
);

-- 2. 启用行级安全（RLS）
ALTER TABLE public.keepalive ENABLE ROW LEVEL SECURITY;

-- 3. 拒绝所有直接访问（service_role 自动绕过 RLS，仍可写入）
--    这样 anon/authenticated 用户无法读写此表，只有 service_role 能操作
CREATE POLICY "keepalive_disable_all"
  ON public.keepalive
  FOR ALL
  USING (false)
  WITH CHECK (false);

-- 4. 清理旧数据（只保留最近 30 天，避免表无限增长）
DELETE FROM public.keepalive
WHERE pinged_at < now() - interval '30 days';

-- 5. 验证
SELECT count(*) AS keepalive_rows FROM public.keepalive;

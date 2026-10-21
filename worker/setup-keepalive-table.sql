-- ============================================================
-- 植播君 Supabase 保活表
-- 在 Supabase Dashboard -> SQL Editor 中执行
--
-- 【重要】Supabase 自 2026-10-30 起，public schema 中新建的表
-- 不再自动获得 Data API 权限，必须显式 GRANT，否则 PostgREST
-- 访问会返回 "permission denied"。
-- 本脚本已包含显式 GRANT，可安全重复执行。
-- ============================================================

-- 1. 创建保活表（记录每次心跳，产生真实数据库写入活动）
CREATE TABLE IF NOT EXISTS public.keepalive (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  pinged_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  source TEXT NOT NULL DEFAULT 'cloudflare-worker-cron'
);

-- 2. 显式授权（2026-10-30 新策略要求）
--    仅授权 service_role，保活 Worker 用它写入。
--    不授权 anon / authenticated，此表对普通用户完全不可见。
GRANT SELECT, INSERT, UPDATE, DELETE ON public.keepalive TO service_role;

-- 防御性回收（如果之前被默认授予过，这里收回）
REVOKE ALL ON public.keepalive FROM anon;
REVOKE ALL ON public.keepalive FROM authenticated;

-- 3. 启用行级安全（双保险，即使误授权也不会泄露数据）
ALTER TABLE public.keepalive ENABLE ROW LEVEL SECURITY;

-- 4. 拒绝所有普通角色访问（service_role 拥有 BYPASSRLS，不受影响）
DROP POLICY IF EXISTS "keepalive_disable_all" ON public.keepalive;
CREATE POLICY "keepalive_disable_all"
  ON public.keepalive
  FOR ALL
  TO anon, authenticated
  USING (false)
  WITH CHECK (false);

-- 5. 清理旧数据（只保留最近 30 天，避免表无限增长）
DELETE FROM public.keepalive
WHERE pinged_at < now() - interval '30 days';

-- 6. 验证：应看到 service_role 拥有 SELECT/INSERT/UPDATE/DELETE
SELECT grantee, privilege_type
FROM information_schema.role_table_grants
WHERE table_schema = 'public'
  AND table_name = 'keepalive'
ORDER BY grantee, privilege_type;

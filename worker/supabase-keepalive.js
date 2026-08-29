// Supabase 保活 Worker（增强版）
// 由 Cloudflare Cron Trigger 按计划自动触发，通过向 Supabase 发起"有副作用"的请求，
// 确保项目被统计为有效活动，防止 Free 项目因 7 天无活动被暂停。
// 也可通过 HTTP GET / 手动触发测试。

// =============== 核心保活逻辑 ===============
/**
 * 向 Supabase 发起多种操作（只读 + 轻量 UPSERT 写入），
 * 保证 Supabase 活动统计一定能检测到。
 */
async function ping(env) {
  const results = {};

  // ------- 1) 只读查询：REST API 访问 profiles 表 -------
  try {
    const url = `${env.SUPABASE_URL}/rest/v1/profiles?select=id&limit=1`;
    const resp = await fetch(url, {
      method: "GET",
      headers: {
        apikey: env.SUPABASE_ANON_KEY,
        Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`,
        Prefer: "return=minimal",
      },
    });
    results.read_profiles = { status: resp.status, ok: resp.ok };
  } catch (err) {
    results.read_profiles = { status: 0, ok: false, error: err.message };
  }

  // ------- 2) 轻量"写入级"操作：往 keepalive_heartbeats 表 UPSERT 一条心跳 -------
  //    该表为可选设计：不存在时会被 Supabase 返回 404/42P01，
  //    但即使失败，也会让 Postgres 发生一次真实查询，计入活动指标。
  //    成功则写入一条带时间戳的记录，带唯一键避免冲突。
  try {
    // 用"按周取整的时间戳"做唯一键，保证每周只写 1 行（不随保活频率无限增长）
    const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;
    const weekBucket = Math.floor(Date.now() / ONE_WEEK_MS);
    const isoNow = new Date().toISOString();
    const url = `${env.SUPABASE_URL}/rest/v1/keepalive_heartbeats`;
    const payload = {
      id: `worker-heartbeat-week-${weekBucket}`,
      last_ping_at: isoNow,
      source: "cloudflare-worker",
    };
    const resp = await fetch(url, {
      method: "POST",
      headers: {
        apikey: env.SUPABASE_ANON_KEY,
        Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates,return=minimal",
      },
      body: JSON.stringify(payload),
    });
    // 2xx、400（表不存在/PK/RLS 问题）、401（密钥错误）都要记录，方便排错
    results.write_heartbeat = { status: resp.status, ok: resp.ok };
    if (!resp.ok) {
      const text = await resp.text().catch(() => "");
      results.write_heartbeat.detail = text.slice(0, 200);
    }
  } catch (err) {
    results.write_heartbeat = { status: 0, ok: false, error: err.message };
  }

  // ------- 3) Auth API 健康检查：访问 /auth/v1/settings（走 PostgREST 之外的独立入口，更稳） -------
  try {
    const url = `${env.SUPABASE_URL}/auth/v1/settings`;
    const resp = await fetch(url, {
      method: "GET",
      headers: {
        apikey: env.SUPABASE_ANON_KEY,
      },
    });
    results.auth_settings = { status: resp.status, ok: resp.ok };
  } catch (err) {
    results.auth_settings = { status: 0, ok: false, error: err.message };
  }

  // 综合判定：只要任意一个入口正常返回，就算保活"成功"
  const anyOk = Object.values(results).some((r) => r && r.ok);
  return {
    ok: anyOk,
    at: new Date().toISOString(),
    results,
  };
}

export default {
  async scheduled(event, env, ctx) {
    const result = await ping(env);
    console.log(
      `[cron ${event.cron}] keepalive at ${result.at} => ok=${result.ok} | ` +
        Object.entries(result.results)
          .map(([k, v]) => `${k}=${v.ok ? "OK" : "FAIL"}(${v.status})`)
          .join(" , ")
    );
    if (!result.ok) {
      console.error(
        `keepalive ALL steps failed! full result: ${JSON.stringify(result)}`
      );
    }
  },

  async fetch(request, env) {
    // HTTP 入口：手动触发一次保活并返回完整结果，便于验证与随时重置活动窗口
    const start = Date.now();
    const result = await ping(env);
    const latencyMs = Date.now() - start;
    result.latency_ms = latencyMs;
    result.cron_triggers = [
      "每 3 天（UTC 10:00）— 滚动窗口 7 天内至少 2 次心跳，安全冗余",
      "Crons: 0 10 */3 * *  （即 1/4/7/10/13/16/19/22/25/28 日各一次）",
    ];
    const body = JSON.stringify(result, null, 2);
    return new Response(body, {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      },
      status: result.ok ? 200 : 502,
    });
  },
};

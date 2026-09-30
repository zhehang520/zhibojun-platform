// Supabase 保活 Worker（写入版）
// 由 Cloudflare Cron Trigger 每天自动触发，通过向 Supabase 执行真实数据库写入，
// 确保项目被统计为有效活动，防止 Free 项目因 7 天无活动被暂停。
// 也可通过 HTTP GET / 手动触发测试。

// =============== 核心保活逻辑 ===============
async function ping(env) {
  const results = {};

  // 1) 数据库写入（关键！真实 INSERT 才会被 Supabase 计入活动）
  try {
    const url = `${env.SUPABASE_URL}/rest/v1/keepalive`;
    const resp = await fetch(url, {
      method: "POST",
      headers: {
        apikey: env.SUPABASE_SERVICE_ROLE_KEY,
        Authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify({ source: "cloudflare-worker-cron" }),
    });
    results.db_insert = { status: resp.status, ok: resp.ok };
  } catch (err) {
    results.db_insert = { status: 0, ok: false, error: err.message };
  }

  // 2) REST API 读 profiles 表（辅助验证 PostgREST 正常）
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

  // 3) Auth API 健康检查（辅助验证 GoTrue 正常）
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

  // 只要数据库写入成功，就算保活成功
  const dbOk = results.db_insert && results.db_insert.ok;
  return {
    ok: dbOk,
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
        `keepalive DB INSERT failed! full result: ${JSON.stringify(result)}`
      );
    }
  },

  async fetch(request, env) {
    const start = Date.now();
    const result = await ping(env);
    result.latency_ms = Date.now() - start;
    result.cron_triggers = [
      "每天 UTC 10:00 触发（北京时间 18:00）",
      "Cron: 0 10 * * *",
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

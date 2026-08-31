// Supabase 保活 Worker（增强版）
// 由 Cloudflare Cron Trigger 每 3 天自动触发，通过向 Supabase 发起两个独立入口的有效请求，
// 确保项目被统计为有效活动，防止 Free 项目因 7 天无活动被暂停。
// 也可通过 HTTP GET / 手动触发测试。

// =============== 核心保活逻辑 ===============
async function ping(env) {
  const results = {};

  // 1) REST API 读 profiles 表（PostgREST 入口）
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

  // 2) Auth API 健康检查（GoTrue 入口，独立于 PostgREST）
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
    const start = Date.now();
    const result = await ping(env);
    result.latency_ms = Date.now() - start;
    result.cron_triggers = [
      "每 3 天 UTC 10:00 触发（7 天窗口内至少 2 次心跳）",
      "Cron: 0 10 */3 * *",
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

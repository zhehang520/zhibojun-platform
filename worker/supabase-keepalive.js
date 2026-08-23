// Supabase 保活 Worker
// 每周由 Cloudflare Cron Trigger 自动触发一次，请求 Supabase REST API，防止 Free 项目因 7 天无活动被暂停。
// 也可通过 HTTP GET / 手动触发测试。

async function ping(env) {
  const url = `${env.SUPABASE_URL}/rest/v1/profiles?select=id&limit=0`;
  try {
    const resp = await fetch(url, {
      headers: {
        apikey: env.SUPABASE_ANON_KEY,
        Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`,
      },
    });
    return { status: resp.status, ok: resp.ok };
  } catch (err) {
    return { status: 0, ok: false, error: err.message };
  }
}

export default {
  async scheduled(event, env, ctx) {
    const result = await ping(env);
    console.log(`keepalive ping -> HTTP ${result.status}`);
    if (!result.ok) console.error(`keepalive failed:`, result.error || result.status);
  },

  async fetch(request, env) {
    // HTTP 入口：方便手动测试
    const result = await ping(env);
    const body = JSON.stringify(result);
    return new Response(body, {
      headers: { "Content-Type": "application/json" },
      status: result.ok ? 200 : 502,
    });
  },
};

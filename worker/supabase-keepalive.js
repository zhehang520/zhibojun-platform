// Supabase 保活 Worker
// 每周由 Cloudflare Cron Trigger 自动触发一次，请求 Supabase REST API，防止 Free 项目因 7 天无活动被暂停。

export default {
  async scheduled(event, env, ctx) {
    const url = `${env.SUPABASE_URL}/rest/v1/profiles?select=id&limit=0`;
    try {
      const resp = await fetch(url, {
        headers: {
          apikey: env.SUPABASE_ANON_KEY,
          Authorization: `Bearer ${env.SUPABASE_ANON_KEY}`,
        },
      });
      console.log(`keepalive ping -> HTTP ${resp.status}`);
      if (!resp.ok) {
        console.error(`unexpected status: ${resp.status}`);
      }
    } catch (err) {
      console.error('keepalive failed:', err.message);
    }
  },
};

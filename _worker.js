// Cloudflare Pages Advanced Mode Worker（零依赖）
// 用 Pages Advanced Mode 内置的 env.ASSETS.fetch() 提供静态资源 + SPA 回退，
// 不依赖任何 npm 包。同时暴露 /api/ping 保活验证入口。
//
// Cron 定时心跳仍由独立 Worker "zhibojun-keepalive" 承担
// （Pages Advanced Mode 不支持 scheduled 绑定，所以 Cron 必须留在独立 Worker）

// ---------- 核心保活逻辑（与 worker/supabase-keepalive.js 一致，无 keepalive_heartbeats 引用） ----------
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

// ---------- SPA 静态资源托管：精确命中文/后缀文件 -> ASSETS.fetch，否则回退 index.html ----------
async function serveAssetOrSpa(request, env) {
  const method = request.method;
  if (method !== "GET" && method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  const url = new URL(request.url);
  const pathname = url.pathname; // 总是以 "/" 开头

  // (a) 先尝试按原始路径取静态资源
  let resp = await env.ASSETS.fetch(request.url, {
    method: request.method,
    headers: request.headers,
    redirect: "manual",
  });

  // (b) 如果找不到（404 或 404 类响应）且路径不带扩展名（SPA 路由），回退 index.html
  const lastSeg = pathname.split("/").pop(); // 空串表示末尾是 "/"
  const looksLikeSpaRoute = !lastSeg || !lastSeg.includes(".");
  if (resp && resp.status === 404 && looksLikeSpaRoute) {
    const idxUrl = new URL("/index.html", url.origin).toString();
    resp = await env.ASSETS.fetch(idxUrl, {
      method: request.method,
      headers: request.headers,
    });
  }
  return resp;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 1) /api/ping  —— 保活验证 HTTP 入口
    if (url.pathname === "/api/ping" || url.pathname === "/api/ping/") {
      const start = Date.now();
      if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
        const body = JSON.stringify(
          {
            ok: false,
            at: new Date().toISOString(),
            error:
              "缺少环境变量 SUPABASE_URL / SUPABASE_ANON_KEY。请到 Cloudflare Dashboard -> Workers & Pages -> zhibojun-platform -> Settings -> Environment variables 添加【生产】环境变量（键名与值与独立 Worker zhibojun-keepalive 保持一致），然后重新部署。",
          },
          null,
          2
        );
        return new Response(body, {
          status: 500,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
          },
        });
      }
      const result = await ping(env);
      result.latency_ms = Date.now() - start;
      result.cron_triggers = [
        "Cron 保活由独立 Worker zhibojun-keepalive 承担：每 3 天 UTC 10:00 触发（北京时间 18:00）",
        "Cron: 0 10 */3 * *",
      ];
      result.note =
        "这是 Pages Advanced Mode 暴露的 HTTP 验证入口，方便国内网络直接访问。" +
        "真实定时心跳由独立 Worker zhibojun-keepalive 通过 Cron Trigger 执行，两者 ping() 逻辑完全一致，" +
        "均已移除 keepalive_heartbeats 表引用，只保留 read_profiles + auth_settings 两个有效入口。";
      const body = JSON.stringify(result, null, 2);
      return new Response(body, {
        status: result.ok ? 200 : 502,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
        },
      });
    }

    // 2) /api/* 其它路径 404
    if (url.pathname.startsWith("/api/")) {
      return new Response(
        JSON.stringify({ error: "Not Found" }, null, 2),
        {
          status: 404,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
          },
        }
      );
    }

    // 3) 其他一切路径：静态资源托管 + SPA 回退
    return serveAssetOrSpa(request, env);
  },
};

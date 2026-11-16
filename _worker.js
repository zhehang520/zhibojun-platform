// Cloudflare Pages Advanced Mode Worker（零依赖）
// 用 Pages Advanced Mode 内置的 env.ASSETS.fetch() 提供静态资源 + SPA 回退，
// 不依赖任何 npm 包。同时暴露 /api/ping 保活验证入口。
//
// Cron 定时心跳仍由独立 Worker "zhibojun-keepalive" 承担
// （Pages Advanced Mode 不支持 scheduled 绑定，所以 Cron 必须留在独立 Worker）

// ---------- 核心保活逻辑（与 worker/supabase-keepalive.js 一致） ----------
async function ping(env) {
  const results = {};

  // 1) 数据库写入（关键！真实 INSERT 才会被 Supabase 计入活动）
  if (env.SUPABASE_SERVICE_ROLE_KEY) {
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
        body: JSON.stringify({ source: "pages-api-ping" }),
      });
      results.db_insert = { status: resp.status, ok: resp.ok };
    } catch (err) {
      results.db_insert = { status: 0, ok: false, error: err.message };
    }
  } else {
    results.db_insert = { status: 0, ok: false, error: "SUPABASE_SERVICE_ROLE_KEY 未配置" };
  }

  // 2) REST API 读 profiles 表（PostgREST 入口，辅助验证）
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

  // 3) Auth API 健康检查（GoTrue 入口，辅助验证）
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

// ---------- SPA 静态资源托管：精确命中文/后缀文件 -> ASSETS.fetch，否则回退 index.html ----------
async function serveAssetOrSpa(request, env) {
  const method = request.method;
  if (method !== "GET" && method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  const url = new URL(request.url);
  const pathname = url.pathname;

  let resp = await env.ASSETS.fetch(request.url, {
    method: request.method,
    headers: request.headers,
    redirect: "manual",
  });

  const lastSeg = pathname.split("/").pop();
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

// ---------- Supabase 同源反向代理 ----------
// 前端不再直连 *.supabase.co（国内网络常被阻断，报 "Failed to fetch"），
// 改为访问本站 /sb/* ，由 Worker 转发到 Supabase。
const SUPABASE_ORIGIN = "https://nfrywmzignqrooftuaol.supabase.co";

async function proxyToSupabase(request, url) {
  const restPath = url.pathname.replace(/^\/sb/, "");
  const target = SUPABASE_ORIGIN + restPath + url.search;

  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("cf-connecting-ip");
  headers.delete("cf-ray");
  headers.delete("cf-ipcountry");

  const init = {
    method: request.method,
    headers,
    redirect: "manual",
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = await request.arrayBuffer();
  }

  const resp = await fetch(target, init);
  const respHeaders = new Headers(resp.headers);
  respHeaders.delete("content-encoding");
  respHeaders.delete("content-length");

  return new Response(resp.body, {
    status: resp.status,
    statusText: resp.statusText,
    headers: respHeaders,
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 0) /sb/*  —— Supabase 同源代理入口
    if (url.pathname === "/sb" || url.pathname.startsWith("/sb/")) {
      try {
        return await proxyToSupabase(request, url);
      } catch (err) {
        return new Response(
          JSON.stringify({ error: "Supabase proxy failed", detail: err.message }, null, 2),
          { status: 502, headers: { "Content-Type": "application/json; charset=utf-8" } }
        );
      }
    }

    // 1) /api/ping  —— 保活验证 HTTP 入口
    if (url.pathname === "/api/ping" || url.pathname === "/api/ping/") {
      const start = Date.now();
      if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) {
        const body = JSON.stringify(
          {
            ok: false,
            at: new Date().toISOString(),
            error:
              "缺少环境变量 SUPABASE_URL / SUPABASE_ANON_KEY。请到 Cloudflare Dashboard -> Workers & Pages -> zhibojun-platform -> Settings -> Environment variables 添加【生产】环境变量，然后重新部署。",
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
        "Cron 保活由独立 Worker zhibojun-keepalive 承担：每天 UTC 10:00 触发（北京时间 18:00）",
        "Cron: 0 10 * * *",
      ];
      result.note =
        "这是 Pages Advanced Mode 暴露的 HTTP 验证入口，方便国内网络直接访问。" +
        "真实定时心跳由独立 Worker zhibojun-keepalive 通过 Cron Trigger 执行。" +
        "保活核心是 db_insert：向 keepalive 表写入一条记录，产生真实数据库活动，防止 Supabase Free 项目被暂停。";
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

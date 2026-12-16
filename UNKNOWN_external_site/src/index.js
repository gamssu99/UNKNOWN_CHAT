// UNKNOWN 우주 교신 · 외부 사이트 서버 (Cloudflare Worker)
// - 화면 파일(public 폴더)은 Cloudflare가 그대로 제공한다.
// - /api/chat 만 이 파일이 처리한다: 화면이 만든 대화를 Gemini API로 보내고 답장 글을 돌려준다.
// - API 키는 Cloudflare의 비밀값(GEMINI_API_KEY)에만 있고, 브라우저로는 절대 보내지 않는다.

const MAX_MESSAGES = 40;       // 한 번에 받을 수 있는 메시지 수
const MAX_CHARS = 60000;       // 한 번에 받을 수 있는 전체 글자 수 (남용 방지)
const MAX_OUTPUT_TOKENS = 4096; // 답장 최대 길이 (생각 과정에 쓰이는 몫까지 포함)
const FIRST_TIMEOUT_MS = 12000; // 첫 모델이 이 시간 안에 답하지 않으면 다음 모델로 넘어간다
const LAST_TIMEOUT_MS = 30000;  // 마지막 모델은 조금 더 기다린다

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/api/chat") {
      if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
      return handleChat(request, env);
    }
    if (url.pathname === "/api/health") {
      return json({ ok: true, key: Boolean(env.GEMINI_API_KEY), model: env.GEMINI_MODEL || null });
    }
    if (url.pathname === "/api/test") {
      // 진단용: 각 모델에 "안녕"을 보내 보고 결과와 Google의 오류 문구만 돌려준다. 키는 절대 돌려주지 않는다.
      if (!env.GEMINI_API_KEY) return json({ key: false });
      const out = [];
      const models = modelList(env);
      for (const model of models) {
        const r = await callGemini(env, model, [{ role: "user", parts: [{ text: "한 문장으로 인사해 줘." }] }], timeoutFor(models, model));
        out.push({ model, ok: Boolean(r.text), status: r.status || 200, reply: r.text ? r.text.slice(0, 60) : undefined, error: r.detail });
      }
      return json({ key: true, results: out });
    }
    return env.ASSETS.fetch(request);
  },
};

async function handleChat(request, env) {
  if (!env.GEMINI_API_KEY) return json({ error: "no_api_key" }, 500);

  let body;
  try { body = await request.json(); } catch { return json({ error: "bad_request" }, 400); }
  const messages = Array.isArray(body.messages) ? body.messages.slice(-MAX_MESSAGES) : [];
  const total = messages.reduce((n, m) => n + String((m && m.content) || "").length, 0);
  if (!messages.length || total > MAX_CHARS) return json({ error: "bad_request" }, 400);

  // 화면은 Claude 형식(user / assistant)으로 보낸다. Gemini 형식(user / model)으로 바꾼다.
  const contents = [];
  for (const m of messages) {
    const role = m && m.role === "assistant" ? "model" : "user";
    const text = String((m && m.content) || "").trim();
    if (!text) continue;
    const last = contents[contents.length - 1];
    if (last && last.role === role) last.parts[0].text += "\n" + text;
    else contents.push({ role, parts: [{ text }] });
  }
  if (!contents.length || contents[contents.length - 1].role !== "user") return json({ error: "bad_request" }, 400);

  // 첫 모델이 막히면(한도 초과, 모델 없음 등) 다음 모델로 한 번 더 시도한다.
  const models = modelList(env);

  let lastStatus = 0;
  for (const model of models) {
    const res = await callGemini(env, model, contents, timeoutFor(models, model));
    if (res.text) return json({ text: res.text, model });
    lastStatus = res.status;
    if (res.status === 400) break; // 요청 자체가 잘못된 경우는 다른 모델도 같다
  }
  if (lastStatus === 429) return json({ error: "rate_limited" }, 429);
  return json({ error: "upstream", status: lastStatus }, 502);
}

function modelList(env) {
  return [env.GEMINI_MODEL || "gemini-3.8-flash", env.GEMINI_FALLBACK_MODEL || "gemini-3.5-flash-lite"]
    .filter((m, i, a) => m && a.indexOf(m) === i);
}

function timeoutFor(models, model) {
  return model === models[models.length - 1] ? LAST_TIMEOUT_MS : FIRST_TIMEOUT_MS;
}

// Gemini 호출. 실패 원인별로 한 번씩 다른 방법을 시도한다.
// 1) 생각(thinking)을 짧게 하도록 요청 → 그 설정을 모델이 모르면(400) 설정 없이 다시
// 2) 키를 헤더로 보냄 → 인증 오류(401/403)면 주소 뒤 ?key= 로 다시
async function callGemini(env, model, contents, timeoutMs) {
  const base = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const key = String(env.GEMINI_API_KEY).trim();
  const tries = [
    { thinking: true, viaQuery: false },
    { thinking: false, viaQuery: false },
    { thinking: false, viaQuery: true },
  ];
  let last = { status: 502 };
  for (const t of tries) {
    if (t.thinking === false && !t.viaQuery && last.status !== 400 && last.status !== 0) continue;
    if (t.viaQuery && last.status !== 401 && last.status !== 403) continue;
    const generationConfig = { temperature: 0.9, maxOutputTokens: MAX_OUTPUT_TOKENS };
    if (t.thinking) generationConfig.thinkingConfig = { thinkingLevel: "low" };
    let res;
    try {
      res = await fetch(t.viaQuery ? `${base}?key=${encodeURIComponent(key)}` : base, {
        method: "POST",
        headers: t.viaQuery ? { "Content-Type": "application/json" } : { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ contents, generationConfig }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      if (e && e.name === "TimeoutError") return { status: 504, detail: "timeout" };
      last = { status: 502, detail: "network" };
      continue;
    }
    if (!res.ok) {
      const raw = await res.text().catch(() => "");
      let msg = raw;
      try { msg = JSON.parse(raw).error.message || raw; } catch {}
      console.log("Gemini error", model, res.status, String(msg).slice(0, 300));
      last = { status: res.status, detail: String(msg).slice(0, 300) };
      continue;
    }
    const data = await res.json().catch(() => ({}));
    const cand = data && data.candidates && data.candidates[0];
    const parts = (cand && cand.content && cand.content.parts) || [];
    const text = parts.filter((p) => !p.thought).map((p) => p.text || "").join("").trim();
    if (text) return { text };
    const why = (cand && cand.finishReason) || (data.promptFeedback && data.promptFeedback.blockReason) || "empty";
    console.log("Gemini empty", model, why);
    return { status: 502, detail: "empty reply: " + why };
  }
  return last;
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

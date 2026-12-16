// UNKNOWN 우주 교신 · 외부 사이트 서버 (Cloudflare Worker)
// - 화면 파일(public 폴더)은 Cloudflare가 그대로 제공한다.
// - /api/chat 만 이 파일이 처리한다: 화면이 만든 대화를 Gemini API로 보내고 답장 글을 돌려준다.
// - API 키는 Cloudflare의 비밀값(GEMINI_API_KEY)에만 있고, 브라우저로는 절대 보내지 않는다.

const MAX_MESSAGES = 40;       // 한 번에 받을 수 있는 메시지 수
const MAX_CHARS = 60000;       // 한 번에 받을 수 있는 전체 글자 수 (남용 방지)
const MAX_OUTPUT_TOKENS = 4096; // 답장 최대 길이 (생각 과정에 쓰이는 몫까지 포함)
const HEDGE_MS = 3500;         // 이 시간 안에 답이 없으면 기다리던 요청은 그대로 두고 다음 모델에도 동시에 묻는다
const CALL_TIMEOUT_MS = 20000; // 모델 하나를 기다리는 최대 시간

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
      const out = await Promise.all(modelList(env).map(async (model) => {
        const t = Date.now();
        const r = await callGemini(env, model, [{ role: "user", parts: [{ text: "한 문장으로 인사해 줘." }] }]);
        return { model, ok: Boolean(r.text), ms: Date.now() - t, status: r.status || 200, reply: r.text ? r.text.slice(0, 60) : undefined, error: r.detail };
      }));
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

  const res = await firstAnswer(env, modelList(env), contents);
  if (res.text) return json({ text: res.text, model: res.model });
  if (res.statuses.every((x) => x === 429)) return json({ error: "rate_limited" }, 429);
  return json({ error: "upstream", statuses: res.statuses }, 502);
}

// 모델 순서: 빠른 모델 → 예비 모델들
function modelList(env) {
  const extra = String(env.GEMINI_EXTRA_MODELS || "").split(",").map((m) => m.trim());
  return [env.GEMINI_MODEL || "gemini-3.5-flash-lite", env.GEMINI_FALLBACK_MODEL || "gemini-3.1-flash-lite", ...extra]
    .filter((m, i, a) => m && a.indexOf(m) === i);
}

// 첫 모델에 먼저 묻고, 실패하면 즉시 / 늦어지면 HEDGE_MS 뒤에 다음 모델에도 묻는다. 가장 먼저 온 답을 쓴다.
function firstAnswer(env, models, contents) {
  return new Promise((resolve) => {
    const stop = new AbortController();
    const statuses = [];
    let next = 0, done = false, timer = null;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stop.abort();
      resolve(r);
    };
    const start = () => {
      clearTimeout(timer);
      if (done || next >= models.length) return;
      const model = models[next++];
      if (next < models.length) timer = setTimeout(start, HEDGE_MS);
      callGemini(env, model, contents, stop.signal)
        .catch(() => ({ status: 502 }))
        .then((r) => {
          if (r.text) return finish({ text: r.text, model });
          if (done) return;
          statuses.push(r.status);
          if (statuses.length === models.length) finish({ statuses });
          else start();
        });
    };
    start();
  });
}

// Gemini 호출. 실패 원인별로 한 번씩 다른 방법을 시도한다.
// 1) 생각(thinking)을 짧게 하도록 요청 → 그 설정을 모델이 모르면(400) 설정 없이 다시
// 2) 키를 헤더로 보냄 → 인증 오류(401/403)면 주소 뒤 ?key= 로 다시
async function callGemini(env, model, contents, stopSignal) {
  const timeout = AbortSignal.timeout(CALL_TIMEOUT_MS);
  const signal = stopSignal ? AbortSignal.any([timeout, stopSignal]) : timeout;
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
    if (t.thinking) generationConfig.thinkingConfig = { thinkingLevel: model.includes("flash-lite") ? "minimal" : "low" };
    let res;
    try {
      res = await fetch(t.viaQuery ? `${base}?key=${encodeURIComponent(key)}` : base, {
        method: "POST",
        headers: t.viaQuery ? { "Content-Type": "application/json" } : { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ contents, generationConfig }),
        signal,
      });
    } catch (e) {
      if (signal.aborted) return { status: 504, detail: "timeout" };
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

// UNKNOWN 우주 교신 · 외부 사이트 서버 (Cloudflare Worker)
// - 화면 파일(public 폴더)은 Cloudflare가 그대로 제공한다.
// - /api/chat 만 이 파일이 처리한다: 화면이 만든 대화를 Gemini API로 보내고 답장 글을 돌려준다.
// - API 키는 Cloudflare의 비밀값(GEMINI_API_KEY)에만 있고, 브라우저로는 절대 보내지 않는다.

const MAX_MESSAGES = 40;       // 한 번에 받을 수 있는 메시지 수
const MAX_CHARS = 60000;       // 한 번에 받을 수 있는 전체 글자 수 (남용 방지)
const MAX_OUTPUT_TOKENS = 800; // 답장 최대 길이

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
  const models = [env.GEMINI_MODEL || "gemini-3.8-flash", env.GEMINI_FALLBACK_MODEL || "gemini-3.5-flash-lite"]
    .filter((m, i, a) => m && a.indexOf(m) === i);

  let lastStatus = 0;
  for (const model of models) {
    const res = await callGemini(env, model, contents);
    if (res.text) return json({ text: res.text, model });
    lastStatus = res.status;
    if (res.status === 400) break; // 요청 자체가 잘못된 경우는 다른 모델도 같다
  }
  if (lastStatus === 429) return json({ error: "rate_limited" }, 429);
  return json({ error: "upstream", status: lastStatus }, 502);
}

async function callGemini(env, model, contents) {
  const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  let res;
  try {
    res = await fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents,
        generationConfig: { temperature: 0.9, maxOutputTokens: MAX_OUTPUT_TOKENS },
      }),
    });
  } catch {
    return { status: 502 };
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    console.log("Gemini error", model, res.status, detail.slice(0, 300));
    return { status: res.status };
  }
  const data = await res.json().catch(() => ({}));
  const parts = (data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
  const text = parts.filter((p) => !p.thought).map((p) => p.text || "").join("").trim();
  return text ? { text } : { status: 502 };
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

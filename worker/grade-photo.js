/**
 * 사진 자동 채점 프록시 (Cloudflare Worker)
 * 엔드포인트: POST /api/grade-photo
 *
 * 환경변수 (Cloudflare 대시보드 또는 wrangler 로 설정. 코드에 넣지 않음)
 * - GEMINI_API_KEY   (Secret)  Google AI Studio 에서 발급한 키
 * - ALLOWED_ORIGINS  (Var)     허용할 웹앱 도메인, 쉼표로 구분
 *                              예: https://seavul82-design.github.io
 * - GEMINI_MODEL     (Var)     예: gemini-3.5-flash-lite  (바뀌면 여기만 수정)
 * - DAILY_LIMIT      (Var)     하루 전체 호출 상한, 기본 60
 * - MINUTE_LIMIT     (Var)     학생 1명당 분당 호출 상한, 기본 4
 * - USAGE            (KV 바인딩) 호출 횟수 저장소
 */

const MAX_BASE64_CHARS = 2_000_000; // 약 1.5MB (JPEG 바이너리 기준)
const TIMEOUT_MS = 25_000;
const STUDENTS = { s1: "중학교 1학년", s2: "중학교 1학년", s3: "초등학교 5학년" };
const SUBJECTS = ["수학", "영어", "국어", "과학", "사회", "역사"];

const RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    subject: { type: "STRING", enum: SUBJECTS },
    summary: { type: "STRING" },
    totalCount: { type: "INTEGER" },
    correctCount: { type: "INTEGER" },
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          no: { type: "STRING" },
          problem: { type: "STRING" },
          studentAnswer: { type: "STRING" },
          confidence: { type: "STRING", enum: ["높음", "보통", "낮음"] },
          result: { type: "STRING", enum: ["O", "△", "★"] },
          conceptCode: { type: "STRING" },
          explanation: { type: "STRING" },
          level: { type: "STRING", enum: ["L1", "L2", "L3"] },
          subject: { type: "STRING", enum: SUBJECTS },
          printedLevel: { type: "BOOLEAN" }
        },
        required: ["no", "problem", "studentAnswer", "confidence", "result", "conceptCode", "explanation", "level", "subject", "printedLevel"]
      }
    },
    needsVideo: { type: "BOOLEAN" },
    videoTopic: { type: "STRING" },
    checklist: {
      type: "OBJECT",
      properties: {
        visible: { type: "BOOLEAN" },
        startPrep: { type: "BOOLEAN" },
        phoneTimer: { type: "BOOLEAN" },
        timeLog: { type: "BOOLEAN" },
        videoBlank: { type: "BOOLEAN" },
        closing: { type: "BOOLEAN" }
      },
      required: ["visible", "startPrep", "phoneTimer", "timeLog", "videoBlank", "closing"]
    }
  },
  required: ["subject", "summary", "totalCount", "correctCount", "items", "needsVideo", "videoTopic", "checklist"]
};

// 습관·체크리스트 5항목 (항목당 2점, 합계 10점)
const CHECK_KEYS = ["startPrep", "phoneTimer", "timeLog", "videoBlank", "closing"];

function systemPrompt(gradeLabel) {
  return [
    "당신은 한국 학생의 풀이 사진을 채점하는 선생님입니다.",
    `학생 학년: ${gradeLabel}. 해설은 이 학년이 이해할 수 있는 쉬운 말로 짧게 쓰세요.`,
    "사진의 문항 번호별로 채점하세요.",
    "result 기준: O = 맞음, △ = 부분 정답 또는 애매함, ★ = 틀림.",
    "conceptCode 는 문항의 핵심 개념을 [과목약자-번호] 형식으로 쓰세요. 예: [수-2], [영-1]. 확실하지 않으면 [기타-0].",
    "사진에 보이지 않는 문항은 만들지 마세요. 읽기 어려운 부분은 △ 로 표시하고 explanation 에 이유를 적으세요.",
    "각 문항마다 problem 에는 문제 내용을 한두 문장으로 짧게 옮기세요(재채점에 쓰입니다).",
    "문항 옆에 난이도 코드 [L1]·[L2]·[L3]이 인쇄돼 있으면 level 에 그대로 쓰세요.",
    "printedLevel: 그 문항에 난이도 코드([L1]·[L2]·[L3])가 실제로 인쇄돼 있으면 true, 없으면 false. 코드를 추측하지 마세요.",
    "코드가 없으면 문제 유형으로 판단해 level 을 쓰세요: L1 = 기초·단순 암기·기본 계산 / L2 = 표준 유형·독해·개념 적용 / L3 = 서술형·영작·복합 응용·다음 학년 맛보기.",
    "각 문항의 과목을 subject 에 쓰세요(수학·영어·국어·과학·사회·역사 중 하나). 한 사진에 여러 과목이 섞일 수 있습니다.",
    "금액은 절대 쓰지 마세요.",
    "checklist: 사진에 학습 체크박스(□ 시작 전 3분 준비 / 휴대폰 격리·타이머 / 시간 기록 시작·종료 / 영상 빈칸 미션 / 마무리 2분)가 보이면 visible=true 로 하고, 각 항목이 체크(■, ✓, X 표시 등)됐으면 true, 빈칸이면 false 로 쓰세요. 체크박스가 사진에 없거나 판독할 수 없으면 visible=false 와 모든 항목 false 로 쓰세요. 추측하지 마세요.",
    "studentAnswer 에는 학생이 사진에 적은 답을 그대로 옮기세요. 보이지 않으면 '판독불가'라고 쓰세요.",
    "confidence 는 학생 답을 얼마나 확실히 읽었는지: 높음 / 보통 / 낮음 중 하나로 쓰세요.",
    "반드시 지정된 JSON 형식으로만 답하세요."
  ].join("\n");
}

function json(obj, status, cors) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { "Content-Type": "application/json; charset=utf-8", ...cors }
  });
}

function corsHeaders(origin, env) {
  const allowed = (env.ALLOWED_ORIGINS || "").split(",").map(s => s.trim()).filter(Boolean);
  if (origin && allowed.includes(origin)) {
    return {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
      "Vary": "Origin"
    };
  }
  return { "Vary": "Origin" };
}

function kstDay() {
  const d = new Date(Date.now() + 9 * 3600 * 1000); // 한국 날짜 기준
  return d.toISOString().slice(0, 10);
}

async function bumpCounter(env, key, limit, ttlSeconds) {
  const cur = parseInt((await env.USAGE.get(key)) || "0", 10);
  if (cur >= limit) return { ok: false, count: cur };
  await env.USAGE.put(key, String(cur + 1), { expirationTtl: ttlSeconds });
  return { ok: true, count: cur + 1 };
}

function validateResult(r) {
  if (!r || typeof r !== "object") return null;
  if (!SUBJECTS.includes(r.subject)) return null;
  if (!Array.isArray(r.items) || r.items.length === 0 || r.items.length > 40) return null;
  const items = r.items.map(it => ({
    no: String(it.no || "").slice(0, 24),
    problem: String(it.problem || "").slice(0, 300),
    studentAnswer: String(it.studentAnswer || "판독불가").slice(0, 100),
    confidence: ["높음", "보통", "낮음"].includes(it.confidence) ? it.confidence : "낮음",
    result: ["O", "△", "★"].includes(it.result) ? it.result : "△",
    conceptCode: String(it.conceptCode || "[기타-0]").slice(0, 16),
    explanation: String(it.explanation || "").slice(0, 200),
    level: ["L1", "L2", "L3"].includes(it.level) ? it.level : "L1",
    subject: SUBJECTS.includes(it.subject) ? it.subject : r.subject,
    printed: it.printedLevel === true
  }));
  const correct = items.filter(i => i.result === "O").length;
  return {
    subject: r.subject,
    summary: String(r.summary || "").slice(0, 120),
    totalCount: items.length,
    correctCount: correct,
    items,
    needsVideo: !!r.needsVideo,
    videoTopic: String(r.videoTopic || "").slice(0, 40),
    checklist: validateChecklist(r.checklist)
  };
}

function validateChecklist(c) {
  const visible = !!(c && c.visible);
  const items = {};
  CHECK_KEYS.forEach(k => { items[k] = visible && !!(c && c[k] === true); });
  const score = visible ? CHECK_KEYS.filter(k => items[k]).length * 2 : null;
  return { visible, items, score };
}

async function callGemini(env, body, signal) {
  const model = env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const res = await fetch(url, {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const detail = (await res.text()).slice(0, 300);
    throw new Error("upstream " + res.status + " " + detail);
  }
  const data = await res.json();
  const text = data && data.candidates && data.candidates[0] && data.candidates[0].content &&
    data.candidates[0].content.parts && data.candidates[0].content.parts[0] &&
    data.candidates[0].content.parts[0].text;
  if (!text) throw new Error("empty");
  return JSON.parse(text);
}

const STUDENT_LEVEL = {
  s1: "화성 반월중 1학년 (예비 중2) 눈높이",
  s2: "화성 반월중 1학년 (예비 중2) 눈높이",
  s3: "화성 서경초 5학년 (예비 초6) 눈높이"
};

const ASK_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    answer: { type: "STRING" },
    conceptCode: { type: "STRING" },
    checkQuestion: { type: "STRING" },
    needsVideo: { type: "BOOLEAN" },
    videoTopic: { type: "STRING" }
  },
  required: ["answer", "conceptCode", "checkQuestion", "needsVideo", "videoTopic"]
};

function askSystemPrompt(student) {
  const isElementary = student === "s3";
  return [
    "당신은 한국 학생의 질문에 답하는 친절한 과외 선생님입니다.",
    `대상 학생: ${STUDENT_LEVEL[student]}.`,
    isElementary
      ? "아주 쉬운 말과 생활 속 예시를 쓰고, 한 문장은 짧게 쓰세요."
      : "쉬운 말로 단계별로 풀이하되, 정답을 바로 던지기보다 이해 과정을 보여 주세요.",
    "answer 구성: 핵심 → 쉬운 단계별 풀이 → 한 줄 요약 순서.",
    "checkQuestion: 이해했는지 확인하는 아주 짧은 문제 1개(정답은 쓰지 마세요).",
    "conceptCode: 관련 개념을 [과목약자-번호] 형식으로 쓰세요. 예: [수-2], [영-1]. 확실하지 않으면 [기타-0].",
    "사진이 있으면 사진 속 문제를 읽어 답하고, 읽기 어려우면 그 사실을 answer에 밝히세요.",
    "반드시 지정된 JSON 형식으로만 답하세요."
  ].join("\n");
}

function validateAnswer(r) {
  if (!r || typeof r !== "object") return null;
  const answer = String(r.answer || "").slice(0, 1500);
  if (!answer) return null;
  return {
    answer,
    conceptCode: String(r.conceptCode || "[기타-0]").slice(0, 16),
    checkQuestion: String(r.checkQuestion || "").slice(0, 300),
    needsVideo: !!r.needsVideo,
    videoTopic: String(r.videoTopic || "").slice(0, 40)
  };
}

async function handleAsk(request, env, cors) {
  let body;
  try {
    const text = await request.text();
    if (text.length > MAX_BASE64_CHARS + 4000) return json({ ok: false, code: "too_large", message: "사진이 너무 큽니다. 다시 찍어 주세요." }, 413, cors);
    body = JSON.parse(text);
  } catch (e) {
    return json({ ok: false, code: "bad_request" }, 400, cors);
  }

  const { student, subject, conceptCode, image, mimeType } = body || {};
  const question = typeof body?.text === "string" ? body.text.trim() : "";
  if (!STUDENTS[student]) return json({ ok: false, code: "bad_request", message: "학생 정보가 없습니다." }, 400, cors);
  const hasImage = typeof image === "string" && image.length >= 100;
  if (!question && !hasImage) return json({ ok: false, code: "bad_request", message: "질문 내용이나 사진을 넣어 주세요." }, 400, cors);
  if (question.length > 1000) return json({ ok: false, code: "bad_request", message: "질문은 1000자 이내로 적어 주세요." }, 400, cors);
  if (hasImage && image.length > MAX_BASE64_CHARS) return json({ ok: false, code: "too_large", message: "사진 용량이 1.5MB를 넘었습니다." }, 413, cors);
  if (hasImage && mimeType && mimeType !== "image/jpeg") return json({ ok: false, code: "bad_request", message: "JPEG 사진만 가능합니다." }, 400, cors);

  // 요청 제한: 학생별 분당, 질문 기능 전체 일일 (채점 횟수와 따로 셉니다)
  const minute = await bumpCounter(env, `a:${student}:${Math.floor(Date.now() / 60000)}`, parseInt(env.MINUTE_LIMIT || "4", 10), 120);
  if (!minute.ok) return json({ ok: false, code: "limit_minute", message: "1분 뒤에 다시 질문해 주세요." }, 429, cors);
  const day = await bumpCounter(env, `at:${kstDay()}`, parseInt(env.ASK_DAILY_LIMIT || "60", 10), 90000);
  if (!day.ok) return json({ ok: false, code: "limit_daily", message: "오늘 질문 횟수를 모두 썼습니다. 내일 다시 이용해 주세요." }, 429, cors);

  const parts = [{
    text: [
      SUBJECTS.includes(subject) ? `과목: ${subject}` : "과목: 질문에서 판단",
      conceptCode ? `관련 개념 코드(참고): ${String(conceptCode).slice(0, 16)}` : "",
      question ? `학생 질문: ${question}` : "학생 질문: (텍스트 없이 사진만 보냈습니다. 사진의 문제를 풀이해 주세요.)"
    ].filter(Boolean).join("\n")
  }];
  if (hasImage) parts.push({ inlineData: { mimeType: "image/jpeg", data: image } });

  const payload = {
    systemInstruction: { parts: [{ text: askSystemPrompt(student) }] },
    contents: [{ role: "user", parts }],
    generationConfig: { responseMimeType: "application/json", responseSchema: ASK_RESPONSE_SCHEMA, temperature: 0.3 }
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const raw = await callGemini(env, payload, controller.signal);
    const result = validateAnswer(raw);
    if (!result) return json({ ok: false, code: "parse", message: "답변을 읽지 못했습니다. 다시 질문해 주세요." }, 502, cors);
    return json({ ok: true, result }, 200, cors);
  } catch (e) {
    const timedOut = e && e.name === "AbortError";
    console.log("ask-error:", e && e.message);
    return json({
      ok: false,
      code: timedOut ? "timeout" : "upstream",
      message: timedOut ? "답변 시간이 너무 오래 걸렸습니다. 다시 질문해 주세요." : "AI 답변 서버에 문제가 있습니다. 제미나이 앱에 질문을 복사해 사용해 주세요."
    }, 502, cors);
  } finally {
    clearTimeout(timer);
  }
}

const REGRADE_SCHEMA = {
  type: "OBJECT",
  properties: {
    results: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          no: { type: "STRING" },
          result: { type: "STRING", enum: ["O", "△", "★"] },
          correctAnswer: { type: "STRING" },
          explanation: { type: "STRING" }
        },
        required: ["no", "result", "correctAnswer", "explanation"]
      }
    }
  },
  required: ["results"]
};

// 학생이 고친 답만 다시 판정 (사진 없이 문제 내용 + 학생 답만 사용)
async function handleRegrade(request, env, cors) {
  let body;
  try {
    body = JSON.parse(await request.text());
  } catch (e) {
    return json({ ok: false, code: "bad_request" }, 400, cors);
  }
  const { student, subject, items } = body || {};
  if (!STUDENTS[student]) return json({ ok: false, code: "bad_request", message: "학생 정보가 없습니다." }, 400, cors);
  if (!Array.isArray(items) || items.length === 0 || items.length > 20) {
    return json({ ok: false, code: "bad_request", message: "다시 확인할 문항은 1~20개입니다." }, 400, cors);
  }
  const clean = items.map(it => ({
    no: String(it && it.no || "").slice(0, 24),
    problem: String(it && it.problem || "").trim().slice(0, 300),
    studentAnswer: String(it && it.studentAnswer || "").trim().slice(0, 100)
  })).filter(it => it.problem && it.studentAnswer);
  if (!clean.length) return json({ ok: false, code: "bad_request", message: "문제 내용과 학생 답이 필요합니다." }, 400, cors);

  const minute = await bumpCounter(env, `r:${student}:${Math.floor(Date.now() / 60000)}`, parseInt(env.MINUTE_LIMIT || "4", 10), 120);
  if (!minute.ok) return json({ ok: false, code: "limit_minute", message: "1분 뒤에 다시 시도해 주세요." }, 429, cors);
  const day = await bumpCounter(env, `rg:${kstDay()}`, parseInt(env.REGRADE_DAILY_LIMIT || "60", 10), 90000);
  if (!day.ok) return json({ ok: false, code: "limit_daily", message: "오늘 다시 확인 횟수를 모두 썼습니다." }, 429, cors);

  const system = [
    "당신은 한국 학생의 답을 확인하는 선생님입니다.",
    `대상 학생: ${STUDENT_LEVEL[student]}.`,
    "각 문항의 문제를 직접 풀어 정답(correctAnswer)을 짧게 구하세요.",
    "학생 답과 비교해 result 를 정하세요: O = 맞음, △ = 부분 정답 또는 애매함, ★ = 틀림.",
    "explanation 은 학생 학년이 이해할 쉬운 말로 짧게 쓰세요.",
    "반드시 지정된 JSON 형식으로만 답하세요."
  ].join("\n");
  const text = [
    SUBJECTS.includes(subject) ? `과목: ${subject}` : "",
    ...clean.map(it => `${it.no}번 문제: ${it.problem}\n학생 답: ${it.studentAnswer}`)
  ].filter(Boolean).join("\n\n");

  const payload = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text }] }],
    generationConfig: { responseMimeType: "application/json", responseSchema: REGRADE_SCHEMA, temperature: 0.1 }
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const raw = await callGemini(env, payload, controller.signal);
    const list = raw && Array.isArray(raw.results) ? raw.results : null;
    if (!list || list.length === 0) return json({ ok: false, code: "parse", message: "다시 확인 결과를 읽지 못했습니다." }, 502, cors);
    const results = list.map(r => ({
      no: String(r.no || "").slice(0, 24),
      result: ["O", "△", "★"].includes(r.result) ? r.result : "△",
      correctAnswer: String(r.correctAnswer || "").slice(0, 60),
      explanation: String(r.explanation || "").slice(0, 200)
    }));
    return json({ ok: true, results }, 200, cors);
  } catch (e) {
    const timedOut = e && e.name === "AbortError";
    console.log("regrade-error:", e && e.message);
    return json({
      ok: false,
      code: timedOut ? "timeout" : "upstream",
      message: timedOut ? "시간이 너무 오래 걸렸습니다. 다시 시도해 주세요." : "다시 확인 서버에 문제가 있습니다. 잠시 후 다시 시도해 주세요."
    }, 502, cors);
  } finally {
    clearTimeout(timer);
  }
}

const SIMILAR_SCHEMA = {
  type: "OBJECT",
  properties: {
    question: { type: "STRING" },
    answer: { type: "STRING" },
    explanation: { type: "STRING" }
  },
  required: ["question", "answer", "explanation"]
};

// 틀린 문항과 같은 개념·같은 난이도의 연습 문제 1개 (정답·풀이 포함)
async function handleSimilar(request, env, cors) {
  let body;
  try {
    body = JSON.parse(await request.text());
  } catch (e) {
    return json({ ok: false, code: "bad_request" }, 400, cors);
  }
  const { student, subject, conceptCode, level } = body || {};
  const problem = String(body && body.problem || "").trim().slice(0, 300);
  if (!STUDENTS[student]) return json({ ok: false, code: "bad_request", message: "학생 정보가 없습니다." }, 400, cors);
  if (!problem) return json({ ok: false, code: "bad_request", message: "문제 내용이 필요합니다." }, 400, cors);

  const minute = await bumpCounter(env, `s:${student}:${Math.floor(Date.now() / 60000)}`, parseInt(env.MINUTE_LIMIT || "4", 10), 120);
  if (!minute.ok) return json({ ok: false, code: "limit_minute", message: "1분 뒤에 다시 눌러 주세요." }, 429, cors);
  const day = await bumpCounter(env, `sim:${kstDay()}`, parseInt(env.SIMILAR_DAILY_LIMIT || "120", 10), 90000);
  if (!day.ok) return json({ ok: false, code: "limit_daily", message: "오늘 연습 문제 횟수를 모두 썼습니다." }, 429, cors);

  const system = [
    "당신은 한국 학생을 가르치는 선생님입니다.",
    `대상 학생: ${STUDENT_LEVEL[student]}.`,
    "아래 틀린 문제와 같은 개념을 묻되, 숫자나 보기를 바꾼 비슷한 문제 1개를 만드세요.",
    "난이도(L1·L2·L3)는 원래 문제와 같은 단계로 맞추세요. 원래 문제를 그대로 베끼지 마세요.",
    "question 에는 문제만, answer 에는 정답만, explanation 에는 쉬운 말로 짧은 풀이를 쓰세요.",
    "반드시 지정된 JSON 형식으로만 답하세요."
  ].join("\n");
  const text = [
    SUBJECTS.includes(subject) ? `과목: ${subject}` : "",
    conceptCode ? `관련 개념 코드(참고): ${String(conceptCode).slice(0, 16)}` : "",
    ["L1", "L2", "L3"].includes(level) ? `난이도: ${level}` : "",
    `원래 문제: ${problem}`
  ].filter(Boolean).join("\n");

  const payload = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text }] }],
    generationConfig: { responseMimeType: "application/json", responseSchema: SIMILAR_SCHEMA, temperature: 0.6 }
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const raw = await callGemini(env, payload, controller.signal);
    const question = String(raw && raw.question || "").trim().slice(0, 400);
    if (!question) return json({ ok: false, code: "parse", message: "연습 문제를 만들지 못했습니다. 다시 눌러 주세요." }, 502, cors);
    const result = {
      question,
      answer: String(raw.answer || "").slice(0, 200),
      explanation: String(raw.explanation || "").slice(0, 400)
    };
    return json({ ok: true, result }, 200, cors);
  } catch (e) {
    const timedOut = e && e.name === "AbortError";
    console.log("similar-error:", e && e.message);
    return json({
      ok: false,
      code: timedOut ? "timeout" : "upstream",
      message: timedOut ? "시간이 너무 오래 걸렸습니다. 다시 눌러 주세요." : "연습 문제 서버에 문제가 있습니다. 잠시 후 다시 눌러 주세요."
    }, 502, cors);
  } finally {
    clearTimeout(timer);
  }
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin");
    const cors = corsHeaders(origin, env);
    const path = new URL(request.url).pathname;

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (path !== "/api/grade-photo" && path !== "/api/ask-tutor" && path !== "/api/regrade" && path !== "/api/similar") return json({ ok: false, code: "not_found" }, 404, cors);
    if (request.method !== "POST") return json({ ok: false, code: "method" }, 405, cors);

    // 허용 도메인만 사용 가능
    if (!origin || !cors["Access-Control-Allow-Origin"]) return json({ ok: false, code: "origin" }, 403, cors);

    if (path === "/api/ask-tutor") return handleAsk(request, env, cors);
    if (path === "/api/regrade") return handleRegrade(request, env, cors);
    if (path === "/api/similar") return handleSimilar(request, env, cors);

    let body;
    try {
      const text = await request.text();
      if (text.length > MAX_BASE64_CHARS + 2000) return json({ ok: false, code: "too_large", message: "사진이 너무 큽니다. 다시 찍어 주세요." }, 413, cors);
      body = JSON.parse(text);
    } catch (e) {
      return json({ ok: false, code: "bad_request" }, 400, cors);
    }

    const { student, subject, image, mime } = body || {};
    if (!STUDENTS[student]) return json({ ok: false, code: "bad_request", message: "학생 정보가 없습니다." }, 400, cors);
    if (typeof image !== "string" || image.length < 100) {
      return json({ ok: false, code: "bad_request", message: "사진 데이터가 없습니다. 다시 찍어 주세요." }, 400, cors);
    }
    if (image.length > MAX_BASE64_CHARS) {
      return json({ ok: false, code: "too_large", message: "사진 용량이 1.5MB를 넘었습니다." }, 413, cors);
    }
    if (mime && mime !== "image/jpeg") return json({ ok: false, code: "bad_request", message: "JPEG 사진만 가능합니다." }, 400, cors);

    // 요청 제한: 학생별 분당, 전체 일일
    const minuteKey = `m:${student}:${Math.floor(Date.now() / 60000)}`;
    const minute = await bumpCounter(env, minuteKey, parseInt(env.MINUTE_LIMIT || "4", 10), 120);
    if (!minute.ok) return json({ ok: false, code: "limit_minute", message: "1분 뒤에 다시 시도해 주세요." }, 429, cors);

    const dayKey = `d:${kstDay()}`;
    const day = await bumpCounter(env, dayKey, parseInt(env.DAILY_LIMIT || "60", 10), 90000);
    if (!day.ok) return json({ ok: false, code: "limit_daily", message: "오늘 자동 채점 횟수를 모두 썼습니다. 내일 다시 이용하거나 제미나이 앱에 질문해 주세요." }, 429, cors);

    const subjectHint = SUBJECTS.includes(subject) ? `과목은 ${subject} 입니다.` : "과목을 사진에서 판단하세요.";
    const payload = {
      systemInstruction: { parts: [{ text: systemPrompt(STUDENTS[student]) }] },
      contents: [{
        role: "user",
        parts: [
          { text: `${subjectHint} 이 사진의 문항을 채점해 JSON 으로 답하세요.` },
          { inlineData: { mimeType: "image/jpeg", data: image } }
        ]
      }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: RESPONSE_SCHEMA,
        temperature: 0.2
      }
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const raw = await callGemini(env, payload, controller.signal);
      const result = validateResult(raw);
      if (!result) return json({ ok: false, code: "parse", message: "채점 결과를 읽지 못했습니다. 다시 시도해 주세요." }, 502, cors);
      return json({ ok: true, result }, 200, cors);
    } catch (e) {
      const timedOut = e && e.name === "AbortError";
      console.log("grade-error:", e && e.message);
      return json({
        ok: false,
        code: timedOut ? "timeout" : "upstream",
        message: timedOut ? "시간이 너무 오래 걸렸습니다. 다시 시도해 주세요." : "자동 채점 서버에 문제가 있습니다. 수동으로 기록하거나 제미나이 앱에 질문해 주세요."
      }, 502, cors);
    } finally {
      clearTimeout(timer);
    }
  }
};

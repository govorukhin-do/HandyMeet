// Node.js 22. Read-only demo on loopback. Never log the request body.
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

export function createService() {
  return createServer(async (req, res) => {
    const respond = (code, text = "") => {
      res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
      res.end(code === 204 ? "" : JSON.stringify({ text }));
    };
    if (req.method !== "POST" || req.headers.origin ||
        !req.headers["content-type"]?.startsWith("application/json"))
      return respond(400);
    try {
      const parts = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 256 * 1024) return respond(413);
        parts.push(chunk);
      }
      const { text, speaker, inputs, replay, trigger, context } = JSON.parse(Buffer.concat(parts).toString("utf8"));
      if (typeof text !== "string" || !Array.isArray(inputs)) return respond(400);
      const term = /\bSLA\b/i.test(text);
      switch (req.url) {
        case "/meaning":
          return term ? respond(200, "SLA — соглашение об уровне сервиса.") : respond(204);
        case "/ask":
          return term ? respond(200, "Сколько времени даём поддержке на первый ответ?") : respond(204);
        case "/card": {
          const items = inputs.map(item => item.text).filter(Boolean);
          if (!items.length) return respond(204);
          if (trigger === "term_example") {
            const project = context || "Служба поддержки";
            return respond(200, items[0] + "\n\n" + project +
              ". Например, по SLA на первый ответ есть 15 минут. Если клиент написал в 10:00, ответить нужно до 10:15.\n" +
              items.slice(1).join("\n"));
          }
          return respond(200, (replay ? "Повтор" : "SLA") + " · " + speaker + "\n" + items.join("\n"));
        }
        default:
          return respond(404);
      }
    } catch {
      if (!res.headersSent) respond(400);
    }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createService().listen(8765, "127.0.0.1", () =>
    console.log("HandyMeet demo on http://127.0.0.1:8765")
  );
}

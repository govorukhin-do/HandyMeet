import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createService } from "./meeting-service.mjs";
import { createFlow } from "../app/src/flows/engine.ts";

test("SLA, две ветки, общая карточка и повтор без внешней сети", async t => {
  const server = createService().listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const scenario = JSON.parse(readFileSync(new URL("scenario.json", import.meta.url)));
  for (const step of scenario.steps) {
    assert.ok(step.url.startsWith("http://127.0.0.1:8765/"));
    step.url = step.url.replace(":8765/", ":" + server.address().port + "/");
  }
  const calls = [];
  const flow = createFlow({
    load: () => "", save() {}, append: async () => {}, read: async () => "",
    async request(url, body, external) {
      assert.ok(!external);
      calls.push(body);
      const response = await fetch(url, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body), redirect: "error",
      });
      assert.ok(response.ok);
      return response.text();
    },
  });
  flow.save(scenario);
  flow.setActive([scenario.id]);
  const line = { id: 1, meeting_id: 1, speaker_id: "demo", speaker_name: "Гость",
    start_ms: 1000, end_ms: 2000, source: "system", text: "Уточним SLA." };
  const cards = () => flow.getSnapshot().results.filter(r => r.visible);
  await flow.receive(line);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[2].inputs.map(x => x.id), ["meaning", "ask"]);
  assert.equal(cards().length, 1);
  assert.match(cards()[0].text, /^SLA · Гость\n.*соглашение.*\nСколько/);
  await flow.receive({ ...line, id: 2, text: "Спасибо." });
  assert.equal(cards().length, 1);
  await flow.replay(1, [line]);
  assert.equal(cards().length, 2);
  assert.equal(cards()[1].replay, true);
  assert.match(cards()[1].text, /^Повтор/);
  assert.notEqual(calls[2].runId, calls.at(-1).runId);

  // Explicit project example, without activating the demo for each utterance.
  flow.setActive(["terms"]);
  flow.setDictionary("sla = SLA | Соглашение об уровне сервиса.");
  flow.setExampleOptions("Поддержка книжного магазина",scenario.id);
  const before = calls.length;
  await flow.receive({...line, id: 3, text:"Внутренний вопрос. Что такое SLA?"});
  const card = cards().at(-1);
  assert.equal(card.scenarioId,"terms");
  assert.equal(calls.length,before);
  const explanation=await flow.explainMore(card,"SLA",new AbortController().signal);
  assert.equal(calls.length,before+3);
  for(const body of calls.slice(before)){
    assert.equal(body.trigger,"term_example");
    assert.equal(body.context,"Поддержка книжного магазина");
    assert.equal(body.term,"SLA");
    assert.doesNotMatch(JSON.stringify(body),/Внутренний|Гость|speaker|meetingId/);
  }
  assert.match(explanation,/Поддержка книжного магазина.*15 минут/s);
  assert.doesNotMatch(explanation,/undefined/);
  assert.deepEqual(flow.getSnapshot().activeIds,["terms"]);
});

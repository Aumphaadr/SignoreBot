import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";

const source = readFileSync(new URL("../src/components/ChatOverlay/styleCode.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } });
const { formatCode, parseCode } = await import("data:text/javascript;base64," + Buffer.from(outputText).toString("base64"));
const style = { name: "Тест", settings: { fontPx: 20, mutedLogins: "private-name" }, code: { frame: "", html: "<div>Строка</div>\n", css: "/* ``` */", js: "// ### style.css\nconst ticks = '````';\n\n" } };

test("clipboard contains four complete named files, including optional empty ones", () => {
  const bundle = formatCode(style);
  assert.ok(bundle.startsWith("### frame.html"));
  assert.deepEqual(parseCode("Ответ\r\n" + bundle.replaceAll("\n", "\r\n")), style.code);
});
test("the AI request includes the viewer's instructions and retains all four editable files", () => {
  const prompt = formatCode(style, "  Сделай фон полупрозрачным.\r\n### row.html\nОставь время справа.  ");
  assert.ok(prompt.includes("> Сделай фон полупрозрачным.\n> ### row.html\n> Оставь время справа."));
  assert.ok(prompt.indexOf("Сделай фон") < prompt.indexOf("\n### frame.html"));
  assert.ok(prompt.includes('"fontPx":20'));
  assert.ok(!prompt.includes("private-name"));
  assert.deepEqual(parseCode(prompt), style.code);
  assert.equal(formatCode(style, " \n "), formatCode(style));
});
test("an incomplete or ambiguous AI reply cannot replace working code", () => {
  const bundle = formatCode(style);
  assert.throws(() => parseCode(bundle.replace("### row.html", "### other.html")), /row.html/);
  assert.throws(() => parseCode(bundle + "\n" + bundle), /дважды/);
  assert.throws(() => parseCode(bundle.slice(0, -4)), /Завершите/);
});

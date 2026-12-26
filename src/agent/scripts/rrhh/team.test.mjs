import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { parseAgentImport } from "../../packages/core/src/agent-import/index.ts";

test("cuatro perfiles independientes aceptados por el importador de Mycellios",()=>{
  const names = new Set();
  for(const file of ["direccion","costes","resultados","organizacion"]) {
    const content = readFileSync(new URL("./team/"+file+".md", import.meta.url),"utf8");
    const result = parseAgentImport([{path:file+".md",content}]);
    assert.ok(!("error" in result));
    assert.equal(result.instructions.length,1);
    assert.equal(result.memory.length,0);
    assert.equal(result.skills.length,0);
    assert.ok(result.suggestedName);
    names.add(result.suggestedName);
  }
  assert.equal(names.size,4);
});

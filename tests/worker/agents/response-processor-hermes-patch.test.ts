import { expect, test } from 'bun:test';
import { extractObservationFileEvidence } from '../../../src/services/worker/agents/ResponseProcessor.js';

const modified = (tool_input: unknown, tool_response: unknown = '{"success":true}') => extractObservationFileEvidence([
  { type: 'observation', tool_name: 'patch', tool_input: JSON.stringify(tool_input), tool_response: JSON.stringify(tool_response) },
]).files_modified;

test("Hermes's patch tool records the files it changed, in both of its modes", () => {
  expect(modified({ mode: 'replace', path: 'src/app.py', old_string: 'a', new_string: 'b' })).toEqual(['src/app.py']);
  expect(modified({
    mode: 'patch',
    patch: '*** Begin Patch\n*** Update File: src/app.py\n@@\n-a\n+b\n*** Add File: src/new.py\n+x\n*** End Patch',
  })).toEqual(['src/app.py', 'src/new.py']);
});

test('a failed patch changed no file', () => {
  expect(modified({ mode: 'replace', path: 'src/app.py' }, { is_error: true, error: '{"error": "Could not find old_string"}' })).toEqual([]);
});

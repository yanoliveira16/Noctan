import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const s=readFileSync(new URL('../public/app.js',import.meta.url),'utf8');
test('history is taken only from the active session',()=>{
 assert.match(s,/function sessionPrompts\(session\)/);
 assert.match(s,/state\.sessions\.find\(s => s\.id === state\.current\)/);
 assert.doesNotMatch(s,/state\.sessions\.flatMap/);
 assert.match(s,/setPromptHistory\(s\)/);
});
test('new chat clears sent history and restores only its own draft',()=>{
 const start=s.indexOf('function newSession('),end=s.indexOf('let assistantSegmentEpoch',start);
 assert.ok(start>=0&&end>start);
 const block=s.slice(start,end);
 assert.match(block,/setPromptHistory\(null\)/);
 assert.match(block,/state\.currentProjectId = projectId \|\| null/);
 assert.match(block,/restoreDraft\(draftKeyForProject\(state.currentProjectId\)\)/);
 assert.doesNotMatch(block,/promptDrafts\s*=\s*\{\}/);
});

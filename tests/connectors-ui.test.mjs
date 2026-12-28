import test from 'node:test';
import assert from 'node:assert/strict';
import { createConnectorsView, connectorStatus, officialAuthorizationUrl } from '../public/connectors.js';

function fixture(responses = []) {
  const elements = new Map();
  const listeners = new Map();
  const doc = {
    activeElement: null,
    getElementById(id) {
      if (!elements.has(id)) {
        const el = { id, hidden: id === 'connectorsModal', dataset: {}, setAttribute(key, val) { this[key] = val; },
          removeAttribute(key) { delete this[key]; }, focus() { doc.activeElement = this; },
          addEventListener() {}, value:'',options:[],replaceChildren(){this.options=[];this.value='';},append(child){this.options.push(child);if(!this.value)this.value=child.value;} };
        elements.set(id, el);
      }
      return elements.get(id);
    },
    createElement(){return {value:'',textContent:''};},
    addEventListener(name, fn) { listeners.set(name, fn); },
  };
  const calls = [], opened = [], ticks = [], payloads=[];
  const view = createConnectorsView({ doc,
    requestFetch: async (url, opts) => {
      calls.push([url,opts.method]);if(opts.body)payloads.push(JSON.parse(opts.body));
      const next = responses.shift();
      if (next instanceof Error) throw next;
      return next?.ok === false ? next : {ok: true, json: async () => await next};
    },
    openExternal: url => opened.push(url),
    schedule: fn => { ticks.push(fn); return ticks.length; }, unschedule: id => { ticks[id - 1] = null; },
  });
  return { view, calls, opened, ticks, payloads, $: doc.getElementById.bind(doc), doc, listeners };
}
const flushed = () => new Promise(resolve => setImmediate(resolve));
const BASE = '/api/connectors/agent-relay';
test('only official HTTPS origin and valid public status are accepted', () => {
  for (const value of ['http://agentrelay.com/oauth','https://agentrelay.com.evil.example/','https://attacker@agentrelay.com/','javascript:alert(1)','https://agentrelay.com:9999/','']) assert.equal(officialAuthorizationUrl(value), null);
  assert.equal(officialAuthorizationUrl('https://agentrelay.com/oauth?state=sample'), 'https://agentrelay.com/oauth?state=sample');
  assert.equal(connectorStatus({state:'connected'}),'connected');
  assert.equal(connectorStatus({status:'disconnected'}),'disconnected');
  assert.equal(connectorStatus({status:'constructor'}),'error');
});
test('status, connect, pending browser handoff, polling, disconnect', async () => {
  const f = fixture([{status:'disconnected'}, {status:'connecting',authorizationUrl:'https://agentrelay.com/oauth?state=sample'}, {status:'connecting'}, {status:'connected'}, {status:'disconnected'}]);
  f.view.show(); await flushed();
  assert.equal(f.$('relayStatus').textContent,'Desconectado');
  await f.view.update('connect');
  assert.equal(f.$('relayStatus').textContent,'Conectando');
  assert.equal(f.$('relayAuthorization').hidden,false);
  assert.equal(f.opened.length,1);
  f.ticks[0](); await flushed(); assert.equal(f.$('relayAuthorization').hidden,false);
  f.ticks[0](); await flushed(); assert.equal(f.$('relayStatus').textContent,'Conectado');
  assert.equal(f.$('relayAuthorization').hidden,true); assert.equal(f.$('relayAuthorization').href,undefined);
  f.ticks[0](); await flushed(); assert.equal(f.calls.length,4);
  await f.view.update('disconnect'); assert.equal(f.$('relayStatus').textContent,'Desconectado');
  assert.deepEqual(f.calls, [['status','GET'],['connect','POST'],['status','GET'],['status','GET'],['disconnect','POST']].map(([p,m])=>[BASE+'/'+p,m]));
  f.view.hide(); assert.equal(f.ticks[0],null);
  assert.equal(f.doc.activeElement.id,'connectorsBtn');
});
test('bad authorization URL or backend failure never opens external browser or renders raw error', async () => {
  const f = fixture([{status:'disconnected'}, {status:'connecting',authorizationUrl:'https://bad.example/oauth'}, new Error('private-token')]);
  f.view.show(); await flushed();
  await f.view.update('connect'); assert.equal(f.$('relayStatus').textContent,'Erro'); assert.equal(f.opened.length,0);
  assert.match(f.$('relayDetails').textContent,/Endereço/);
  await f.view.update(); assert.equal(f.$('relayStatus').textContent,'Erro');
  assert.doesNotMatch(f.$('relayDetails').textContent,/private-token/);
});
test('a stale response after close/reopen cannot alter new connection', async () => {
  let finish;
  const old = new Promise(resolve=>{finish=resolve;});
  const f = fixture([old,{status:'disconnected'}]);
  f.view.show(); f.view.hide(); f.view.show(); await flushed();
  finish({status:'connected'}); await flushed();
  assert.equal(f.$('relayStatus').textContent,'Desconectado');
  assert.equal(f.opened.length,0);
});
test('Escape closes the dialog, stops pending poll and restores focus', async () => {
  const f=fixture([{status:'connecting'}]);
  f.view.show(); await flushed();
  f.listeners.get('keydown')({key:'Escape',preventDefault(){}});
  assert.equal(f.$('connectorsModal').hidden,true);
  assert.equal(f.ticks[0],null);
  assert.equal(f.doc.activeElement.id,'connectorsBtn');
});
test('revocation warning remains visible after local disconnection and status refresh', async () => {
  const f = fixture([{status:'connected'}, {status:'disconnected', code:'revocation-warning', message:'secret-do-not-render'}, {status:'disconnected'}]);
  f.view.show(); await flushed();
  await f.view.update('disconnect');
  assert.equal(f.$('relayStatus').textContent,'Desconectado');
  assert.match(f.$('relayDetails').textContent,/não confirmou a revogação/);
  assert.equal(f.$('relayDisconnect').hidden,false);
  assert.equal(f.$('relayConnect').hidden,true);
  assert.doesNotMatch(f.$('relayDetails').textContent,/secret-do-not-render/);
  await f.view.update();
  assert.match(f.$('relayDetails').textContent,/não confirmou a revogação/);
});
test('local credential removal failure shows retry and blocks reconnect until cleanup', async () => {
  const f = fixture([{status:'connected'}, {ok:false, json:async()=>({status:'error', code:'local-delete-failed',error:'secret-do-not-render'})}, {status:'disconnected'}]);
  f.view.show(); await flushed();
  await f.view.update('disconnect');
  assert.equal(f.$('relayStatus').textContent,'Erro');
  assert.equal(f.$('relayDisconnect').hidden,false);
  assert.equal(f.$('relayDisconnect').disabled,false);
  assert.equal(f.$('relayConnect').hidden,true);
  assert.match(f.$('relayDetails').textContent,/não foi possível remover a credencial local/i);
  assert.doesNotMatch(f.$('relayDetails').textContent,/secret-do-not-render/);
  await f.view.update('disconnect');
  assert.equal(f.$('relayStatus').textContent,'Desconectado');
  assert.equal(f.$('relayDisconnect').hidden,true);
  assert.equal(f.$('relayConnect').hidden,false);
});
test('generic backend error leaves a retry disconnect action without rendering raw response', async () => {
  const f = fixture([{status:'error', message:'secret', code:'unknown-code'}]);
  f.view.show(); await flushed();
  assert.equal(f.$('relayDisconnect').hidden,false);
  assert.equal(f.$('relayDisconnect').textContent,'Tentar desconectar');
  assert.doesNotMatch(f.$('relayDetails').textContent,/secret|unknown-code/);
});


test('Relay individual approval only permits or denies this call, general approvals keep all controls', async () => {
  const { readFile } = await import('node:fs/promises');
  const source = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const begin = source.indexOf('function approval(a) {');
  const end = source.indexOf('\n// Pergunta de múltipla escolha', begin);
  assert.ok(begin >= 0 && end > begin);
  const pending = { children: [], append(el) { this.children.push(el); }, replaceChildren() { this.children = []; } };
  const calls = [];
  const approval = new Function('document', '$', 'approve', 'show', 'note',
    source.slice(begin, end) + '\nreturn approval;')(
    {createElement(tag) { return {tag}; }},
    () => pending,
    async (...args) => calls.push(args),
    () => {},
    () => {}
  );
  const buttons = () => pending.children.filter(el => el.tag === 'button');
  approval({id:'relay-call',tool:'send_relay_message',input:{},individual:true});
  assert.deepEqual(buttons().map(b=>b.textContent), ['Permitir','Negar']);
  for (const button of buttons()) await button.onclick();
  assert.deepEqual(calls.splice(0),[
    ['relay-call',true,false,false], ['relay-call',false,false,false]
  ]);
  approval({id:'regular-call',tool:'Read',input:{},individual:false});
  assert.deepEqual(buttons().map(b=>b.textContent), ['Permitir','Permitir tudo','Bypass all permissions','Negar']);
  for (const button of buttons()) await button.onclick();
  assert.deepEqual(calls.splice(0),[
    ['regular-call',true,false,false], ['regular-call',true,true,false],
    ['regular-call',true,true,true], ['regular-call',false,false,false]
  ]);
  approval({id:'legacy-call',tool:'Read',input:{}});
  assert.equal(buttons().length,4);
});

test('verified hosted agent name/address appear; diagnosis is explicit POST, sanitized, and never enables reception', async ()=>{
 const f=fixture([{status:'connected',identityState:'verified',agentName:'noctan-demo',agentAddress:'noctan-demo@cloud-1',inboxAvailable:true,pollingActive:false},
 {state:'not-configured',proofReady:false,projects:[],routes:[]},
 {status:'observed-shape-only',acknowledged:false,input:{type:'object',fields:[{key:'properties',shape:{type:'object',value:'secret'}},{key:'private_name',shape:{type:'string'}}]},output:{type:'array',samples:[{type:'string',value:'secret-token'}]}}]);
 f.view.show();await flushed();
 assert.match(f.$('relayIdentity').textContent,/noctan-demo@cloud-1/);
 assert.match(f.$('relayIdentity').textContent,/desligada/);
 assert.equal(f.$('relayDiagnostic').hidden,false);
 assert.deepEqual(f.calls,[[BASE+'/status','GET'],[BASE+'/inbox-settings','GET']]);
 await f.view.diagnose();
 assert.deepEqual(f.calls[2],[BASE+'/inbox-diagnostic','POST']);
 assert.match(f.$('relayDiagnosticOutput').textContent,/properties/);
 assert.doesNotMatch(f.$('relayDiagnosticOutput').textContent,/secret|private_name/);
});
test('unverified OAuth connection never renders claimed identity or enables diagnostic',async()=>{
 const f=fixture([{status:'connected',identityState:'unverified',agentName:'fake-peer',agentAddress:'fake-peer@cloud',inboxAvailable:true}]);
 f.view.show();await flushed();
 assert.doesNotMatch(f.$('relayIdentity').textContent,/fake-peer/);assert.equal(f.$('relayDiagnostic').hidden,true);
 await f.view.diagnose();assert.equal(f.calls.length,1);
});

test('reception setup requires explicit consent and exact nonce; disable sends no model request',async()=>{
 const f=fixture([{status:'connected',identityState:'verified',agentName:'noctan-demo',agentAddress:'noctan-demo@cloud-1',inboxAvailable:true,pollingActive:false},
  {state:'not-configured',proofReady:false,projects:[{id:'p',name:'Primal'}],routes:[]},
  {state:'configured',proofReady:true,projects:[{id:'p',name:'Primal'}],routes:[{senderId:'peer-id',senderName:'peer',projectId:'p'}]},
  {state:'not-configured',proofReady:false,projects:[{id:'p',name:'Primal'}],routes:[]}]);
 f.view.show();await flushed();assert.equal(f.$('relayInboxSettings').hidden,false);
 assert.equal(f.$('relayInboxCalibration').hidden,false);assert.equal(f.$('relayInboxProject').value,'p');
 await f.$('relayInboxConfigure').onclick();assert.equal(f.calls.length,2);
 f.$('relayInboxSender').value='peer';f.$('relayInboxSenderId').value='peer-id';f.$('relayInboxConsent').checked=true;
 f.$('relayInboxMessageId').value='test-msg';f.$('relayInboxDeliveryId').value='test-delivery';f.$('relayInboxMarker').value='nonce';
 await f.$('relayInboxConfigure').onclick();assert.equal(f.calls.length,2);
 f.$('relayInboxAck').checked=true;await f.$('relayInboxConfigure').onclick();
 assert.deepEqual(f.calls[2],[BASE+'/inbox-configure','POST']);assert.equal(f.payloads[0].authorizeNonceAck,true);
 assert.equal(f.payloads[0].projectId,'p');assert.equal(f.$('relayInboxMarker').value,'');assert.equal(f.$('relayInboxCalibration').hidden,true);
 await f.$('relayInboxDisable').onclick();assert.deepEqual(f.calls[3],[BASE+'/inbox-disable','POST']);assert.equal(f.$('relayInboxCalibration').hidden,false);
});

test('disconnect warns when local reception settings could not be cleared',async()=>{
 const f=fixture([{status:'connected'},{status:'disconnected',inboxWarning:'relay-inbox-settings-write-failed'}]);
 f.view.show();await flushed();await f.view.update('disconnect');
 assert.match(f.$('relayDetails').textContent,/não foi possível salvar a desativação/);
});

test('saved routes after restart are suggestions only; reconfirm one with explicit consent, no new nonce',async()=>{
 const identity={status:'connected',identityState:'verified',agentName:'noctan-demo',agentAddress:'noctan-demo@cloud-1',
  agentId:'own',workspaceId:'workspace',inboxAvailable:true,pollingActive:false};
 const projects=[{id:'p',name:'Primal'},{id:'q',name:'Other'}], a={senderId:'peer-a',senderName:'peer-a',projectId:'p'},b={senderId:'peer-b',senderName:'peer-b',projectId:'q'};
 const f=fixture([identity,{state:'awaiting-reconfirm',proofReady:true,projects,routes:[a,b]},
   {state:'configured',proofReady:true,projects,routes:[a]}]);
 f.view.show();await flushed();
 assert.match(f.$('relayInboxState').textContent,/Confirme novamente cada rota/);
 assert.match(f.$('relayInboxState').textContent,/não é preciso repetir o nonce/);
 assert.equal(f.$('relayInboxCalibration').hidden,true);
 assert.equal(f.calls.length,2);
 const suggestions=f.$('relayInboxRoutes').options;assert.equal(suggestions.length,2);
 assert.match(suggestions[0].textContent,/Reconfirmar: peer-a/);
 suggestions[0].onclick();assert.equal(f.calls.length,2);
 assert.equal(f.$('relayInboxSenderId').value,'peer-a');assert.equal(f.$('relayInboxConsent').checked,false);
 await f.$('relayInboxConfigure').onclick();assert.equal(f.calls.length,2);
 f.$('relayInboxConsent').checked=true;await f.$('relayInboxConfigure').onclick();
 assert.deepEqual(f.payloads[0],{projectId:'p',senderName:'peer-a',senderId:'peer-a',userOptIn:true});
 assert.equal(f.$('relayInboxConsent').checked,false);
 const remaining=f.$('relayInboxRoutes').options;assert.equal(remaining.length,2);
 assert.match(remaining[0].textContent,/Rotas autorizadas nesta execução: peer-a/);
 assert.match(remaining[1].textContent,/Reconfirmar: peer-b/);
});
test('revocation persistence error is explicit, neutral and does not expose raw response',async()=>{
 const identity={status:'connected',identityState:'verified',agentName:'noctan-demo',agentAddress:'noctan-demo@cloud-1',inboxAvailable:true,pollingActive:true};
 const projects=[{id:'p',name:'Primal'}],routes=[{senderId:'peer-a',senderName:'peer-a',projectId:'p'}];
 const f=fixture([identity,{state:'polling',proofReady:true,projects,routes},
   {ok:false,json:async()=>({code:'relay-revocation-save-failed',error:'raw-secret'})}]);
 f.view.show();await flushed();await f.$('relayInboxDisable').onclick();
 assert.match(f.$('relayInboxState').textContent,/Recepção interrompida; não foi possível salvar a desativação/);
 assert.match(f.$('relayInboxState').textContent,/nenhuma rota será retomada sem confirmação/);
 assert.doesNotMatch(f.$('relayInboxState').textContent,/raw-secret/);
 assert.equal(f.$('relayInboxRoutes').options.length,0);assert.equal(f.$('relayInboxCalibration').hidden,false);
});

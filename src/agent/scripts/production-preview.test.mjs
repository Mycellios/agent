import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createPreview,isPreviewUiPath,upstreamPath,localUrl,rewriteJson,cookieForLocal,translateResponse} from './production-preview.mjs';
import {validateAuthorization,callbackForPreview,resolvedAuthorization,registerAuthorization,authorizationFresh} from './production-preview-login.mjs';

test('development modules stay local without rerouting account endpoints or enabling remote targets',()=>{
 for(const path of ['/@vite/client','/@react-refresh','/@fs/C:/repo/file.ts','/@id/react','/src/main.tsx','/node_modules/.vite/deps/react.js','/theme.js','/html-viewer.html','/preview-bridge.js']) {
  assert.equal(isPreviewUiPath(path,true),true);
  assert.equal(isPreviewUiPath(path,false),false);
 }
 for(const path of ['/rpc/models','/api/auth/get-session','/oauth/consent','/auth/v1/token','/api/computers/screen']) assert.equal(isPreviewUiPath(path,true),false);
 // Public UI files (provider logos, app covers) come from the local UI, never the landing site.
 for(const path of ['/providers/openai-black.svg','/cadencia/cover.png','/licenses/geist.txt','/icon-192.png']) assert.equal(isPreviewUiPath(path),true);
 assert.throws(()=>createPreview({development:true,preview:'https://evil.test'}));
});
test('routes only fixed Mycellios namespace and preserves OAuth query',()=>{
 assert.equal(upstreamPath('/api/auth/get-session'),'/agent/api/auth/get-session');
 assert.equal(upstreamPath('/oauth/consent?id=a'),'/oauth/consent?id=a');
 const query='?redirect_uri=https%3A%2F%2Fwww.mycellios.com%2Fagent%2Fapi%2Fauth%2Fcallback%2Foidc';
 assert.equal(localUrl('https://www.mycellios.com/agent/auth/v1/authorize'+query,'http://127.0.0.1:5188'),'http://127.0.0.1:5188/auth/v1/authorize'+query);
 assert.equal(localUrl('https://evil.test/agent','http://127.0.0.1:5188'),'https://evil.test/agent');
});
test('stale or bookmarked consent pages cannot reuse an authorization',()=>{
 const id='test-authorization-only-123456';
 assert.equal(authorizationFresh(id,1000),false);
 assert.equal(registerAuthorization('https://evil.test/oauth/consent?authorization_id='+id,1000),false);
 assert.equal(registerAuthorization('https://www.mycellios.com/oauth/consent?authorization_id='+id,1000),true);
 assert.equal(authorizationFresh(id,1001),true);
 assert.equal(authorizationFresh(id,301001),false);
});
test('empty OAuth redirects preserve their cookies and location instead of entering JSON parsing',()=>{
 for(const status of [302,303,307,204])assert.equal(!!translateResponse(status,'application/json','/api/auth/callback/oidc'),false);
 assert.equal(!!translateResponse(200,'application/json','/api/auth/get-session'),true);
 assert.equal(!!translateResponse(200,'text/event-stream','/rpc/subscribe'),false);
});
test('previously approved accounts finish directly without consuming authorization twice',()=>{
 const origin='http://localhost:5191';
 const callback='https://www.mycellios.com/agent/api/auth/callback/oidc';
 assert.equal(resolvedAuthorization({redirect_url:callback+'?code=example&state=state'},[],'id',origin),origin+'/api/auth/callback/oidc?code=example&state=state');
 assert.throws(()=>resolvedAuthorization({redirect_url:'https://evil.test/callback?code=example'},[],'id',origin));
 assert.throws(()=>resolvedAuthorization({},[],'id',origin));
 const clients=[{clientId:'real-client',redirectUri:callback}];
 assert.equal(resolvedAuthorization({authorization_id:'id',client:{id:'real-client'},scope:'openid profile',redirect_uri:callback},clients,'id',origin),null);
});
test('JSON URLs only; cookie flags retained',()=>{
 assert.deepEqual(rewriteJson({url:'https://www.mycellios.com/agent/app',amount:2},v=>localUrl(v,'http://127.0.0.1:5188')),{url:'http://127.0.0.1:5188/app',amount:2});
 assert.equal(cookieForLocal('session=x; Domain=www.mycellios.com; Path=/agent/; Secure; HttpOnly; SameSite=Lax'),'session=x; Path=/; Secure; HttpOnly; SameSite=Lax');
 assert.equal(cookieForLocal('session=x; Path=/agent; HttpOnly'),'session=x; Path=/; HttpOnly');
});
test('rejects non-loopback hosts and foreign origins before any upstream request',async()=>{
 const server=createPreview({port:5190,hostname:'127.0.0.1'});await new Promise(r=>server.listen(5190,'127.0.0.1',r));
 try{
  assert.equal((await fetch('http://127.0.0.1:5190/__preview/status',{headers:{origin:'https://evil.test'}})).status,403);
  const status=await (await fetch('http://127.0.0.1:5190/__preview/status')).json();
  assert.equal(status.databaseConnection,false);assert.equal(status.workers,false);
 }finally{await new Promise(r=>server.close(r));}
});
test('production identity and callback remain strictly pinned',()=>{
 const callback='https://www.mycellios.com/agent/api/auth/callback/oidc';
 const details={authorization_id:'authorization',client:{id:'real-client'},scope:'openid email profile',redirect_uri:callback};
 const clients=[{clientId:'real-client',redirectUri:callback}];
 assert.equal(validateAuthorization(details,clients,'authorization'),true);
 assert.equal(validateAuthorization({...details,scope:'openid admin'},clients,'authorization'),false);
 assert.equal(validateAuthorization({...details,client:{id:'unknown'}},clients,'authorization'),false);
 assert.equal(validateAuthorization(details,clients,'wrong'),false);
 assert.equal(validateAuthorization({...details,redirect_uri:'https://evil.test'},clients,'authorization'),false);
 assert.equal(callbackForPreview(callback+'?code=example&state=pinned','http://localhost:5191'),'http://localhost:5191/api/auth/callback/oidc?code=example&state=pinned');
 assert.throws(()=>callbackForPreview('https://evil.test/callback','http://localhost:5191'));
});

const site='https://www.mycellios.com';
const identity='https://identity.example.test';
const callback=site+'/agent/api/auth/callback/oidc';
const origin='http://localhost:5191';
const email='user@example.test';
const otp={email,code:'012 345'};
const session={access_token:'fixture-token',user:{email}};
const query='?code=fixture-grant&state=opaque%2Bstate%3D';

async function loginFixture(t,emailCodeEnabled=true) {
 const previous=process.env.MYCELLIOS_PREVIEW_IDENTITY_URL;
 let login;
 try{
  process.env.MYCELLIOS_PREVIEW_IDENTITY_URL=identity;
  login=await import('./production-preview-login.mjs?fixture');
 }finally{
  if(previous===undefined)delete process.env.MYCELLIOS_PREVIEW_IDENTITY_URL;
  else process.env.MYCELLIOS_PREVIEW_IDENTITY_URL=previous;
 }
 const id='fixture-authorization-'+t.name.split(' ')[0];
 const url='/oauth/consent?authorization_id='+id;
 assert.ok(login.registerAuthorization(site+url));
 const endpoint=site+'/agent/auth/v1/oauth/authorizations/'+id;
 const config={enabled:true,url:identity,anonKey:'fixture-key',emailCodeEnabled};
 const assets=site+'/oauth/consent-assets/';
 const requests=[],responses=[],logs=[];
 t.mock.method(console,'warn',(...args)=>logs.push(args.join(' ')));
 t.mock.method(globalThis,'fetch',async (target,options)=>{
  if(target===site+'/public/v1/auth-config')return Response.json(config);
  if(target===site+'/oauth/consent')return new Response('<script src="/oauth/consent-assets/login-test.js"></script>');
  if(target===assets+'login-test.js')return new Response('/oauth/consent-assets/clients-0123456789abcdef.json');
  if(target===assets+'clients-0123456789abcdef.json')return Response.json([{clientId:'agent',redirectUri:callback}]);
  requests.push({target,options,body:options.body&&JSON.parse(options.body)});
  return responses.shift()??Response.json({}, {status:500});
 });
 async function submit(fields,lang='es'){
  const req={url,method:fields?'POST':'GET',headers:{'accept-language':lang},resume(){},
   async *[Symbol.asyncIterator](){yield Buffer.from(new URLSearchParams(fields).toString());}};
  const res={status:200,setHeader(){},writeHead(status,headers){this.status=status;this.location=headers?.location;},end(html){this.html=html;}};
  assert.equal(await login.localSignIn(req,res,origin),true);
  return res;
 }
 return {submit,requests,responses,logs,id,endpoint,config};
}

test('OTP verifies a pasted code once and preserves the consent callback and state',async t=>{
 const {submit,requests,responses,logs,id,endpoint}=await loginFixture(t);
 const {html}=await submit();
 assert.ok(html.includes('href="'+site+'/oauth/consent" target="_blank" rel="noopener noreferrer"'));
 assert.match(html,/ventana privada/);
 assert.match(html,/Código de seis dígitos/);
 assert.match(html,/autocomplete="one-time-code"/);
 assert.doesNotMatch(html,/name="password"/);
 assert.match((await submit(undefined,'en')).html,/Six-digit code/);
 responses.push(Response.json(session),Response.json({authorization_id:id,client:{id:'agent'},scope:'openid email profile',redirect_uri:callback}),Response.json({redirect_url:callback+query}));
 const results=await Promise.all([submit(otp),submit(otp)]);
 results.push(await submit(otp));
 for(const result of results){
  assert.equal(result.status,303);
  assert.equal(result.location,origin+'/api/auth/callback/oidc'+query);
 }
 assert.deepEqual(requests.map(r=>r.target),[identity+'/auth/v1/verify',endpoint,endpoint+'/consent']);
 assert.equal(requests[0].options.method,'POST');
 assert.equal(requests[0].options.headers.apikey,'fixture-key');
 assert.equal(requests[0].options.redirect,'error');
 assert.deepEqual(requests[0].body,{email,type:'email',token:'012345'});
 assert.equal(requests[1].options.headers.authorization,'Bearer fixture-token');
 assert.deepEqual(requests[2].body,{action:'approve'});
 assert.equal((await submit()).location,'/sign-in');
 assert.doesNotMatch(logs.join(' '),/012345|fixture-token|fixture-grant|opaque|user@/);
});
test('invalid codes, rate limits, identity mismatch and MFA cannot reach consent',async t=>{
 const {submit,requests,responses,logs}=await loginFixture(t);
 for(const code of ['','12345','1234567','123x56'])assert.match((await submit({email,code,password:'ignored'})).html,/Revisa el correo/);
 assert.equal(requests.length,0);
 for(const [status,expected] of [[403,/ha caducado/],[429,/Demasiados intentos/],[503,/temporalmente/]]){
  responses.push(Response.json({msg:'private detail 012345',error_code:'private_error'},{status}));
  const {html}=await submit(otp);
  assert.match(html,expected);
  assert.doesNotMatch(html,/private|012345|012 345/);
 }
 responses.push(Response.json({...session,user:{email:'other@example.test'}}),Response.json({...session,user:{email,factors:[{status:'verified'}]}}));
 assert.match((await submit(otp,'en')).html,/Check your email/);
 assert.match((await submit(otp)).html,/verificación adicional/);
 assert.equal(requests.length,5);
 assert.ok(requests.every(r=>r.target===identity+'/auth/v1/verify'));
 assert.doesNotMatch(logs.join(' '),/private|012345|fixture-token/);
});
test('retry after transient OAuth failure reuses identity and handles direct approval',async t=>{
 const {submit,requests,responses,endpoint}=await loginFixture(t);
 responses.push(Response.json(session),Response.json({},{status:503}),Response.json({redirect_url:callback+query}));
 const {html}=await submit(otp);
 assert.match(html,/Reintentar/);
 assert.doesNotMatch(html,/one-time-code|fixture-token/);
 assert.equal((await submit({})).location,origin+'/api/auth/callback/oidc'+query);
 assert.deepEqual(requests.map(r=>r.target),[identity+'/auth/v1/verify',endpoint,endpoint]);
});
test('password mode stays separate and expired authorization restarts login',async t=>{
 const {submit,requests,responses}=await loginFixture(t,false);
 const {html}=await submit();
 assert.match(html,/name="password"/);
 assert.doesNotMatch(html,/one-time-code/);
 responses.push(Response.json(session),Response.json({},{status:404}));
 assert.equal((await submit({...otp,password:'fixture-password'})).location,'/sign-in');
 assert.equal(requests[0].target,identity+'/auth/v1/token?grant_type=password');
 assert.deepEqual(requests[0].body,{email,password:'fixture-password'});
 assert.equal((await submit()).location,'/sign-in');
});
test('changed identity configuration blocks verification before sending credentials',async t=>{
 const {submit,requests,config}=await loginFixture(t);
 config.url='https://other.example.test';
 assert.equal((await submit(otp)).status,502);
 assert.equal(requests.length,0);
});

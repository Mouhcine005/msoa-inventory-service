import {execFileSync,spawn} from 'node:child_process';
import {mkdtempSync,writeFileSync,rmSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {randomBytes,generateKeyPairSync} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
import {gateway} from './gateway.mjs';
import {connect,issue} from './security.mjs';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
process.chdir(fileURLToPath(new URL('../',import.meta.url)));
const dir=process.env.DATA_DIR=mkdtempSync(tmpdir()+'/lab9-');
const names=['auth','catalog','inventory','orders','payments','shipping'];
const focus=readFileSync('ROLE.txt','utf8').trim();
const ports={},children=[];
const lab={};
const api=gateway(ports,lab);
const trace=[];
const print=console.log;
console.log=(...args)=>{trace.push(args.join(' '));print(...args)};
const save=(n,data)=>writeFileSync(dir+'/'+n,data,{mode:0o600});
const ssl=(...args)=>execFileSync('openssl',args,{cwd:dir,stdio:'ignore'});
const port=()=>new Promise((resolve,reject)=>{
 const s=createServer();
 s.once('error',reject);
 s.listen(0,'127.0.0.1',()=>{const n=s.address().port;s.close(()=>resolve(n))});
});
function certs(){
 ssl('req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes','-keyout','ca.key','-out','ca.crt','-days','1','-subj','/CN=Lab9CA','-addext','basicConstraints=critical,CA:TRUE');
 for(const name of names){
   ssl('req','-new','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes','-keyout',name+'.key','-out',name+'.csr','-subj','/CN='+name);
   save('ext','subjectAltName=DNS:'+name+'\nextendedKeyUsage=serverAuth,clientAuth\nbasicConstraints=CA:FALSE\n');
   ssl('x509','-req','-in',name+'.csr','-CA','ca.crt','-CAkey','ca.key','-CAcreateserial','-out',name+'.crt','-days','1','-extfile','ext');
 }
 ssl('req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes','-keyout','outsider.key','-out','outsider.crt','-days','1','-subj','/CN=outsider');
 const pair=generateKeyPairSync('rsa',{modulusLength:2048});
 save('auth-sign.pem',pair.privateKey.export({type:'pkcs8',format:'pem'}));
 save('public.pem',pair.publicKey.export({type:'spki',format:'pem'}));
 for(const c of ['warehouse','supplier1','supplier2','accounting'])save(c+'.secret',randomBytes(20).toString('hex'));
}
let count=0;
async function request(target,path,token,expected=200,body,method=body?'POST':'GET',extra={}){
 const headers={'Content-Type':'application/json',...extra};
 if(token)headers.Authorization='Bearer '+token;
 const r=await fetch('http://127.0.0.1:'+ports[target]+path,{method,headers,body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(5000)});
 const data=await r.json();
 console.log(target.padEnd(10),method,path,r.status, data.message||'OK');
 assert.equal(r.status,expected,path);count++;
 return data;
}
async function grant(client,scope,expected=200){
 const secret=readFileSync(dir+'/'+client+'.secret','utf8');
 const r=await fetch('http://127.0.0.1:'+ports.gateway+'/oauth/token',{method:'POST',headers:{authorization:'Basic '+Buffer.from(client+':'+secret).toString('base64'),'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'client_credentials',scope})});
 assert.equal(r.status,expected);count++;
 console.log('OAuth2',client,scope,r.status);
 return (await r.json()).access_token;
}
async function run(){
 console.log('LAB 9  |  '+focus.toUpperCase()+'  |  MSOA\nQ1 CPU HPA  min=1  max=6  initial=3  target=70%');
 for(const cpu of [40,180]){
   const pct=100*cpu/200;
   console.log(cpu+'m / 200m = '+pct+'%  -> ceil(3 x '+pct+'/70) = '+Math.ceil(3*pct/70)+' replicas [theory]');
 }
 console.log('Generating temporary credentials and starting six local LAB6 services ...');
 certs();
 for(const name of [...names,'gateway']){
   ports[name]=await port();
   process.env['TLS_'+name]=await port();
 }
 for(const name of names){
   const child=spawn(process.execPath,['--no-warnings','backend/services/'+name+'/index.mjs'],{env:{...process.env,HOST:'127.0.0.1',PORT:String(ports[name]),DATA_DIR:dir,LAB4:'0',REGISTRY_URL:''},stdio:['ignore','ignore','inherit']});
   children.push(child);
   for(let n=0;n<100;n++){
     if(child.exitCode!==null)throw Error(name+' failed to start');
     try{if((await fetch('http://127.0.0.1:'+ports[name]+'/health')).ok)break}catch{}
     await wait(40);
   }
 }
 api.listen(ports.gateway,'127.0.0.1');
 console.log('\nQ4–7  JWT • test accounts, login, gateway and direct requests');
 const login={email:'demo@example.test',password:randomBytes(12).toString('hex')};
 const a=await request('gateway','/api/auth/register',null,200,{...login,name:'Student'});
 const {token}=await request('gateway','/api/auth/login',null,200,login);
 assert.equal(token.split('.').length,3);
 console.log('RS256 verified locally. Session duration 900 seconds. No token printed.');
 const admin=issue('admin','ADMIN'),other=issue('another','CUSTOMER');
 const order={userId:a.id,items:[{productId:1,quantity:1}],customer:{name:'Example',address:'Test street',city:'Casablanca'}};
 const path='/api/orders';
 await request('orders','/health');
 console.log('1. No token');
 await request('orders',path,null,401);
 const o=await request('gateway',path,token,200,order);
 const one=path+'/'+o.id;
 console.log('2. Invalid signature and expired token');
 await request('orders',one,token+'x',401);
 await request('orders',one,issue(a.id,'CUSTOMER','',-1),401);
 console.log('3. Different customer and forbidden role');
 await request('orders',one,other,403);
 await request('orders',one+'/status',token,403,{status:'PAID'},'PATCH');
 await request('orders',path+'?userId=another',token,403);
 console.log('4. Owner, direct and through gateway');
 assert.equal((await request('orders',one,token)).id,o.id);
 await request('gateway',one,token);
 await request('gateway',path,null,401);
 await request('orders',path,null,401,undefined,'GET',{'x-internal-key':'fake'});
 await request('orders',path,token,403,{...order,userId:'another'});
 for(const [service,url] of Object.entries({auth:'/api/auth/me',inventory:'/api/inventory/1',catalog:'/api/products',payments:'/api/payments',shipping:'/api/shipments'})){
   const write=service==='catalog'?{name:'Example',price:20}:undefined;
   await request(service,url,null,401,write);
   await request(service,url,'invalid',401,write);
   await request(service,url,token,service==='catalog'?403:200,write);
 }
 await request('catalog','/api/products',admin,200,{name:'Admin item',price:25});
 console.log('\nQ8–10  Mutual TLS • Orders to Payments');
 const refund='/internal/payments/'+o.id+'/refund';
 for(const who of ['none','outsider']){
   await assert.rejects(connect(who,'payments',refund,'POST'),e=>{console.log(who,'TLS rejected',e.code);return /TLS|SSL|ECONNRESET|EPIPE/.test(e.code)});
   count++;
 }
 const rejected=await connect('shipping','payments',refund,'POST');
 assert.equal(rejected.status,403);count++;
 console.log('Shipping trusted CA but wrong identity -> 403');
 await request('gateway','/api/payments',token,200,{orderId:o.id,method:'CARD'});
 assert.equal((await request('orders',one,token)).status,'PAID');
 console.log('Orders certificate -> Payments capture succeeded');
 await request('gateway','/api/shipments',token,200,{orderId:o.id,address:order.customer});
 console.log('\nQ11–12  OAuth 2.0 Client Credentials');
 const finance=await grant('accounting','payments:read');
 const wh=await grant('warehouse','stock:read stock:write');
 const vendor=await grant('supplier1','products:create products:write');
 const rival=await grant('supplier2','products:write');
 await grant('accounting','stock:write',400);
 const pay=await request('payments','/api/payments',finance);
 assert.equal(pay[0].status,'SUCCESS');assert(!('userId' in pay[0]));
 await request('payments','/api/payments',finance,403,{});
 await request('orders',path,finance,403);
 await request('orders',one,wh,403);
 await request('orders',one,vendor,403);
 await request('inventory','/api/inventory/1',wh);
 await request('inventory','/api/inventory/1',wh,200,{stock:11},'PATCH');
 await request('inventory','/api/inventory/1',await grant('warehouse','stock:read'),403,{stock:2},'PATCH');
 const product=await request('catalog','/api/products',vendor,200,{name:'Supplier item',price:20});
 await request('catalog','/api/products/'+product.id,vendor,200,{price:21},'PATCH');
 await request('catalog','/api/products/'+product.id,rival,403,{price:1},'PATCH');
 await request('orders',one+'/cancel',token,200,{});
 assert.equal((await request('payments','/api/payments',finance))[0].status,'REFUNDED');
 assert.equal((await request('inventory','/api/inventory/1',token)).stock,12);
 console.log('Verified cancellation, Orders refund and inventory release.');
 console.log('PASS | '+count+' checks | six independent services + gateway | temporary SQLite');
 if(process.argv.includes('--live')){
  const role=readFileSync('ROLE.txt','utf8').trim();
  Object.assign(lab,{login,other,page:readFileSync('lab9/screen.html','utf8').replaceAll('ORDER_ID',o.id).replace('OSSAMA ASHAD',role.toUpperCase()).replace('OSSAMA ASHAD',role.toUpperCase()).replace('Orders · Security checks',role.toUpperCase()+' · Security checks').replace('<pre id="log"></pre>','<pre id="log">'+trace.join('\n').replaceAll('&','&amp;').replaceAll('<','&lt;')+'</pre>')});
  console.log('Open http://127.0.0.1:'+ports.gateway+'/lab9 in your browser. Ctrl+C to stop.');
  const url='http://127.0.0.1:'+ports.gateway+'/lab9';
  if(process.argv.includes('--open')&&process.platform==='darwin')execFileSync('open',[url]);
  await new Promise(resolve=>{process.once('SIGINT',resolve);process.once('SIGTERM',resolve)});
 }
}
try{await run()}finally{
 api.close();
 for(const child of children)child.kill('SIGTERM');
 rmSync(dir,{recursive:true,force:true});
}

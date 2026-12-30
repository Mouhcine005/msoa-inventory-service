import {generateKeyPairSync,sign,verify,randomUUID,randomBytes,timingSafeEqual} from 'node:crypto';
import {readFileSync} from 'node:fs';
import https from 'node:https';
import {URLSearchParams} from 'node:url';
import {AsyncLocalStorage} from 'node:async_hooks';
const read=file=>readFileSync(process.env.DATA_DIR+'/'+file);
const current=new AsyncLocalStorage();
const grants={accounting:['payments:read'],warehouse:['stock:read','stock:write'],supplier1:['products:create','products:write'],supplier2:['products:create','products:write']};
export function deny(status,message){throw Object.assign(new Error(message),{status})}
const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
export function issue(sub,role,scope='',ttl=900){
  const iat=Math.floor(Date.now()/1000);
  const data=encode({alg:'RS256',typ:'JWT'})+'.'+encode({iss:'msoa-auth',aud:'msoa-api',sub,role,scope,iat,exp:iat+ttl,jti:randomUUID()});
  return data+'.'+sign('sha256',Buffer.from(data),read('auth-sign.pem')).toString('base64url');
}
export function validate(header){
  try{
    const [,a,b,s]=/^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(header);
    const parse=x=>JSON.parse(Buffer.from(x,'base64url'));
    const h=parse(a);
    if(h.alg!=='RS256'||h.typ!=='JWT'||!verify('sha256',Buffer.from(a+'.'+b),read('public.pem'),Buffer.from(s,'base64url')))throw Error();
    const c=parse(b),now=Math.floor(Date.now()/1000);
    if(c.iss!=='msoa-auth'||c.aud!=='msoa-api'||!c.sub||typeof c.sub!=='string'||!c.jti||
      !['CUSTOMER','ADMIN','PARTNER'].includes(c.role)||typeof c.scope!=='string'||
      !Number.isInteger(c.exp)||!Number.isInteger(c.iat)||c.iat>now||c.exp<=now||c.exp-c.iat>900)throw Error();
    return {...c,id:c.sub};
  }catch{deny(401,'Missing, invalid or expired JWT')}
}
export function token(req,raw){
  const decoded=Buffer.from((req.headers.authorization||'').replace(/^Basic /,''),'base64').toString();
  const [client,pass]=decoded.split(':');
  if(!req.headers.authorization?.startsWith('Basic ')||!Object.hasOwn(grants,client)||decoded!==client+':'+pass||
    pass.length!==40||!timingSafeEqual(Buffer.from(pass,'utf8').length===40?Buffer.from(pass):Buffer.alloc(40),read(client+'.secret')))deny(401,'invalid_client');
  const form=new URLSearchParams(raw),scopes=(form.get('scope')||'').split(' ');
  if(form.get('grant_type')!=='client_credentials')deny(400,'unsupported_grant_type');
  if(scopes.some(s=>!grants[client].includes(s)))deny(400,'invalid_scope');
  return {access_token:issue(client,'PARTNER',scopes.join(' '),300),token_type:'Bearer',expires_in:300,scope:scopes.join(' ')};
}
export function guard(service,req,path){
  if(service==='auth' && ['/api/auth/register','/api/auth/login','/oauth/token'].includes(path))return;
  if(service==='catalog'&&req.method==='GET'&&path.startsWith('/products')&&!req.headers.authorization)return;
  if(req.peer){
    const caller=req.peer;
    const permitted=(caller==='orders'&&['inventory','catalog','payments','shipping'].includes(service))||
      (service==='orders'&&['payments','shipping'].includes(caller));
    if(!permitted)deny(403,'Unauthorized service identity');
    if(service!=='orders')return;
    req.user=validate(req.headers.authorization);
    if(req.user.role!=='CUSTOMER' && req.user.role!=='ADMIN')deny(403,'Customer required');
    return;
  }
  if(path.startsWith('/internal/'))deny(403,'mTLS required');
  const u=req.user=validate(req.headers.authorization);
  if(u.role==='PARTNER'){
    const resource=path.startsWith('/api/products')?'catalog':path.split('/')[2];
    if(!path.startsWith('/api/')||resource!==service||!['inventory','payments','catalog'].includes(service))deny(403,'Partner denied');
    return;
  }
  if((service==='catalog'&&req.method!=='GET'||service==='shipping'&&req.method==='PATCH'||service==='orders'&&path.endsWith('/status'))&&u.role!=='ADMIN')deny(403,'Administrator required');
}
export function scope(req,name){
  if(!req.user.scope.split(' ').includes(name))deny(403,'Insufficient scope');
}
export function tls(name){
  return {ca:read('ca.crt'),cert:read(name+'.crt'),key:read(name+'.key'),minVersion:'TLSv1.2'};
}
export function connect(from,to,path,method='GET',body){
  const context=current.getStore();
  return new Promise((resolve,reject)=>{
    const headers={'Content-Type':'application/json'};
    if(context?.headers.authorization)headers.authorization=context.headers.authorization;
    const request=https.request({...from==="none"?{ca:read("ca.crt")}:tls(from),hostname:'127.0.0.1',servername:to,port:process.env['TLS_'+to],path,method,headers,agent:false,timeout:3000},res=>{
      let data='';
      res.on('data',x=>data+=x);
      res.on('end',()=>{try{resolve({status:res.statusCode,data:JSON.parse(data)})}catch(e){reject(e)}});
    });
    request.on('error',reject);
    request.on('timeout',()=>request.destroy(Error('timeout')));
    request.end(body?JSON.stringify(body):undefined);
  });
}
export function secureListener(name,handler){
  const s=https.createServer({...tls(name),requestCert:true,rejectUnauthorized:true},(req,res)=>{
    req.peer=req.socket.getPeerCertificate().subject.CN;
    handler(req,res);
  });
  s.listen(+process.env['TLS_'+name],'127.0.0.1');
}
export function contextHandler(handler){return (req,res)=>current.run(req,()=>handler(req,res))}

import http from 'node:http';
import {validate,deny} from './security.mjs';
export function gateway(ports,lab){
  return http.createServer(async(req,res)=>{
    try{
      const path=new URL(req.url,'http://localhost').pathname;
      if(['/lab9','/example-login','/example-other'].includes(path)){
        res.setHeader('Cache-Control','no-store');
        if(path==='/lab9'){res.setHeader('Content-Type','text/html; charset=utf-8');return res.end(lab.page)}
        if(req.method!=='POST'||req.headers.origin!=='http://127.0.0.1:'+ports.gateway)deny(403,'Local demo only');
        if(path==='/example-other')return res.end(JSON.stringify({token:lab.other}));
        req.url='/api/auth/login';
        const reply=await fetch('http://127.0.0.1:'+ports.auth+req.url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(lab.login)});
        return res.end(await reply.text());
      }
      let target=path.split('/')[2];
      if(path==='/oauth/token')target='auth';
      if(path.startsWith('/products')||path.startsWith('/api/v2/products')||target==='products')target='catalog';
      if(target==='shipments')target='shipping';
      if(!Object.hasOwn(ports,target)||path.startsWith('/internal/'))deny(404,'Unknown path');
      if(!['/api/auth/login','/api/auth/register','/oauth/token'].includes(path)&&!(req.method==='GET'&&target==='catalog'&&path.startsWith('/products')))validate(req.headers.authorization);
      const headers={};
      for(const k of ['authorization','content-type','idempotency-key'])if(req.headers[k])headers[k]=req.headers[k];
      const r=http.request({host:'127.0.0.1',port:ports[target],path:req.url,method:req.method,headers},reply=>{
        res.writeHead(reply.statusCode,reply.headers);
        reply.pipe(res);
      });
      r.on('error',()=>{res.writeHead(502);res.end()});
      req.pipe(r);
    }catch(e){res.writeHead(e.status||500);res.end(JSON.stringify({message:e.message}))}
  });
}

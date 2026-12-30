// Local 5-second measurements or a persistent per-pod classroom CPU load.
import {performance} from 'node:perf_hooks';
import {setTimeout as wait} from 'node:timers/promises';
async function load(m,seconds){
 const t=performance.now(),start=process.cpuUsage();
 let x=0;
 for(let n=1;n<=seconds*10;n++){
   const target=n*m*100;
   while(true){
     const sample=process.cpuUsage(start);
     if(sample.user+sample.system>=target)break;
     for(let j=0;j<5000;j++)x=Math.sqrt(x+2);
   }
   await wait(Math.max(0,t+100*n-performance.now()));
 }
 const used=process.cpuUsage(start);
 const cpu=(used.user+used.system)/(performance.now()-t);
 console.log('Target '+m+'m | observed '+cpu.toFixed(1)+'m | '+(cpu/2).toFixed(1)+'% of 200m | calculated replicas from 3 = '+Math.ceil(3*cpu/140));
}
if(process.env.CPU_M){
 const m=Number(process.env.CPU_M);
 if(![40,180].includes(m))throw Error('Only 40 or 180 millicores allowed');
 while(true)await load(m,10);
}else{
 console.log('LOCAL PROCESS CPU • single simulated pod • no Kubernetes measurements');
 for(const m of [40,180])await load(m,5);
}

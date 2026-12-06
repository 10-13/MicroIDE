import {snippetCompletion} from "@codemirror/autocomplete";
let worker, counter=0, pending=new Map(), ready=false, snapshot;
function call(which,...args){
 return new Promise((resolve,reject)=>{
   const id=++counter;pending.set(id,{resolve,reject});worker.postMessage({id,which,args});
 });
}
export async function initialize(source,status){
 if(!window.crossOriginIsolated){status("Базовые подсказки · для rust-analyzer требуется изоляция страницы");return}
 let phase="загрузка описаний std";
 status("Загрузка rust-analyzer…");
 function failed(error){
   ready=false;worker?.terminate();
   for(const request of pending.values())request.reject(error);
   pending.clear();
   status("rust-analyzer · "+phase+": "+(error.message||String(error)));
 }
 try{
   const response=await fetch("./analyzer/std.json.gz");
   if(!response.ok)throw Error("HTTP "+response.status);
   const bytes=new Uint8Array(await response.arrayBuffer());
   const compressed=bytes[0]===0x1f&&bytes[1]===0x8b;
   const json=compressed?new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))):new Response(bytes);
   const libraries=await json.json();
   phase="запуск WASM";
   worker=new Worker("./analyzer/worker.js");
   let rejectStartup;
   const deadline=setTimeout(()=>rejectStartup(Error("нет ответа от worker за 90 с")),90000);
   try{
     await new Promise((resolve,reject)=>{
       rejectStartup=reject;
       worker.onerror=e=>{const err=Error(e.message||"ошибка worker");reject(err);failed(err)};
       worker.onmessage=({data})=>{
         if(data.startupError){const err=Error(data.startupError);reject(err);failed(err);return}
         if(data.id==="ra-worker-ready"){resolve();return}
         const p=pending.get(data.id);if(p){pending.delete(data.id);p.resolve(data.result)}
       };
     });
   }finally{clearTimeout(deadline)}
   phase="инициализация std";
   snapshot=source();await call("init",snapshot,...libraries);
   ready=true;phase="анализ кода";status("rust-analyzer готов");
 }catch(e){failed(e)}
}
export function isReady(){return ready}
export async function complete(ctx){
 const source=ctx.state.doc.toString(), pos=ctx.pos, line=ctx.state.doc.lineAt(pos);
 const prefix=ctx.matchBefore(/[\p{L}\p{N}_]*$/u);
 if(!ctx.explicit&&!prefix?.text&&!/[.:]$/.test(line.text.slice(0,pos-line.from)))return null;
 try{
   // Message order preserves update/completions pairs while typing rapidly.
   if(source!==snapshot){snapshot=source;call("update",source).catch(()=>{})}
   const byteColumn=new TextEncoder().encode(source.slice(line.from,pos)).length+1;
   const entries=await call("completions",line.number,byteColumn);
   if(ctx.aborted||!entries?.length)return null;
   const options=entries.filter(e=>!e.additionalTextEdits?.length).map(e=>{
     const label=e.label.replace(/\((?:…|\.\.\.)?\)$/,"");
     const info=typeof e.documentation==="string"?e.documentation:e.documentation?.value;
     let template=(e.insertText||label).replace(/\$\{\d+:([^}]*)\}/g,"\${$1}").replace(/\$0/g,"\${}");
     const item={label,detail:e.detail,info:info||e.detail,type:["method","function","constructor","property","variable","class","interface"][e.kind]||"text"};
     return snippetCompletion(template,item);
   });
   return {from:prefix?.from??pos,options,validFor:/^[\p{L}\p{N}_]*$/u};
 }catch{return null}
}

/* Sagoverkstaden – fristående läge.
   Ersätter Claude-funktionerna med: valfri AI (Gemini, Claude, ChatGPT, inbyggd Chrome/Edge-AI, lokal WebLLM),
   lagring i webbläsaren (IndexedDB), ljudfiler, nedladdningar och ElevenLabs direkt. */
(function(){
'use strict';
window.SV_STANDALONE=true;
const CFG_KEY='sv:ai';
const cfg=()=>{try{return JSON.parse(localStorage.getItem(CFG_KEY)||'{}')}catch(e){return{}}};
const saveCfg=c=>{try{localStorage.setItem(CFG_KEY,JSON.stringify(c))}catch(e){}};

/* ---------- IndexedDB-lager ---------- */
let dbp=null;
function idb(){if(dbp)return dbp;dbp=new Promise((res,rej)=>{const r=indexedDB.open('sagoverkstaden',1);r.onupgradeneeded=()=>{r.result.createObjectStore('kv')};r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});return dbp}
async function tx(mode,fn){const d=await idb();return new Promise((res,rej)=>{const t=d.transaction('kv',mode);const st=t.objectStore('kv');let out;Promise.resolve(fn(st,v=>out=v)).catch(rej);t.oncomplete=()=>res(out);t.onerror=()=>rej(t.error);t.onabort=()=>rej(t.error)})}
const kv={
  get:k=>tx('readonly',(s,set)=>{const r=s.get(k);r.onsuccess=()=>set(r.result)}),
  set:(k,v)=>tx('readwrite',s=>{s.put(v,k)}),
  del:k=>tx('readwrite',s=>{s.delete(k)}),
  list:p=>tx('readonly',(s,set)=>{const out=[];const r=s.openCursor(IDBKeyRange.bound(p,p+'￿'));r.onsuccess=()=>{const c=r.result;if(c){out.push([c.key,c.value]);c.continue()}else set(out)}})
};

/* ---------- db (samma form som Claudes) ---------- */
function snap(id,data){return{id,exists:data!==undefined,data:()=>data}}
function collection(path){
  const base='doc:'+path+'/';
  const q=(filters)=>({where:(f,op,v)=>q([...filters,[f,op,v]]),orderBy:()=>q(filters),limit:()=>q(filters),
    get:async()=>{const rows=await kv.list(base);const docs=rows.filter(([k])=>!k.slice(base.length).includes('/')).map(([k,v])=>snap(k.slice(base.length),v)).filter(d=>filters.every(([f,op,v])=>op==='=='?d.data()[f]===v:true));return{docs,size:docs.length,empty:!docs.length}},
    onSnapshot:()=>()=>{}});
  return Object.assign(q([]),{doc:id=>({id,get:async()=>snap(id,await kv.get(base+id)),set:async v=>kv.set(base+id,JSON.parse(JSON.stringify(v))),update:async v=>{const o=await kv.get(base+id)||{};await kv.set(base+id,Object.assign(o,JSON.parse(JSON.stringify(v))))},delete:async()=>kv.del(base+id)})});
}
const db={collection,doc:p=>{const i=p.lastIndexOf('/');return collection(p.slice(0,i)).doc(p.slice(i+1))}};
const user={id:async()=>'local',me:async()=>({id:'local',name:''}),isOwner:()=>true,canEdit:()=>true,can:()=>true,profiles:async()=>({})};

/* ---------- ljudfiler (assets) ---------- */
const uid=()=>Date.now().toString(36)+Math.random().toString(36).slice(2,8);
const assets={
  upload:async(blob)=>{const id=uid();await kv.set('asset:'+id,blob);return{id,url:URL.createObjectURL(blob),sizeBytes:blob.size,contentType:blob.type}},
  list:async()=>{const rows=await kv.list('asset:');return{assets:rows.map(([k,b])=>({id:k.slice(6),sizeBytes:b.size,contentType:b.type})),usage:{bytes:rows.reduce((a,[,b])=>a+(b.size||0),0)}}},
  delete:async id=>kv.del('asset:'+id)
};
const realFetch=window.fetch.bind(window);
window.fetch=async(input,init)=>{const u=typeof input==='string'?input:(input&&input.url)||'';
  const m=/^\/_blob\/([A-Za-z0-9]+)$/.exec(u);if(m){const b=await kv.get('asset:'+m[1]);return b?new Response(b,{status:200}):new Response('',{status:404})}
  return realFetch(input,init)};

/* ---------- nedladdning ---------- */
const downloads={save:async({filename,data})=>{const b=data instanceof Blob?data:new Blob([data]);
  if(/iPhone|iPad|iPod/.test(navigator.userAgent)&&navigator.canShare){const f=new File([b],filename,{type:b.type||'application/octet-stream'});if(navigator.canShare({files:[f]})){try{await navigator.share({files:[f]});return{status:'saved'}}catch(e){if(e&&e.name==='AbortError')throw{code:'declined'}}}}
  const a=document.createElement('a');a.href=URL.createObjectURL(b);a.download=filename;document.body.appendChild(a);a.click();setTimeout(()=>{a.remove()},1500);return{status:'saved'}}};

/* ---------- AI-motorer ---------- */
function msgs(input){return typeof input==='string'?[{role:'user',content:input}]:input}
async function sse(resp,onDelta,pick){const rd=resp.body.getReader(),dec=new TextDecoder();let buf='',all='';
  for(;;){const{done,value}=await rd.read();if(done)break;buf+=dec.decode(value,{stream:true});let i;while((i=buf.indexOf('\n'))>=0){const line=buf.slice(0,i).trim();buf=buf.slice(i+1);if(!line.startsWith('data:'))continue;const d=line.slice(5).trim();if(!d||d==='[DONE]')continue;try{const t=pick(JSON.parse(d));if(t){all+=t;onDelta(all)}}catch(e){}}}
  return all}
async function apiErr(r,name){let t='';try{t=await r.text()}catch(e){}const low=t.toLowerCase();
  const code=r.status===401||r.status===403||/api key|api_key|invalid.*key|unauthori/.test(low)?'bad_key':r.status===429||/quota|rate/.test(low)?'rate_limited':'tool_error';
  return{code,message:name+': '+(t.slice(0,240)||r.status)}}
function bestModel(ids,prefs){for(const re of prefs){const m=ids.filter(i=>re.test(i)).sort().reverse()[0];if(m)return m}return ids[0]}
const ENGINES={
  gemini:{label:'Google Gemini',key:true,keyUrl:'https://aistudio.google.com/apikey',note:'Gratis nyckel med ett Google-konto.',
    U:'https://generativelanguage.googleapis.com/v1beta/',
    /* nyckeln skickas som ?key= eller i huvudet x-goog-api-key (nya AQ.-nycklar) – det som fungerar sparas */
    req(c,path,init,ms,outer){const hdr=!!this._hdr,ac=new AbortController();let to=false;const tm=setTimeout(()=>{to=true;ac.abort()},ms);const stop=()=>ac.abort();if(outer)outer.addEventListener('abort',stop,{once:true});
      const url=this.U+path+(hdr?'':(path.includes('?')?'&':'?')+'key='+encodeURIComponent(c.geminiKey));
      const h=Object.assign({},init&&init.headers||{},hdr?{'x-goog-api-key':c.geminiKey}:{});
      return realFetch(url,Object.assign({},init,{headers:h,signal:ac.signal})).then(r=>{clearTimeout(tm);return r},e=>{clearTimeout(tm);if(outer&&outer.aborted)throw{code:'cancelled'};throw{code:'net',slow:to,message:to?'svarade inte på '+Math.round(ms/1000)+' s':String(e&&e.message||e)}}).finally(()=>{if(outer)outer.removeEventListener('abort',stop)})},
    async model(c){if(this._list)return this._list[0];
      let ids=[];
      for(let k=0;k<2;k++){try{const r=await this.req(c,'models?pageSize=200',{},12000);DBGlog('Gemini modellista '+r.status+(this._hdr?' (nyckel i huvud)':''));
          if(r.ok){ids=((await r.json()).models||[]).filter(m=>(m.supportedGenerationMethods||[]).includes('generateContent')).map(m=>m.name.replace('models/','')).filter(i=>/^gemini/.test(i)&&!/(image|tts|live|audio|embedding|computer|thinking-exp|vision)/.test(i));break}
          if(r.status===400||r.status===401||r.status===403){const er=await apiErr(r,'Gemini');if(k===0){this._hdr=!this._hdr;continue}throw er}break}
        catch(e){if(e&&e.code&&e.code!=='net')throw e;DBGlog('Gemini modellista: '+(e&&e.message));this._hdr=!this._hdr}}
      const pick=re=>ids.filter(i=>re.test(i)).sort().reverse()[0];
      /* stabila modeller först, den allra nyaste sist (den har varit överbelastad) */
      const list=['gemini-2.5-flash',pick(/^gemini-[\d.]+-flash-lite$/)||'gemini-2.5-flash-lite',pick(/^gemini-[\d.]+-flash$/),pick(/^gemini-[\d.]+-flash-preview$/),'gemini-2.0-flash'].filter((x,i,a)=>x&&a.indexOf(x)===i&&(!ids.length||ids.includes(x)));
      this._list=list.length?list:['gemini-2.5-flash','gemini-2.5-flash-lite'];DBGlog('Gemini modeller: '+this._list.join(', '));return this._list[0]},
    body(m,model,stream){const th=/^gemini-3/.test(model)?{thinkingLevel:'low'}:/^gemini-2\.5/.test(model)?{thinkingBudget:0}:null;
      return JSON.stringify({contents:m.map(x=>({role:x.role==='assistant'?'model':'user',parts:[{text:x.content}]})),generationConfig:Object.assign({temperature:.9,maxOutputTokens:8192},th&&!this._noThink?{thinkingConfig:th}:{})})},
    txt(j){return(((j.candidates||[])[0]||{}).content||{parts:[]}).parts.filter(p=>!p.thought).map(p=>p.text||'').join('')},
    busy(st,msg){return[429,500,502,503,504,404].includes(st)||/overload|high demand|unavailable|not found|exhausted/i.test(msg)},
    async run(input,o,c){await this.model(c);const m=msgs(input);
      const models=[this._ok,...this._list].filter((x,i,a)=>x&&a.indexOf(x)===i);let lastErr=null;
      for(const model of models){
        /* 1) strömmat svar (texten syns medan den skrivs) */
        let t0=Date.now(),got=0,ns=false;try{ns=Date.now()-(+localStorage.getItem('sv:gemNS')||0)<86400000}catch(e){}
        if(!ns)try{DBGlog('Gemini '+model+': strömmar');
          const r=await this.req(c,'models/'+model+':streamGenerateContent?alt=sse',{method:'POST',headers:{'content-type':'application/json'},body:this.body(m,model,true)},25000,o.signal);
          DBGlog('Gemini '+model+' svarade '+r.status+' efter '+Math.round((Date.now()-t0)/1000)+' s');
          if(!r.ok){const er=await apiErr(r,'Gemini');if(r.status===400&&/thinking/i.test(er.message)&&!this._noThink){this._noThink=true;DBGlog('Gemini: utan tänkinställning');return this.run(input,o,c)}
            if(this.busy(r.status,er.message)){lastErr=er;DBGlog('Gemini '+model+' upptagen ('+r.status+') – nästa modell');continue}throw er}
          o.onAlive&&o.onAlive();
          const out=await sse(r,t=>{if(!got)DBGlog('Gemini första text efter '+Math.round((Date.now()-t0)/1000)+' s');got=t.length;o.onText&&o.onText({text:t})},j=>this.txt(j));
          if(out&&out.length>20){this._ok=model;return out}
          DBGlog('Gemini '+model+': tomt strömsvar');}
        catch(e){if(e&&e.code==='cancelled')throw e;if(e&&e.code&&e.code!=='net')throw e;
          DBGlog('Gemini '+model+' ström: '+(e&&e.message||e)+' ('+got+' tecken)');lastErr={code:'tool_error',message:'Gemini: '+(e&&e.message||e)};this._streamFail=!got;
          if(got>2000)throw lastErr}
        /* 2) samma modell utan strömning (ett enda svar) – fungerar när telefonen tappar strömmen */
        t0=Date.now();
        try{DBGlog('Gemini '+model+': helt svar');o.onAlive&&o.onAlive();
          const ka=setInterval(()=>o.onAlive&&o.onAlive(),10000);let r;
          try{r=await this.req(c,'models/'+model+':generateContent',{method:'POST',headers:{'content-type':'application/json'},body:this.body(m,model,false)},100000,o.signal)}finally{clearInterval(ka)}
          DBGlog('Gemini '+model+' helt svar '+r.status+' efter '+Math.round((Date.now()-t0)/1000)+' s');
          if(!r.ok){const er=await apiErr(r,'Gemini');if(this.busy(r.status,er.message)){lastErr=er;continue}throw er}
          const out=this.txt(await r.json());if(out){if(this._streamFail){try{localStorage.setItem('sv:gemNS',String(Date.now()))}catch(e){}DBGlog('Gemini: strömning fungerar inte här – använder helt svar i ett dygn')}o.onText&&o.onText({text:out});this._ok=model;return out}}
        catch(e){if(e&&e.code==='cancelled')throw e;if(e&&e.code&&e.code!=='net')throw e;DBGlog('Gemini '+model+' helt svar: '+(e&&e.message||e));lastErr={code:'tool_error',message:'Gemini: '+(e&&e.message||e)}}
      }
      if(lastErr&&/high demand|overload|503|exhausted|429/i.test(lastErr.message))lastErr={code:'rate_limited',message:'Gemini är överbelastad just nu.'};
      throw lastErr||{code:'tool_error',message:'Gemini svarade inte'}},
    /* snabb kontroll av varje modell, visas under Testa */
    async check(c,show){this._list=null;await this.model(c);const res=[];
      for(const model of this._list){const t0=Date.now();show&&show('Provar '+model+' …');
        try{const r=await this.req(c,'models/'+model+':generateContent',{method:'POST',headers:{'content-type':'application/json'},body:this.body([{role:'user',content:'Svara bara: Hej!'}],model,false)},20000);
          const ok=r.ok;let t='';if(ok)t=this.txt(await r.json());else t=(await apiErr(r,'')).message.slice(0,80);
          res.push({model,ok,st:r.status,s:((Date.now()-t0)/1000).toFixed(1),t});if(ok&&!this._ok)this._ok=model}
        catch(e){if(e&&e.code&&e.code!=='net'){res.push({model,ok:false,st:e.code,s:((Date.now()-t0)/1000).toFixed(1),t:e.message||''});if(e.code==='bad_key')break;continue}
          res.push({model,ok:false,st:'–',s:((Date.now()-t0)/1000).toFixed(1),t:e&&e.message||''})}}
      DBGlog('Gemini-test: '+res.map(x=>x.model+' '+(x.ok?'OK':x.st)+' '+x.s+' s').join(' | '));return res}},
  claude:{label:'Claude (Anthropic)',key:true,keyUrl:'https://console.anthropic.com/settings/keys',note:'Kostar en liten summa per saga.',
    H(c){return{'x-api-key':c.claudeKey,'anthropic-version':'2023-06-01','anthropic-dangerous-direct-browser-access':'true','content-type':'application/json'}},
    async model(c){if(c.claudeModel)return c.claudeModel;if(this._m)return this._m;try{const r=await realFetch('https://api.anthropic.com/v1/models?limit=100',{headers:this.H(c)});const j=await r.json();const ids=(j.data||[]).map(m=>m.id);return this._m=bestModel(ids,[/sonnet/,/opus/,/haiku/])}catch(e){return'claude-sonnet-5-5'}},
    async run(input,o,c){const model=await this.model(c);
      const r=await realFetch('https://api.anthropic.com/v1/messages',{method:'POST',headers:this.H(c),body:JSON.stringify({model,max_tokens:8000,stream:true,messages:msgs(input)}),signal:o.signal});
      if(!r.ok)throw await apiErr(r,'Claude');
      return sse(r,t=>o.onText&&o.onText({text:t}),j=>j.type==='content_block_delta'&&j.delta&&j.delta.text)}},
  openai:{label:'ChatGPT (OpenAI)',key:true,keyUrl:'https://platform.openai.com/api-keys',note:'Kostar en liten summa per saga.',
    H(c){return{authorization:'Bearer '+c.openaiKey,'content-type':'application/json'}},
    async model(c){if(c.openaiModel)return c.openaiModel;if(this._m)return this._m;try{const r=await realFetch('https://api.openai.com/v1/models',{headers:this.H(c)});const j=await r.json();
      const ids=(j.data||[]).map(m=>m.id).filter(i=>/^(gpt|chatgpt|o\d)/.test(i)&&!/(audio|realtime|transcribe|tts|image|search|instruct|embedding|codex)/.test(i));return this._m=bestModel(ids,[/^gpt-[\d.]+-mini$/,/^gpt-[\d.]+$/,/chat-latest/,/^gpt/])}catch(e){return'gpt-4o-mini'}},
    async run(input,o,c){const model=await this.model(c);
      const r=await realFetch('https://api.openai.com/v1/chat/completions',{method:'POST',headers:this.H(c),body:JSON.stringify({model,stream:true,messages:msgs(input)}),signal:o.signal});
      if(!r.ok)throw await apiErr(r,'ChatGPT');
      return sse(r,t=>o.onText&&o.onText({text:t}),j=>((j.choices||[])[0]||{}).delta&&j.choices[0].delta.content)}},
  free:{label:'Gratis-AI (inget konto)',note:'Fungerar direkt utan konto och utan nyckel. Kan behöva vänta en stund mellan förfrågningar.',
    async run(input,o){for(let tries=0;tries<6;tries++){
        const r=await realFetch('https://text.pollinations.ai/openai',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({model:'openai-fast',messages:msgs(input),stream:true,max_tokens:8000,referrer:'sagoverkstaden'}),signal:o.signal});
        if(r.status===402||r.status===429){const wait=Math.min(45,+(r.headers.get('retry-after')||15)||15);if(o.onWait)o.onWait(wait);await new Promise(x=>setTimeout(x,wait*1000+300));continue}
        if(!r.ok)throw await apiErr(r,'Gratis-AI');
        const ct=r.headers.get('content-type')||'';
        if(/event-stream/.test(ct))return sse(r,t=>o.onText&&o.onText({text:t}),j=>((j.choices||[])[0]||{}).delta&&j.choices[0].delta.content);
        const t=await r.text();try{const j=JSON.parse(t);return((j.choices||[])[0]||{}).message?j.choices[0].message.content:t}catch(e){return t}}
      throw{code:'rate_limited',message:'Gratis-AI:n är upptagen just nu.'}}},
  builtin:{label:'Inbyggd AI i Chrome/Edge',note:'Gratis och helt lokalt på datorn. Kräver ny Chrome eller Edge på dator. Svenska stöds ännu inte officiellt, så texten kan bli sämre.',
    async status(){try{if(!('LanguageModel' in window))return'saknas';return await LanguageModel.availability()}catch(e){return'saknas'}},
    async run(input,o){if(!('LanguageModel' in window))throw{code:'tool_error',message:'Den här webbläsaren har ingen inbyggd AI.'};
      const s=await LanguageModel.create({monitor(m){m.addEventListener('downloadprogress',e=>o.onText&&o.onText({text:'.'.repeat(Math.round(e.loaded*50))}))}});
      try{const text=msgs(input).map(m=>m.content).join('\n\n');let all='';
        if(s.promptStreaming){for await(const ch of s.promptStreaming(text,{signal:o.signal})){all=ch.startsWith(all)?ch:all+ch;o.onText&&o.onText({text:all})}return all}
        return await s.prompt(text,{signal:o.signal})}finally{try{s.destroy()}catch(e){}}}},
  webllm:{label:'Lokal AI-modell (WebLLM)',note:'Gratis och helt lokalt. Första gången laddas en modell ner (ungefär 1,5–5 GB). Kräver en webbläsare med WebGPU och en hyfsat ny dator eller telefon.',
    async status(){return navigator.gpu?'tillgänglig':'saknas'},
    eng:null,cur:null,
    async engine(o,c){const W=await import('https://esm.run/@mlc-ai/web-llm@0.2');const list=(W.prebuiltAppConfig&&W.prebuiltAppConfig.model_list||[]).map(m=>m.model_id);
      const pref=c.webllmModel||bestModel(list.filter(i=>/q4f16_1/.test(i)),[/^gemma-2-9b-it/,/^Qwen2\.5-7B-Instruct-q/,/^gemma-2-2b-it/,/^Qwen2\.5-3B-Instruct/,/^Llama-3\.2-3B-Instruct/]);
      if(this.eng&&this.cur===pref)return this.eng;
      const p=document.getElementById('aiProg');
      this.eng=await W.CreateMLCEngine(pref,{initProgressCallback:r=>{o.onText&&o.onText({text:'.'.repeat(Math.round((r.progress||0)*50))});if(p)p.textContent='Laddar ner lokal AI: '+Math.round((r.progress||0)*100)+' %'}});this.cur=pref;
      const cc=cfg();cc.webllmReady=pref;saveCfg(cc);return this.eng},
    async run(input,o,c){const e=await this.engine(o,c);const ch=await e.chat.completions.create({messages:msgs(input),stream:true,temperature:.9});let all='';
      for await(const x of ch){const d=x.choices&&x.choices[0]&&x.choices[0].delta&&x.choices[0].delta.content;if(d){all+=d;o.onText&&o.onText({text:all})}}return all}}
};
/* vilka motorer som provas, i ordning; 'bridge' sist som reserv */
const IOS=/iPhone|iPad|iPod/i.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
/* lokala AI-modeller ryms inte i en iPhone: där används gratis-AI:n i stället. Lokala motorer får gratis-AI som reserv. */
async function chain(){const c=cfg();const want=c.engine||'none';
  if(want==='none')return[];
  if(want==='bridge')return['bridge'];
  if(IOS&&(want==='webllm'||want==='builtin')){if(!chain.told){chain.told=1;DBGlog('AI '+want+' fungerar inte på iPhone – gratis-AI skriver i stället')}return['free']}
  if(want!=='auto'){const e=ENGINES[want];if(!e)return[];if(e.key&&!c[want+'Key'])return[];return want==='free'?['free','bridge']:(want==='webllm'||want==='builtin'||want==='gemini')?[want,'free']:[want]}
  const out=[];for(const k of['gemini','claude','openai'])if(c[k+'Key'])out.push(k);
  if(await ENGINES.builtin.status()==='available')out.push('builtin');
  if(c.webllmReady&&navigator.gpu&&!IOS)out.push('webllm');
  out.push('free','bridge');return out}
async function pickEngine(){return(await chain())[0]||null}
/* ---------- din egen AI-app: frågan kopieras dit, svaret klistras in här ---------- */
const APPS=[
  {k:'chatgpt',n:'ChatGPT',u:q=>'https://chatgpt.com/?q='+q},
  {k:'claude',n:'Claude',u:q=>'https://claude.ai/new?q='+q},
  {k:'gemini',n:'Gemini',u:()=>'https://gemini.google.com/app'},
  {k:'copilot',n:'Copilot',u:q=>'https://copilot.microsoft.com/?q='+q}];
async function copyText(t){try{await navigator.clipboard.writeText(t);return true}catch(e){try{const ta=document.createElement('textarea');ta.value=t;ta.style.cssText='position:fixed;opacity:0';document.body.appendChild(ta);ta.select();const ok=document.execCommand('copy');ta.remove();return ok}catch(er){return false}}}
function bridgeAsk(prompt,validate,why){return new Promise((resolve,reject)=>{
  const c=cfg(),last=c.bridgeApp||'chatgpt';const ov=document.createElement('div');ov.className='mback svbridge';ov.setAttribute('role','dialog');ov.setAttribute('aria-modal','true');
  ov.innerHTML=`<div class="sheet" style="width:min(480px,100%)"><div class="row" style="justify-content:space-between;align-items:flex-start"><div><h2>Skriv med din AI-app</h2><p class="mini">${why?'Gratis-AI:n svarar inte just nu. ':''}Gratis med appen du redan har. Två steg.</p></div><button class="chipbtn" data-b="cancel">Avbryt</button></div>
    <div><div class="lbl" style="margin:0 0 6px">1. Öppna din AI-app</div><div class="bapps">${APPS.map(a=>`<button class="btn ${a.k===last?'':'sec'}" data-app="${a.k}">${a.n}</button>`).join('')}</div>
      <p class="mini" id="bInfo">Frågan kopieras och appen öppnas. Står frågan inte redan ifylld: klistra in den och skicka.</p></div>
    <div><div class="lbl" style="margin:0 0 6px">2. Kopiera svaret och kom tillbaka</div><p class="mini">Tryck på kopiera-knappen vid svaret (oftast uppe till höger i kodrutan), gå tillbaka hit och tryck:</p>
      <button class="btn go" data-b="paste" id="bPaste" style="width:100%">Klistra in svaret</button>
      <div id="bManual" hidden><textarea id="bText" rows="4" placeholder="Klistra in svaret här"></textarea><button class="btn sec" data-b="use" style="margin-top:6px">Använd svaret</button></div>
      <p class="mini stmsg" id="bMsg" aria-live="polite"></p></div>
    <details class="aimore"><summary>Visa frågan</summary><textarea readonly rows="4" style="margin-top:6px">${esc(prompt)}</textarea><button class="chipbtn" data-b="copy" style="margin-top:6px">Kopiera frågan</button></details></div>`;
  document.body.appendChild(ov);
  const msg=t=>{ov.querySelector('#bMsg').innerHTML=t};
  const done=(fn,v)=>{document.removeEventListener('visibilitychange',vis);ov.remove();fn(v)};
  const tryUse=t=>{t=String(t||'').trim();if(!t){msg('<b class="bad">Urklippet var tomt.</b> Kopiera svaret i AI-appen först.');return}
    try{const v=validate(t);const cc=cfg();saveCfg(Object.assign(cc,{bridgeApp:cc.bridgeApp||last}));done(resolve,v)}catch(e){msg('<b class="bad">Det där ser inte ut som hela svaret.</b> Kopiera hela svaret (kodrutan) och försök igen.');ov.querySelector('#bManual').hidden=false}};
  const vis=()=>{if(document.visibilityState==='visible'){const b=ov.querySelector('#bPaste');b&&b.classList.add('pulse')}};
  document.addEventListener('visibilitychange',vis);
  ov.onclick=async e=>{const t=e.target.closest('button');if(!t)return;
    if(t.dataset.app){const a=APPS.find(x=>x.k===t.dataset.app);const cc=cfg();cc.bridgeApp=a.k;saveCfg(cc);ov.querySelectorAll('[data-app]').forEach(b=>b.classList.toggle('sec',b!==t));
      const ok=await copyText(prompt);const q=encodeURIComponent(prompt);const url=q.length<7000?a.u(q):a.u('');
      ov.querySelector('#bInfo').innerHTML=ok?`Frågan är kopierad. ${a.k==='gemini'||q.length>=7000?'Klistra in den i '+a.n+' och skicka.':'Den står ifylld i '+a.n+' – skicka den.'}`:'Kopiera frågan under ”Visa frågan” och klistra in den i appen.';
      window.open(url,'_blank','noopener');return}
    if(t.dataset.b==='cancel'){done(reject,{code:'cancelled'});return}
    if(t.dataset.b==='copy'){await copyText(prompt);msg('Frågan är kopierad.');return}
    if(t.dataset.b==='use'){tryUse(ov.querySelector('#bText').value);return}
    if(t.dataset.b==='paste'){try{tryUse(await navigator.clipboard.readText())}catch(er){ov.querySelector('#bManual').hidden=false;msg('Klistra in svaret i rutan nedan (håll inne och välj Klistra in).');ov.querySelector('#bText').focus()}}};
})}
function parseJSON(t){t=String(t||'').replace(/```(?:json)?/gi,'').trim();const a=t.indexOf('{');if(a<0){const a2=t.indexOf('[');if(a2>=0)return JSON.parse(t.slice(a2,t.lastIndexOf(']')+1));return JSON.parse(t)}
  const b=t.lastIndexOf('}');let s=b>a?t.slice(a,b+1):t.slice(a);
  try{return JSON.parse(s)}catch(e){}
  try{return JSON.parse(s.replace(/,\s*([}\]])/g,'$1'))}catch(e){}
  return repairJSON(t.slice(a))}
/* avklippt svar: behåll alla hela sidor och stäng JSON:en */
function repairJSON(s){let depth=[],inStr=false,esc=false,lastPageEnd=-1;
  for(let i=0;i<s.length;i++){const ch=s[i];if(inStr){if(esc)esc=false;else if(ch==='\\')esc=true;else if(ch==='"')inStr=false;continue}
    if(ch==='"')inStr=true;else if(ch==='{'||ch==='[')depth.push(ch);else if(ch==='}'||ch===']'){depth.pop();if(ch==='}'&&depth.length===2&&depth[1]==='[')lastPageEnd=i}}
  if(lastPageEnd<0)throw new Error('ogiltig JSON');
  const o=JSON.parse(s.slice(0,lastPageEnd+1)+']}');o.truncated=true;return o}
function waitNote(sec){const t='Gratis-AI:n har kö – fortsätter om '+sec+' sekunder …';const el=document.getElementById('gsub')||document.getElementById('aiProg');if(el)el.textContent=t;else if(window.toast)toast(t)}
async function runEngine(k,input,opts){const t=Date.now();opts.onAlive&&opts.onAlive();DBGlog('AI '+k+' startar');try{const r=await ENGINES[k].run(input,Object.assign({},opts,{onWait:s=>{waitNote(s);DBGlog('AI '+k+': kö, väntar '+s+' s');opts.onAlive&&opts.onAlive()}}),cfg());DBGlog('AI '+k+' klar efter '+Math.round((Date.now()-t)/1000)+' s, '+String(r||'').length+' tecken');return r}
  catch(e){if(e&&e.name==='AbortError')throw{code:'cancelled'};if(e&&e.code)throw e;throw{code:'tool_error',message:String(e&&e.message||e)}}}
async function sample(input,opts){opts=opts||{};const ks=(await chain()).filter(k=>k!=='bridge');
  if(!ks.length)throw (cfg().engine||'none')==='none'?{code:'not_granted',message:'Ingen AI'}:{code:'bridge_plain',message:'Den här delen görs utan AI'};
  let last;for(const k of ks){try{return{text:await runEngine(k,input,opts),truncated:false,engine:k}}catch(e){if(e.code==='cancelled')throw e;last=e}}
  throw last}
const BRIDGE_TAIL='\n\nSvara ENDAST med giltig JSON i ett enda kodblock (```json … ```), utan någon annan text.';
sample.json=async(input,opts)=>{opts=opts||{};const ks=await chain();
  if(!ks.length)throw (cfg().engine||'none')==='none'?{code:'not_granted',message:'Ingen AI'}:{code:'no_provider',message:'Ingen AI vald'};
  const ask=(typeof input==='string'?input:msgs(input).map(m=>m.content).join('\n\n'))+'\n\nSvara endast med giltig JSON, utan förklaringar och utan kodblock.';
  let last;
  for(const k of ks){
    if(k==='bridge'){opts.onPause&&opts.onPause(true);try{return await bridgeAsk(ask.replace(/\n\nSvara endast med giltig JSON[^\n]*$/,'')+BRIDGE_TAIL,parseJSON,last)}finally{opts.onPause&&opts.onPause(false)}}
    try{const t=await runEngine(k,ask,opts);try{return parseJSON(t)}catch(e){DBGlog('AI '+k+': svaret var inte giltig JSON, frågar igen');const t2=await runEngine(k,ask+'\n\nDitt förra svar var inte giltig JSON. Svara bara med JSON-objektet.',Object.assign({},opts,{onText:null}));return parseJSON(t2)}}
    catch(e){if(e&&e.code==='cancelled')throw e;last=e;DBGlog('AI '+k+' misslyckades: '+(e&&(e.code+' '+(e.message||'')).slice(0,120)))}}
  throw last||{code:'tool_error'}};
function DBGlog(m){try{window.DBG&&DBG.log(m)}catch(e){}}
sample.limits=async()=>({images:false});

/* ---------- ElevenLabs direkt ---------- */
const EL_JOBS={};
function elKey(){return cfg().elevenKey}
async function elTTS(text,voice){const key=elKey();const chunks=[];let cur='';
  text.split(/\n\n+/).forEach(p=>{if((cur+'\n\n'+p).length>2800&&cur){chunks.push(cur);cur=p}else cur=cur?cur+'\n\n'+p:p});if(cur)chunks.push(cur);
  const parts=[];for(const ch of chunks){let r;for(const model of[cfg().elevenModel||'eleven_v3','eleven_multilingual_v2']){
      r=await realFetch(`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`,{method:'POST',headers:{'xi-api-key':key,'content-type':'application/json'},body:JSON.stringify({text:model==='eleven_v3'?ch:ch.replace(/\[[^\]]{1,40}\]/g,''),model_id:model})});
      if(r.ok||r.status===401||r.status===402)break}
    if(!r.ok){const e=await apiErr(r,'ElevenLabs');if(/credit|quota/i.test(e.message))e.message+=' insufficient credits';throw e}
    parts.push(await r.blob())}
  return new Blob(parts,{type:'audio/mpeg'})}
const mcp={callTool:async(server,tool,input)=>{if(!elKey())throw{code:'no_mcp'};
  if(tool==='creative_generate_speech'){if(input.estimate_only)return{payload:{estimate:{credits:String(input.prompt||'').length}}};
    const id='local-'+uid();EL_JOBS[id]={p:elTTS(input.prompt,input.voice_id).then(b=>EL_JOBS[id].blob=b,e=>EL_JOBS[id].err=e)};return{payload:{flow_id:id,session_ids:['s'],poll_after_seconds:2}}}
  if(tool==='creative_get_flow_run_status'){const j=EL_JOBS[input.flow_id];if(!j)return{payload:{all_completed:false,has_failures:true}};
    if(j.err)throw j.err;if(j.blob)return{payload:{all_completed:true,has_failures:false,local_file:input.flow_id}};return{payload:{all_completed:false,poll_after_seconds:2}}}
  throw{code:'tool_error',message:'okänt verktyg'}},
  watchTool:()=>()=>{},describeTool:async()=>null,server:async()=>null};

/* ---------- claude.use ---------- */
const CAP={db,user,assets,downloads,sample,mcp};
window.claude={use:async n=>CAP[n]||null};

/* ---------- inställningar ---------- */
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
async function elVoices(){const key=elKey();if(!key)return null;
  const r=await realFetch('https://api.elevenlabs.io/v1/voices',{headers:{'xi-api-key':key}});if(!r.ok)return null;const j=await r.json();
  const ics=['pappa','mamma','v-flicka','v-gubbe','v-gumma','v-pojke','troll','haxa'];
  const v=(j.voices||[]).slice(0,12).map((x,i)=>({id:x.voice_id,name:x.name,d:[x.labels&&x.labels.gender,x.labels&&x.labels.accent,x.labels&&x.labels.description].filter(Boolean).join(', ')||x.category||'',ic:ics[i%ics.length]}));
  try{const cur=JSON.parse(localStorage.getItem('sv:elVoice')||'null');if(v.length&&!v.some(x=>x.id===cur))localStorage.setItem('sv:elVoice',JSON.stringify(v[0].id))}catch(e){}
  return v}
async function exportAll(){const rows=await kv.list('');const out={app:'sagoverkstaden',v:1,at:Date.now(),items:[]};
  for(const[k,v]of rows){if(v instanceof Blob){const b=new Uint8Array(await v.arrayBuffer());let s='';for(let i=0;i<b.length;i+=32768)s+=String.fromCharCode.apply(null,b.subarray(i,i+32768));out.items.push({k,blob:btoa(s),type:v.type})}else out.items.push({k,v})}
  const ls={};for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith('sv:')&&k!==CFG_KEY)ls[k]=localStorage.getItem(k)}out.ls=ls;
  await downloads.save({filename:'sagoverkstaden-bokhylla.json',data:new Blob([JSON.stringify(out)],{type:'application/json'})})}
async function importAll(file){const j=JSON.parse(await file.text());if(j.app!=='sagoverkstaden')throw new Error('fel fil');
  for(const it of j.items){if(it.blob!=null){const bin=atob(it.blob);const u=new Uint8Array(bin.length);for(let i=0;i<bin.length;i++)u[i]=bin.charCodeAt(i);await kv.set(it.k,new Blob([u],{type:it.type}))}else await kv.set(it.k,it.v)}
  for(const k in(j.ls||{}))try{localStorage.setItem(k,j.ls[k])}catch(e){}}
let onDone=null;
async function open(after,why){onDone=after||null;let c=cfg();if(IOS&&(c.engine==='webllm'||c.engine==='builtin')){c.engine='free';saveCfg(c);c=cfg()}const m=document.getElementById('modal');
  const bi=await ENGINES.builtin.status(),wg=await ENGINES.webllm.status();
  const stTxt={available:'finns på datorn',downloadable:'kan laddas ner (gratis)',downloading:'laddas ner …',unavailable:'stöds inte här',saknas:'finns inte i den här webbläsaren',tillgänglig:c.webllmReady?'nedladdad':'kan laddas ner (gratis)'};
  const opt=(k,label,extra)=>`<label class="aiopt ${c.engine===k||(!c.engine&&k==='none')?'on':''}"><input type="radio" name="aieng" value="${k}" ${c.engine===k||(!c.engine&&k==='none')?'checked':''}><span><b>${label}</b>${extra?`<small>${extra}</small>`:''}</span></label>`;
  const keyRow=(k,ph)=>`<div class="aikey" data-for="${k}"><input type="text" inputmode="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" data-1p-ignore data-lpignore="true" data-form-type="other" class="keyin" id="k-${k}" name="sv-${k}-${Date.now()}" value="${esc(c[k+'Key']||'')}" placeholder="${ph}"><button type="button" class="chipbtn" data-paste="k-${k}">📋 Klistra in</button><a href="${ENGINES[k].keyUrl}" target="_blank" rel="noopener">Skaffa nyckel</a></div>`;
  m.innerHTML=`<div class="mback" role="dialog" aria-modal="true" aria-labelledby="aih"><div class="sheet aisheet">
    <div class="row" style="justify-content:space-between;align-items:flex-start"><div><h2 id="aih">AI-inställningar</h2><p class="mini">${esc(why||'Välj vem som skriver och översätter sagorna.')}</p></div><span style="display:flex;gap:6px"><button class="chipbtn" id="aiSound">🔊 Ljud & röst</button><button class="chipbtn" id="aiClose">Stäng</button></span></div>
    <div class="aiopts">
      ${opt('none','Appens egen sagomotor (rekommenderas)','Allt sker i appen – ingen AI, inget konto, inget internet behövs. Sagorna blir enklare men nya varje gång.')}
      ${opt('auto','Automatiskt med AI','Gratis-AI utan konto, eller en nyckel om du lagt in en. Kräver internet.')}
      ${opt('free','Gratis-AI utan konto',ENGINES.free.note)}
      ${opt('bridge','Din egen AI-app','ChatGPT, Claude, Gemini eller Copilot som du redan har. Frågan kopieras dit och du klistrar in svaret här.')}
      ${opt('gemini','Google Gemini – gratis nyckel','Skrivs direkt i appen utan klipp och klistra. Nyckeln är gratis med ett Google-konto.')}${keyRow('gemini','Gemini-nyckel (AQ.… eller AIza…)')}
      ${opt('claude','Claude (Anthropic)',ENGINES.claude.note)}${keyRow('claude','Anthropic-nyckel (sk-ant-…)')}
      ${opt('openai','ChatGPT (OpenAI)',ENGINES.openai.note)}${keyRow('openai','OpenAI-nyckel (sk-…)')}
      ${IOS?'':opt('builtin','Inbyggd AI i Chrome/Edge','Lokalt och gratis – '+(stTxt[bi]||bi)+'. Svenska stöds ännu inte officiellt.')}
      ${IOS?'':opt('webllm','Lokal AI-modell i webbläsaren','Lokalt och gratis – '+(stTxt[wg]||wg)+'. Stor nedladdning första gången.')}

    </div>

    <details class="aimore"><summary>Riktiga berättarröster (ElevenLabs) och bokhyllan</summary>
      <div class="aikey"><input type="text" inputmode="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" data-1p-ignore data-lpignore="true" data-form-type="other" class="keyin" id="k-eleven" name="sv-eleven-${Date.now()}" value="${esc(c.elevenKey||'')}" placeholder="ElevenLabs-nyckel (valfritt)"><button type="button" class="chipbtn" data-paste="k-eleven">📋 Klistra in</button><a href="https://elevenlabs.io/app/settings/api-keys" target="_blank" rel="noopener">Skaffa nyckel</a></div>
      <div class="row"><button class="chipbtn" id="aiExport">Spara bokhyllan som fil</button><label class="chipbtn" style="position:relative;overflow:hidden">Läs in bokhylla<input type="file" id="aiImport" accept=".json,application/json" style="position:absolute;inset:0;opacity:0"></label></div>
    </details>
    <p class="mini">Nycklarna sparas bara i den här webbläsaren och skickas direkt till respektive tjänst.</p>
    <p class="mini stmsg" id="aiProg" aria-live="polite"></p>
    <div class="row" style="justify-content:space-between"><button class="chipbtn" id="dbgOpen">🩺 Felsökningslogg</button><span class="row"><button class="btn sec" id="aiTest">Testa</button><button class="btn" id="aiSave">${onDone?'Spara och skriv sagan':'Spara'}</button></span></div>
  </div></div>`;
  const read=()=>{const n=cfg();n.engine=(m.querySelector('[name=aieng]:checked')||{}).value||'none';['gemini','claude','openai','eleven'].forEach(k=>{const el=document.getElementById('k-'+k);if(el)n[k+'Key']=el.value.trim()});
    if(n.engine!=='auto'&&ENGINES[n.engine]&&ENGINES[n.engine].key&&!n[n.engine+'Key']){const el=document.getElementById('k-'+n.engine);if(el)el.focus();throw new Error('Skriv in nyckeln för '+ENGINES[n.engine].label+'.')}
    ['gemini','claude','openai'].forEach(k=>{if(n[k+'Key']!==c[k+'Key'])ENGINES[k]._m=null});saveCfg(n);return n};
  m.onchange=async e=>{if(e.target.name==='aieng'){m.querySelectorAll('.aiopt').forEach(l=>l.classList.toggle('on',l.contains(e.target)))}
    if(e.target.id==='aiImport'&&e.target.files[0]){const p=document.getElementById('aiProg');try{await importAll(e.target.files[0]);p.textContent='Bokhyllan är inläst. Sidan laddas om …';setTimeout(()=>location.reload(),900)}catch(er){p.textContent='Filen gick inte att läsa.'}}};
  const cleanKey=v=>String(v||'').replace(/[\s"'”“`<>]/g,'').trim();
  m.addEventListener('input',e=>{const el=e.target;if(el.classList&&el.classList.contains('keyin')){const v=cleanKey(el.value);if(v!==el.value)el.value=v}});
  m.onclick=async e=>{const t=e.target,p=document.getElementById('aiProg');
    const pb=t.closest&&t.closest('[data-paste]');if(pb){const el=document.getElementById(pb.dataset.paste);
      try{const v=cleanKey(await navigator.clipboard.readText());if(v){el.value=v;p.textContent='Nyckeln är inklistrad. Tryck Testa.';DBGlog('nyckel inklistrad ('+pb.dataset.paste+', '+v.length+' tecken)')}else p.textContent='Urklippet är tomt. Kopiera nyckeln först.'}
      catch(er){el.focus();p.textContent='Håll fingret i rutan och välj Klistra in.';DBGlog('klistra in nekades: '+(er&&er.name))}return}
    if(t.id==='aiSound'){m.innerHTML='';onDone=null;try{openVoices()}catch(e){}return}
    if(t.id==='aiClose'||t.classList.contains('mback')){m.innerHTML='';onDone=null;return}
    if(t.id==='aiExport'){p.textContent='Sparar …';try{await exportAll();p.textContent='Klart.'}catch(er){p.textContent='Det gick inte att spara.'}return}
    if(t.id==='aiTest'||t.id==='aiSave'){let n;try{n=read()}catch(er){p.textContent=er.message;return}
      if(t.id==='aiSave'&&!onDone){m.innerHTML='';window.toast&&toast('Sparat');return}
      p.textContent='Testar …';t.disabled=true;
      try{const k=await pickEngine();if(k==='bridge'&&cfg().engine==='bridge'){if(t.id==='aiSave'){const f=onDone;m.innerHTML='';onDone=null;f&&f();return}p.innerHTML='<b class="good">Klart.</b> När en saga skrivs öppnas din AI-app, och du klistrar in svaret här.';return}
        if(!k){if(t.id==='aiSave'){const f=onDone;m.innerHTML='';onDone=null;f&&f();return}p.textContent='Ingen AI är vald. Sagorna skrivs då av den enklare sagomotorn.';return}
        if(k==='gemini'){const res=await ENGINES.gemini.check(cfg(),t=>{p.textContent=t});const ok=res.filter(x=>x.ok);
          p.innerHTML=(ok.length?'<b class="good">Fungerar!</b> ':'<b class="bad">Ingen modell svarade.</b> ')+res.map(x=>esc(x.model)+': '+(x.ok?'✓ '+x.s+' s':'✗ '+esc(String(x.st))+' '+esc(String(x.t).slice(0,60)))).join('<br>');
          if(ok.length&&t.id==='aiSave'){const f=onDone;setTimeout(()=>{m.innerHTML='';onDone=null;f&&f()},900)}return}
        const r=await sample('Skriv en mening på svenska om en glad katt.',{onText:({text})=>{p.textContent='Svarar: '+text.slice(-80)}});
        p.innerHTML='<b class="good">Fungerar!</b> '+esc(ENGINES[r.engine].label)+': ”'+esc(String(r.text).trim().slice(0,120))+'”';
        if(t.id==='aiSave'){const f=onDone;setTimeout(()=>{m.innerHTML='';onDone=null;f&&f()},700)}}
      catch(er){p.innerHTML='<b class="bad">Fungerar inte än:</b> '+esc(er.code==='bad_key'?'nyckeln godtogs inte.':er.code==='rate_limited'?'tjänsten säger att kvoten är slut just nu.':String(er.message||er.code||er).slice(0,200))}
      finally{t.disabled=false}}};
}
/* ---------- guide: lägg appen på hemskärmen ---------- */
let BIP=null;addEventListener('beforeinstallprompt',e=>{e.preventDefault();BIP=e;const b=document.getElementById('insAndroid');if(b)b.hidden=false});
function isInstalled(){return navigator.standalone===true||matchMedia('(display-mode: standalone)').matches}
function installGuide(force){
  if(!/^https?:/.test(location.protocol))return;if(isInstalled())return;
  const mobileUA=/iPhone|iPad|iPod|Android/i.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  if(!force&&(!mobileUA||localStorage.getItem('sv:installSeen')))return;
  const ios=/iPhone|iPad|iPod/i.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1),inApp=/FBAN|FBAV|Instagram|Line\/|GSA\/|Messenger|WhatsApp/i.test(navigator.userAgent);
  const shareIc='<svg viewBox="0 0 24 24" width="22" height="22" style="vertical-align:-5px"><path d="M12 3v12M7.5 7.5 12 3l4.5 4.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><rect x="5" y="10" width="14" height="11" rx="2.5" fill="none" stroke="currentColor" stroke-width="2.2"/></svg>';
  const ov=document.createElement('div');ov.className='mback insguide';ov.setAttribute('role','dialog');ov.setAttribute('aria-modal','true');
  ov.innerHTML=`<div class="sheet" style="width:min(440px,100%);text-align:center;align-items:center">
    <img src="icon-192.png" alt="" width="84" height="84" style="border-radius:20px" onerror="this.remove()">
    <h2>Lägg Sagoverkstaden på hemskärmen</h2>
    <p class="mini">Då öppnas den som en vanlig app, och era sagor sparas i telefonen.</p>
    ${inApp?'<p class="note"><b>Öppna först länken i Safari</b> (tryck på ••• eller kompassen och välj Öppna i Safari).</p>':''}
    ${ios?`<ol class="insteps"><li><b>1</b><span>Tryck på <b>Dela</b> ${shareIc} i Safari. På nyare iPhone ligger den under <b>•••</b> nere till höger.</span></li><li><b>2</b><span>Välj <b>Lägg till på hemskärmen</b>. Syns den inte: tryck <b>Visa fler</b>.</span></li><li><b>3</b><span>Tryck <b>Lägg till</b>. Klart – öppna appen från hemskärmen!</span></li></ol><div class="insarrow" aria-hidden="true">⬇️</div>`
      :`<button class="btn" id="insAndroid" ${BIP?'':'hidden'}>📲 Installera appen</button><ol class="insteps"><li><b>1</b><span>Tryck på menyn <b>⋮</b> uppe till höger i Chrome.</span></li><li><b>2</b><span>Välj <b>Lägg till på startskärmen</b> eller <b>Installera app</b>.</span></li></ol>`}
    <button class="chipbtn" id="insLater">Fortsätt i webbläsaren</button></div>`;
  document.body.appendChild(ov);
  ov.onclick=async e=>{const t=e.target.closest('button');if(!t)return;if(t.id==='insLater'){localStorage.setItem('sv:installSeen','1');ov.remove()}
    if(t.id==='insAndroid'&&BIP){BIP.prompt();try{const r=await BIP.userChoice;if(r.outcome==='accepted'){localStorage.setItem('sv:installSeen','1');ov.remove()}}catch(er){}}};
}
document.addEventListener('DOMContentLoaded',()=>setTimeout(()=>installGuide(false),900));
window.SV_AI={parse:parseJSON,open,installGuide,localOnly:()=>(cfg().engine||'none')==='none',elFile:async id=>{const j=EL_JOBS[id];return new File([j.blob],'berattarrost.mp3',{type:'audio/mpeg'})},elVoices,pickEngine,ENGINES,kv};
document.addEventListener('DOMContentLoaded',()=>{const b=document.getElementById('aiBtn');if(b){b.hidden=false;b.onclick=()=>{if(typeof KID!=='undefined'&&KID.on)KID.gate(()=>open());else open()}}
  const st=document.createElement('style');st.textContent=`.aiopts{display:flex;flex-direction:column;gap:6px}
.aiopt{display:flex;gap:10px;align-items:flex-start;border:2.5px solid var(--edge);border-radius:14px;padding:8px 10px;cursor:pointer;background:#fff}
.aiopt.on{border-color:var(--ink);background:var(--pick-soft)}.aiopt input{margin-top:3px;width:18px;height:18px;accent-color:var(--cover)}
.aiopt b{font-family:var(--f-display);display:block}.aiopt small{display:block;color:var(--ink-soft);font-size:.8rem;line-height:1.35}
.aikey{display:none;gap:8px;align-items:center;flex-wrap:wrap;margin:-2px 0 4px 30px}.aikey input{flex:1 1 100%;min-width:0;font-size:16px;-webkit-user-select:text;user-select:text;font-family:ui-monospace,Menlo,monospace}.aikey .chipbtn{flex:none}.aikey a{font-size:.85rem;font-weight:700;color:var(--ink);white-space:nowrap}
.aiopt.on+.aikey,.aimore .aikey{display:flex}
.svbridge{z-index:120}.insguide{z-index:130}
.insteps{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px;text-align:left;width:100%}
.insteps li{display:flex;gap:10px;align-items:flex-start;background:var(--pick-soft);border-radius:14px;padding:10px 12px;font-size:1rem;line-height:1.4}
.insteps li>b{flex:none;display:inline-grid;place-items:center;width:1.7em;height:1.7em;border-radius:50%;background:var(--pick);border:2px solid var(--ink)}
.insarrow{font-size:2rem;animation:bob 1.6s ease-in-out infinite}.bapps{display:grid;grid-template-columns:1fr 1fr;gap:8px}.bapps .btn{padding:.5em .6em}.svbridge textarea{width:100%;box-sizing:border-box;font-size:.85rem}.aimore .aikey{margin:8px 0}.aimore summary{font-family:var(--f-display);font-weight:800;cursor:pointer}`;document.head.appendChild(st)});
})();

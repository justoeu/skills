/** Script da página. Sem dependências, exceto o mermaid, que só é buscado ao abrir o plano. */
export const JS = `
(function(){
  var root=document.documentElement,$=function(id){return document.getElementById(id);},all=function(q){return [].slice.call(document.querySelectorAll(q));};
  function dark(){return (root.getAttribute('data-theme')||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'))==='dark';}
  try{var saved=localStorage.getItem('mmh-theme');if(saved)root.setAttribute('data-theme',saved);}catch(e){}
  $('theme-btn').addEventListener('click',function(){
    var next=dark()?'light':'dark';root.setAttribute('data-theme',next);try{localStorage.setItem('mmh-theme',next);}catch(e){}
    all('[data-mermaid]').forEach(function(f){f.removeAttribute('data-done');});if(!$('panel-plano').hidden)renderMermaid();
  });

  // horários no fuso de quem lê
  function rel(ms){var s=Math.max(0,Math.round(ms/1000));if(s<60)return 'agora há pouco';var m=Math.round(s/60);if(m<60)return 'há '+m+' min';var h=Math.floor(m/60);if(h<24)return 'há '+h+' h';return null;}
  function times(){all('time').forEach(function(t){var d=new Date(t.dateTime),r=t.hasAttribute('data-rel')&&rel(Date.now()-d);
    var full=d.toLocaleString('pt-BR',{day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'});t.title=d.toLocaleString('pt-BR');t.textContent=r||full;});}
  times();setInterval(times,30000);

  // abas
  var tabs=all('[role=tab]');
  function show(id,focus){
    if(!$('panel-'+id))id=tabs[0].dataset.tab;
    tabs.forEach(function(t){var on=t.dataset.tab===id;t.setAttribute('aria-selected',on);t.tabIndex=on?0:-1;$('panel-'+t.dataset.tab).hidden=!on;if(on&&focus)t.focus();});
    if(id==='plano')renderMermaid();
  }
  function current(){return tabs.filter(function(t){return t.getAttribute('aria-selected')==='true';})[0].dataset.tab;}
  function decode(s){try{return decodeURIComponent(s);}catch(e){return s;}}
  function mark(hash){try{history.replaceState(null,'','#'+hash);}catch(e){}}
  tabs.forEach(function(t,i){
    t.addEventListener('click',function(){show(t.dataset.tab);mark(t.dataset.tab);});
    t.addEventListener('keydown',function(e){var k=e.key,j=k==='ArrowRight'?(i+1)%tabs.length:k==='ArrowLeft'?(i-1+tabs.length)%tabs.length:k==='Home'?0:k==='End'?tabs.length-1:null;
      if(j!==null){e.preventDefault();show(tabs[j].dataset.tab,true);mark(tabs[j].dataset.tab);}});
  });
  // link interno: abre a aba, os blocos fechados e tira o filtro que esconderia o destino
  function go(hash,smooth){
    var el=$(hash)||$('panel-'+hash);if(!el)return false;
    var p=el.closest('.panel');if(p)show(p.dataset.panel);
    if(el===p){window.scrollTo(0,0);return true;}
    if(el.hidden){[q,fs,fw].forEach(function(x){if(x)x.value='';});filter();}
    for(var d=el;d;d=d.parentElement)if(d.tagName==='DETAILS')d.open=true;
    el.scrollIntoView({behavior:smooth&&!matchMedia('(prefers-reduced-motion: reduce)').matches?'smooth':'auto',block:'start'});return true;
  }
  document.addEventListener('click',function(e){
    var a=e.target.closest&&e.target.closest('a[href^="#"]');if(!a)return;var id=decode(a.getAttribute('href').slice(1));
    if(go(id,true)){e.preventDefault();mark(id.replace(/^panel-/,''));}
  });
  window.addEventListener('hashchange',function(){go(decode(location.hash.slice(1)));});

  document.addEventListener('click',function(e){
    var b=e.target.closest&&e.target.closest('[data-copy]');if(!b)return;var txt=$(b.dataset.copy).textContent;
    function done(ok){b.textContent=ok?'Copiado':'Não copiou';setTimeout(function(){b.textContent='Copiar';},1400);}
    function old(){var ta=document.createElement('textarea');ta.value=txt;ta.style.cssText='position:fixed;opacity:0';document.body.appendChild(ta);ta.select();var ok=false;try{ok=document.execCommand('copy');}catch(x){}ta.remove();done(ok);}
    if(navigator.clipboard&&window.isSecureContext)navigator.clipboard.writeText(txt).then(function(){done(true);},old);else old();
  });

  // filtros de tasks
  var q=$('task-q'),fs=$('task-status'),fw=$('task-wt');
  function filter(){
    var term=(q&&q.value||'').toLowerCase().trim(),st=fs&&fs.value||'',wt=fw&&fw.value||'',n=0,rows=all('details.task');
    rows.forEach(function(d){d.hidden=!((!term||d.dataset.search.indexOf(term)>=0)&&(!st||d.dataset.status===st)&&(!wt||d.dataset.wt===wt));if(!d.hidden)n++;});
    all('.group').forEach(function(g){g.hidden=!g.querySelector('details.task:not([hidden])');});
    if($('task-count'))$('task-count').textContent=n===rows.length?'':n+' de '+rows.length;if($('task-none'))$('task-none').hidden=n>0;
  }
  [q,fs,fw].forEach(function(x){if(x)x.addEventListener('input',filter);});filter();
  var ex=$('task-expand');if(ex)ex.addEventListener('click',function(){var open=ex.dataset.open!=='1';all('details.task:not([hidden])').forEach(function(d){d.open=open;});ex.dataset.open=open?'1':'0';ex.textContent=open?'Fechar todas':'Abrir todas';});

  // atualização: o arquivo ao lado diz se há relatório novo; só então a página recarrega,
  // devolvendo aba, filtros, blocos abertos e posição a quem está lendo
  var box=$('report-refresh'),key=box.dataset.storageKey,mine=box.dataset.generatedAt,tried=null,live=box.dataset.live==='true',pending=false,misses=0;
  // o elemento em foco: ele mesmo ou a posição dele dentro do bloco com id mais próximo
  var FOCUS='a[href],button,summary,input,select,[tabindex]',landed=null;
  function focused(){
    var el=document.activeElement;if(!el||el===document.body)return null;var near=el.closest('[id]');if(!near)return null;
    return {id:near.id,at:near===el?-1:[].indexOf.call(near.querySelectorAll(FOCUS),el),text:el.textContent.trim().slice(0,80)};
  }
  function refocus(f){
    if(!f)return;var near=$(f.id),el=near&&(f.at<0?near:near.querySelectorAll(FOCUS)[f.at]);
    if(!el||(f.at>=0&&el.textContent.trim().slice(0,80)!==f.text))el=near&&(near.querySelector('summary')||near.closest('.panel'))||$('panel-'+current());
    el.focus({preventScroll:true});
  }
  var zoom={};
  var view=null;try{view=JSON.parse(sessionStorage.getItem(key)||'null');sessionStorage.removeItem(key);}catch(e){}
  if(view){
    tried=view.tried||null;zoom=view.zoom||{};show(view.tab);[q,fs,fw].forEach(function(el){if(el&&view.filters&&typeof view.filters[el.id]==='string'){el.value=view.filters[el.id];if(el.selectedIndex===-1)el.selectedIndex=0;}});filter();
    all('details[id]').forEach(function(d){if(view.open.indexOf(d.id)>=0)d.open=true;else if(view.shut.indexOf(d.id)>=0)d.open=false;});
    refocus(view.focus);requestAnimationFrame(function(){window.scrollTo(0,view.scroll||0);landed=window.scrollY;});
  }else if(location.hash)go(decode(location.hash.slice(1)));
  function reload(){
    try{var f={};[q,fs,fw].forEach(function(el){if(el)f[el.id]=el.value;});var ids=function(sel){return all(sel).map(function(d){return d.id;});};
      sessionStorage.setItem(key,JSON.stringify({tried:tried,focus:focused(),zoom:zoom,tab:current(),filters:f,scroll:window.scrollY,open:ids('details[id][open]'),shut:ids('details[id]:not([open])')}));}catch(e){}
    location.reload();
  }
  $('report-reload').addEventListener('click',function(){reload();});
  // não interrompe quem está digitando, selecionando texto ou com o diagrama em tela cheia
  function busy(){var t=document.activeElement.tagName;return document.hidden||t==='INPUT'||t==='SELECT'||String(getSelection())!==''||!!document.querySelector('.mmd.full');}
  function arrive(at){pending=at;if(!busy()){tried=at;reload();}else $('report-reload').textContent='Há novidades: atualizar';}
  // versão que já motivou uma recarga e não veio no HTML: recarregar de novo não resolve
  window.mmhReportVersion=function(at){misses=0;if(at!==mine&&at!==tried)arrive(at);};
  function poll(){
    if(document.hidden)return;if(pending)return arrive(pending);
    var s=document.createElement('script');s.src=box.dataset.versionFile+'?'+Date.now();
    // sem o arquivo ao lado (HTML copiado para outro lugar), relê a página a cada minuto
    s.onerror=function(){s.remove();if(++misses%12===0&&!busy())reload();};s.onload=function(){s.remove();};document.head.appendChild(s);
  }
  function age(){
    if(box.dataset.autoRefresh==='true'&&Date.now()-Date.parse(mine)>Number(box.dataset.intervalMs)+120000)$('report-age').textContent='Captura desatualizada: o monitor não atualizou no intervalo esperado.';
  }
  age();setInterval(age,30000);
  if(live){setInterval(poll,5000);document.addEventListener('visibilitychange',poll);}
  // mermaid
  var mermaidP=null;
  function loadMermaid(){
    if(mermaidP)return mermaidP;
    mermaidP=new Promise(function(res,rej){
      var t=setTimeout(function(){rej(new Error('timeout'));},8000);
      import('https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs').then(function(m){clearTimeout(t);res(m.default);},function(e){clearTimeout(t);rej(e);});
    });
    return mermaidP;
  }
  function fallback(canvas,src,msg){
    canvas.innerHTML='';var p=document.createElement('p');p.className='muted small';p.textContent=msg;canvas.appendChild(p);
    var pre=document.createElement('pre');pre.className='code';pre.textContent=src;canvas.appendChild(pre);
  }
  function renderMermaid(){
    var figs=[].slice.call(document.querySelectorAll('[data-mermaid]:not([data-done])'));if(!figs.length)return;
    var dark=(root.getAttribute('data-theme')||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'))==='dark';
    loadMermaid().then(function(mermaid){
      mermaid.initialize({startOnLoad:false,securityLevel:'strict',theme:dark?'dark':'default',flowchart:{useMaxWidth:false}});
      figs.forEach(function(f,i){
        var id=f.getAttribute('data-mermaid');var canvas=document.getElementById(id);var src=document.getElementById(id+'-src').textContent;
        f.setAttribute('data-done','1');
        mermaid.render(id+'-svg-'+Date.now()+i,src).then(function(r){canvas.innerHTML=r.svg;setupZoom(f,id);if(view&&landed!==null&&Math.abs(window.scrollY-landed)<2){window.scrollTo(0,view.scroll||0);landed=window.scrollY;}},function(err){
          fallback(canvas,src,'O mermaid não conseguiu desenhar este diagrama ('+(err&&err.message?err.message.split('\\n')[0]:'erro')+'). Fonte:');});
      });
    },function(){figs.forEach(function(f){var id=f.getAttribute('data-mermaid');f.setAttribute('data-done','1');
      fallback(document.getElementById(id),document.getElementById(id+'-src').textContent,'Sem conexão para desenhar o diagrama. Fonte do diagrama:');});});
  }
  function setupZoom(f,id){
    if(f.dataset.zoomReady)return;f.dataset.zoomReady='1';
    var stage=f.querySelector('.mmd-stage'),canvas=f.querySelector('.mmd-canvas'),kept=zoom[id]||[1,0,0],s=kept[0],x=kept[1],y=kept[2],drag=null;
    function apply(){zoom[id]=[s,x,y];canvas.style.transform='translate('+x+'px,'+y+'px) scale('+s+')';}
    f.querySelectorAll('[data-zoom]').forEach(function(b){b.addEventListener('click',function(){
      var z=b.getAttribute('data-zoom');if(z==='in')s=Math.min(4,s*1.25);else if(z==='out')s=Math.max(.2,s/1.25);else{s=1;x=0;y=0;}apply();});});
    var full=f.querySelector('[data-full]');if(full)full.addEventListener('click',function(){f.classList.toggle('full');});
    if(s!==1||x||y)apply();
    stage.addEventListener('wheel',function(e){if(!e.ctrlKey&&!e.metaKey)return;e.preventDefault();s=Math.max(.2,Math.min(4,s*(e.deltaY<0?1.1:1/1.1)));apply();},{passive:false});
    stage.addEventListener('pointerdown',function(e){drag={x:e.clientX-x,y:e.clientY-y};stage.classList.add('dragging');stage.setPointerCapture(e.pointerId);});
    stage.addEventListener('pointermove',function(e){if(!drag)return;x=e.clientX-drag.x;y=e.clientY-drag.y;apply();});
    stage.addEventListener('pointerup',function(){drag=null;stage.classList.remove('dragging');});
    stage.addEventListener('keydown',function(e){var d=40;if(e.key==='ArrowLeft')x+=d;else if(e.key==='ArrowRight')x-=d;else if(e.key==='ArrowUp')y+=d;else if(e.key==='ArrowDown')y-=d;
      else if(e.key==='+'||e.key==='=')s=Math.min(4,s*1.25);else if(e.key==='-')s=Math.max(.2,s/1.25);else if(e.key==='0'){s=1;x=0;y=0;}else return;e.preventDefault();apply();});
    document.addEventListener('keydown',function(e){if(e.key==='Escape')f.classList.remove('full');});
  }
})();
`;

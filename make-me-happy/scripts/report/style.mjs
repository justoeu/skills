/** Estilo da página. Cores de estado são reservadas e sempre acompanhadas de ícone e texto. */
const LIGHT = `--page:#f9f9f9;--card:#fff;--soft:#f3f3f2;--ink:#191919;--muted:#666;--line:#e7e7e7;--axis:#c2c2c2;--accent:#1f63c7;--accent-soft:#e9f0fa;
--ok:#0aac23;--warn:#fbb315;--bad:#dc3c3d;--track:#e7e7e7;--j-key:#6b3fb5;--j-str:#006c10;--j-num:#9a4a00;--j-bool:#a8275c;color-scheme:light`;
const DARK = `--page:#0b0b0b;--card:#191919;--soft:#232323;--ink:#efefef;--muted:#9c9c9c;--line:#303030;--axis:#5a5a5a;--accent:#7eb0f5;--accent-soft:#1c2a3f;
--ok:#0aac23;--warn:#fbb315;--bad:#dc3c3d;--track:#303030;--j-key:#c4b5fd;--j-str:#53c556;--j-num:#f3b562;--j-bool:#f29ac0;color-scheme:dark`;

export const CSS = `
:root{${LIGHT}}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){${DARK}}}
:root[data-theme="dark"]{${DARK}}
*{box-sizing:border-box}
html{-webkit-text-size-adjust:100%;scroll-padding-top:64px}
body{margin:0;background:var(--page);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;overflow-wrap:anywhere}
.wrap{max-width:1160px;margin:0 auto;padding:0 20px 56px}
h1,h2,h3,h4,p{margin:0}
h1{font-size:1.75rem;line-height:1.2;letter-spacing:-.01em}
h2{font-size:1.05rem;margin-bottom:12px}
h3{font-size:.95rem;margin:16px 0 8px}
h4{font-size:.9rem;margin:14px 0 8px}
p+p{margin-top:8px}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:.87em}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.panel:focus{outline:none}
.muted{color:var(--muted)}
.small{font-size:.85rem}
.count{color:var(--muted);font-weight:400}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.ghost{font:inherit;font-size:.85rem;border:1px solid var(--line);background:var(--card);color:var(--ink);border-radius:6px;padding:4px 10px;cursor:pointer}
.ghost:hover{border-color:var(--axis)}

.ico{display:inline-grid;place-items:center;flex:none;width:18px;height:18px;border-radius:50%;font-size:11px;line-height:1;font-weight:700;color:#fff;background:var(--axis);vertical-align:-3px}
.ico.ok{background:var(--ok)}
.ico.bad{background:var(--bad)}
.ico.stale,.ico.blocked{background:var(--warn);color:#0b0b0b}
.ico.run{background:var(--accent)}
.ico.run::after{content:"";width:38%;height:38%;border-radius:50%;background:var(--card)}
.ico.todo{background:none;border:2px solid var(--axis)}
.ico.waived{background:var(--track);color:var(--ink)}
.chip,.tag,.sev{display:inline-flex;align-items:center;gap:6px;font-size:.8rem;font-weight:500;white-space:nowrap;vertical-align:middle}
.tag{background:var(--soft);border-radius:5px;padding:1px 7px}
.sev{border-left:4px solid var(--axis);padding-left:6px}
.sev.bad{border-color:var(--bad)}
.sev.blocked{border-color:var(--warn)}

.top{padding:28px 0 20px}
.top-line{display:flex;gap:8px 16px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin-bottom:18px}
.where{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:baseline}
.fresh{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.live{display:inline-flex;align-items:center;gap:6px}
.live i{width:8px;height:8px;border-radius:50%;background:var(--axis)}
.live.on i{background:var(--ok);animation:pulse 2s infinite}
@keyframes pulse{50%{opacity:.35}}
@media (prefers-reduced-motion:reduce){.live.on i{animation:none}}
.hero{display:flex;gap:14px;align-items:flex-start}
.hero .ico{width:30px;height:30px;font-size:16px;margin-top:3px}
.hero p{color:var(--muted);margin-top:4px}
.steps{list-style:none;display:grid;grid-template-columns:repeat(12,minmax(0,1fr));gap:4px;padding:0;margin:24px 0 0}
.step{font-size:.75rem;line-height:1.3;color:var(--muted);min-width:0;overflow-wrap:break-word;hyphens:auto}
.step .seg{display:block;height:4px;border-radius:2px;background:var(--track);margin-bottom:8px}
.step .ico{display:grid;width:16px;height:16px;font-size:10px;margin-bottom:4px}
.step.ok .seg{background:var(--ok)}
.step.run .seg{background:var(--accent)}
.step.bad .seg{background:var(--bad)}
.step.stale .seg,.step.blocked .seg{background:var(--warn)}
.step.waived .seg{background:var(--axis)}
.step{position:relative}
.step.current{color:var(--ink);font-weight:600}

.tabs{position:sticky;top:0;z-index:5;display:flex;gap:24px;overflow-x:auto;background:var(--page);border-bottom:1px solid var(--line);margin-bottom:20px}
.tabs button{flex:none;font:inherit;color:var(--muted);background:none;border:0;border-bottom:2px solid transparent;padding:12px 0;cursor:pointer}
.tabs button:hover{color:var(--ink)}
.tabs button[aria-selected=true]{color:var(--ink);font-weight:600;border-color:var(--accent)}
.tabs button:focus-visible{outline-offset:-2px}
.card,.sec,.task{background:var(--card);border:1px solid var(--line);border-radius:10px;min-width:0}
.card{padding:18px 20px;margin-bottom:16px}
.cols{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(0,1fr);gap:16px;align-items:start}
.tiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px;margin-bottom:16px}
.tile{display:flex;flex-direction:column;gap:6px;color:inherit;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px}
.tile:hover{border-color:var(--axis);text-decoration:none}
.tile-label,.tile-sub{font-size:.85rem;color:var(--muted)}
.tile-sub{margin-top:auto;display:flex;align-items:center;gap:6px}
.tile-sub .ico{width:14px;height:14px;font-size:9px}
.tile-value{font-size:1.75rem;font-weight:600;line-height:1.1}
.of{font-size:1rem;font-weight:400;color:var(--muted)}
.meter{position:relative;height:8px;border-radius:4px;background:var(--track)}
.meter .fill{display:block;height:100%;border-radius:4px;background:var(--accent)}
.meter.ok .fill{background:var(--ok)}
.meter.bad .fill{background:var(--bad)}
.meter .floor{position:absolute;top:-3px;bottom:-3px;width:2px;background:var(--ink)}

.alerts,.queue,.reqs,.feed,.findings,.rounds,.tags{list-style:none;margin:0;padding:0}
.alerts li,.queue li{display:flex;gap:10px;padding:5px 0}
.alerts a,.queue a,.now-task header a,.reqs a,.feed a{color:var(--ink)}
.alerts .ico,.queue .ico,.reqs .ico,.feed .ico,.now-task header .ico{margin-top:2px}
.reqs li{display:flex;gap:10px;padding:9px 0;border-top:1px solid var(--line)}
.reqs li:first-child{border:0;padding-top:0}
.now-task{padding:12px 0;border-top:1px solid var(--line)}
.now-task:first-of-type{border:0;padding-top:0}
.now-task header{display:flex;gap:10px;font-weight:600}
.now-task>p,.now-task>footer{margin:4px 0 0 28px}
.feed li{display:grid;grid-template-columns:18px minmax(0,1fr) auto;gap:10px;padding:7px 0;align-items:start}
.feed+p{margin-top:10px}
.feed-time{color:var(--muted);font-size:.8rem;white-space:nowrap;padding-top:2px}
.feed .ico.todo{width:8px;height:8px;margin:7px 5px;background:var(--axis);border:0}

.filters{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:20px}
.filters input,.filters select{font:inherit;font-size:.9rem;padding:7px 10px;border:1px solid var(--line);border-radius:6px;background:var(--card);color:var(--ink);min-width:0}
.filters input{flex:1 1 240px}
.group{margin-bottom:24px}
.task,.sec{margin-bottom:8px}
.task>summary,.sec>summary,.payload>summary{list-style:none;display:flex;flex-wrap:wrap;gap:4px 10px;align-items:center;padding:11px 16px;cursor:pointer}
summary::-webkit-details-marker{display:none}
.task>summary::after,.sec>summary::after,.payload>summary::after{content:"";width:7px;height:7px;border:solid var(--muted);border-width:0 2px 2px 0;transform:rotate(45deg);margin-left:4px}
.task[open]>summary::after,.sec[open]>summary::after,.payload[open]>summary::after{transform:rotate(-135deg)}
.tid{color:var(--muted)}
.ttitle{flex:1 1 300px;font-weight:500;min-width:0}
.task-body,.sec-body{padding:14px 16px 16px;border-top:1px solid var(--line)}
.report{background:var(--accent-soft);border-radius:8px;padding:12px 14px;margin-bottom:12px}
.kv{display:grid;grid-template-columns:110px minmax(0,1fr);gap:12px;margin:8px 0;font-size:.9rem}
.kv .k{color:var(--muted)}
.plain{margin:0;padding-left:18px}
.checks{list-style:none;padding:0}
.checks li{padding:3px 0}
.evis{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px}
.evi{background:var(--soft);border-radius:8px;padding:10px 12px;min-width:0}
.sec-title{font-weight:600}
.sec-text{flex:1 1 200px;min-width:0}
.sub{padding:14px 0;border-top:1px solid var(--line)}
.sub:first-child{border:0;padding-top:0}
.sub h3{margin:0 0 8px;display:flex;flex-wrap:wrap;gap:4px 12px;align-items:center}
.findings li{padding:10px 0;border-top:1px solid var(--line)}
.f-head{display:flex;flex-wrap:wrap;gap:4px 10px;align-items:center}
.f-head strong{flex:1 1 240px;font-weight:500}
.rounds{display:flex;flex-wrap:wrap;gap:4px 20px;margin:8px 0}
.tags{display:flex;flex-wrap:wrap;gap:4px 6px}
.tags code,.prose :not(pre)>code{background:var(--soft);border-radius:4px;padding:1px 5px}
.facts{display:flex;flex-wrap:wrap;gap:10px 32px;margin:0 0 12px}
.facts dt{font-size:.85rem;color:var(--muted)}
.facts dd{margin:0;font-size:1.2rem;font-weight:600}
.bars{display:grid;gap:8px;margin-top:14px}
.bar{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,2fr) 84px;gap:14px;align-items:center;font-size:.88rem}
.bar-val{text-align:right;font-variant-numeric:tabular-nums}
.bar-val .ico{width:14px;height:14px;font-size:9px;margin-right:5px}
.table{overflow-x:auto}
.table table,.prose table{border-collapse:collapse;width:100%;font-size:.88rem}
.table th,.table td,.prose th,.prose td{text-align:left;vertical-align:top;padding:8px 14px 8px 0;border-bottom:1px solid var(--line);font-weight:400}
.table thead th,.prose thead th{color:var(--muted);font-size:.8rem}
.table tbody th{font-weight:500;min-width:110px;overflow-wrap:break-word}
.table td{min-width:84px}
.table td code{overflow-wrap:break-word}
.empty{color:var(--muted)}
.empty strong{color:var(--ink);font-weight:500}
.empty span{display:block}
pre.code{background:var(--soft);border-radius:8px;padding:10px 12px;margin:8px 0 0;white-space:pre-wrap;max-height:420px;overflow:auto}
.more{margin-top:10px}
.more>summary{cursor:pointer;color:var(--accent);font-size:.88rem}
.j-key{color:var(--j-key)}.j-str{color:var(--j-str)}.j-num{color:var(--j-num)}.j-bool{color:var(--j-bool)}.j-null{color:var(--muted)}
.codebox-bar{display:flex;justify-content:space-between;align-items:center;font-size:.85rem;color:var(--muted)}
.pair{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px}
.payload{border-top:1px solid var(--line)}
.payload>summary{padding:10px 0}
.payload>.sec-body{border:0;padding:0 0 12px}

.prose{min-width:0}
.prose>*+*{margin-top:.7em}
.prose h1{font-size:1.2rem}
.prose h2{font-size:1.05rem;margin:1.4em 0 .4em}
.prose ul,.prose ol{padding-left:20px}
.prose blockquote{margin-left:0;padding-left:14px;border-left:3px solid var(--line);color:var(--muted)}
.prose hr{border:0;border-top:1px solid var(--line)}
.check{display:inline-block;width:.9em;height:.9em;border:1.5px solid var(--axis);border-radius:3px;margin-right:6px;vertical-align:-1px}
.check.on{background:var(--ok);border-color:var(--ok)}
.toc{font-size:.88rem;margin-bottom:16px}
.toc ul{list-style:none;margin:0;padding:0;columns:2 220px}
.toc .l3{padding-left:14px}
.mmd{margin:0 0 20px}
.mmd figcaption{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px}
.mmd-tools{display:flex;gap:4px}
.mmd-stage{overflow:hidden;cursor:grab;min-height:200px;max-height:70vh;background:var(--soft);border-radius:8px;touch-action:none}
.mmd-stage.dragging{cursor:grabbing}
.mmd-canvas{transform-origin:0 0;padding:16px;display:inline-block;min-width:100%}
.mmd-canvas svg{max-width:none;height:auto}
.mmd.full{position:fixed;inset:12px;z-index:50;display:flex;flex-direction:column;background:var(--card);padding:12px;border:1px solid var(--line);border-radius:10px}
.mmd.full .mmd-stage{flex:1;max-height:none}
.shots{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px;margin-top:10px}
.shots figure{margin:0}
.shots img{width:100%;border:1px solid var(--line);border-radius:6px}
.shots figcaption{font-size:.8rem;color:var(--muted)}
footer.foot{color:var(--muted);font-size:.8rem;margin-top:32px}

@media (max-width:860px){
.cols{grid-template-columns:minmax(0,1fr)}
.tiles{grid-template-columns:repeat(2,minmax(0,1fr))}
.steps{display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center}
.step{display:flex;gap:4px;align-items:center}
.step .seg{display:none}
.step .ico{margin:0}
.step:not(.current):not(.bad):not(.stale):not(.blocked) .step-name{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
}
@media (max-width:520px){
.wrap{padding:0 14px 40px}
.top{padding-top:18px}
h1{font-size:1.4rem}
.tiles{gap:10px}
.card{padding:16px}
.tile{padding:12px}
.tabs{gap:18px}
.bar{grid-template-columns:minmax(0,1fr) 76px}
.bar-label{grid-column:1/-1}
.kv{grid-template-columns:minmax(0,1fr);gap:2px}
.tfacts{flex-basis:100%;padding-left:28px}
.feed li{grid-template-columns:18px minmax(0,1fr)}
.feed-time{grid-column:2;padding:0}
}
@media print{.tabs,.filters,.ghost,.fresh{display:none}.panel[hidden]{display:block!important}}
`;

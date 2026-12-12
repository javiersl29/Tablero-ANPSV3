/* Atlas local: existing consultation tools preserved, data loaded from versioned API. */
(async()=>{ 'use strict';
function escapeHTML(value){return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
async function requestJSON(url){const response=await fetch(url,{credentials:'same-origin'});if(!response.ok)throw new Error('No se pudo consultar '+url+' ('+response.status+').');return response.json();}
const CATALOG=await requestJSON('/api/catalog?scope=jalisco');

const MUN_GEO = await requestJSON('/static/data/municipios.geojson');
const GEO = await requestJSON('/api/layer?scope=jalisco&detail=full');
const STATS = CATALOG.stats;
const F = GEO.features;
const P = F.map(f=>f.properties);
/* bbox precalculada por feature para filtrar rápido el punto-en-polígono */
F.forEach(f=>{ try{ f._bb=turf.bbox(f); }catch(e){ f._bb=null; } });

/* ---------- helpers ---------- */
const nf0 = new Intl.NumberFormat('es-MX',{maximumFractionDigits:0});
const nf1 = new Intl.NumberFormat('es-MX',{maximumFractionDigits:1});
const fmtHa = v => v>=100? nf0.format(Math.round(v)) : nf1.format(v);
const uniq = (arr)=>[...new Set(arr)];
const by = (k)=>(a,b)=>a[k]<b[k]?-1:a[k]>b[k]?1:0;

const SYMBOLS = await requestJSON('/static/symbology.json');
const ADMIN_COL = Object.fromEntries(Object.entries(SYMBOLS.ADMIN).map(([key,style]) => [key,style[0]]));
const ZONA_COL = Object.fromEntries(Object.entries(SYMBOLS.ZONA).map(([key,style]) => [key,style[0]]));
const PALETTE = SYMBOLS.PALETTE;
function paletteFor(key){
  const vals = uniq(P.map(p=>p[key])).filter(v=>v!==undefined&&v!==null).sort();
  const m=Object.create(null); let i=0;
  vals.forEach(v=>{
    const fixed=SYMBOLS[key]?.[v]?.[0] || (key==='SUBZONA' && SYMBOLS.fallback[0]);
    m[v]= fixed || PALETTE[i++%PALETTE.length];
  });
  if(m['Sin asignar']) m['Sin asignar']='#66717A';
  return m;
}
const COLORS={ADMIN:paletteFor('ADMIN'),TIPO:paletteFor('TIPO'),REGION:paletteFor('REGION'),ZONA:paletteFor('ZONA'),SUBZONA:paletteFor('SUBZONA'),MUNICIPIO:paletteFor('MUNICIPIO'),JIMA:paletteFor('JIMA')};

/* ---------- state ---------- */
const supExtent=[Math.min(...P.map(p=>p.SUPERFICIE)),Math.max(...P.map(p=>p.SUPERFICIE))];
let colorBy='ADMIN';
let adminMetric='sup';
let zonaMetric='sup';      // 'sup' | 'cnt' para la gráfica de zonificación
let zonaLevel='ZONA';      // 'ZONA' | 'SUBZONA'
const state={admin:new Set(),tipo:new Set(),region:new Set(),jima:new Set(),mun:new Set(),zona:new Set(),subzona:new Set(),q:'',supMin:supExtent[0],supMax:supExtent[1]};
let sortKey='SUPERFICIE',sortDir=-1;

/* Definición de los filtros categóricos (state ↔ propiedad). */
let isolatedAreaId=null;
const FILTER_DEFS=[
  {state:'admin',prop:'ADMIN', el:'f-admin', kind:'chips'},
  {state:'tipo',  prop:'TIPO',  el:'f-tipo',  kind:'multi'},
  {state:'region',prop:'REGION',el:'f-region',kind:'multi'},
  {state:'jima',  prop:'JIMA',  el:'f-jima',  kind:'multi'},
  {state:'zona',  prop:'ZONA',  el:'f-zona',  kind:'multi'},
  {state:'subzona',prop:'SUBZONA',el:'f-subzona',kind:'multi',search:'mf-subzona'},
  {state:'mun',   prop:'MUNICIPIO',el:'f-mun',kind:'multi',search:'mf-mun'}
];
function matchesExcluding(p,exceptKey){
  for(const fk of FILTER_DEFS){
    if(fk.state===exceptKey) continue;
    if(state[fk.state].size && !state[fk.state].has(p[fk.prop])) return false;
  }
  if(exceptKey!=='q' && state.q && state.q.trim()){const q=state.q.trim().toLowerCase(); if(!p.NOM_ANP.toLowerCase().includes(q)) return false;}
  if(p.SUPERFICIE<state.supMin || p.SUPERFICIE>state.supMax) return false;
  return true;
}
function matches(p){ return matchesExcluding(p,null); }
let filtered = ()=>F.filter(f=>matches(f.properties));

/* Filtros en cascada: oculta opciones que no aplican dado el resto de los filtros
   activos y actualiza los conteos de cada opción con la selección vigente. */
function applyCascade(){
  FILTER_DEFS.forEach(fk=>{
    const avail=new Set(); const counts={};
    F.forEach(f=>{const p=f.properties; if(isolatedAreaId && p.area_id!==isolatedAreaId)return; if(matchesExcluding(p,fk.state)){
      avail.add(p[fk.prop]); counts[p[fk.prop]]=(counts[p[fk.prop]]||0)+1;
    }});
    if(fk.kind==='chips'){
      document.querySelectorAll('#'+fk.el+' .chip').forEach(chip=>{
        chip.style.display=avail.has(chip.dataset.val)?'':'none';
      });
    }else{
      const q=(fk.search)?(document.getElementById(fk.search).value||'').trim().toLowerCase():'';
      document.querySelectorAll('#'+fk.el+' label').forEach(lb=>{
        const cb=lb.querySelector('input'); const v=cb.value;
        let vis=avail.has(v);
        if(vis && q && !v.toLowerCase().includes(q)) vis=false;
        lb.style.display=vis?'':'none';
        const qt=lb.querySelector('.qt'); if(qt) qt.textContent=counts[v]||0;
      });
    }
  });
}

/* ---------- map ---------- */
const map=L.map('map',{zoomControl:true,attributionControl:true,zoomSnap:0.25}).setView([20.3,-103.8],7);
map.zoomControl.setPosition('bottomleft');
const G={subdomains:['mt0','mt1','mt2','mt3'],maxZoom:21,maxNativeZoom:21,attribution:'© Google'};
const GI={...G,attribution:'© Google · Imágenes'};
const baseLayers={
  'Cartográfico claro':L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}',{attribution:'© Esri · HERE · Garmin',subdomains:'abcd',maxZoom:20}),
  'Google Maps':L.tileLayer('https://{s}.google.com/vt/lyrs=r&x={x}&y={y}&z={z}',G),
  'Google Hybrid':L.tileLayer('https://{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}',GI),
  'Google Satellite':L.tileLayer('https://{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',GI),
  'Relieve':L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',{attribution:'© OpenStreetMap © OpenTopoMap',subdomains:'abc',maxZoom:17}),
  'Topográfico':L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}',{attribution:'© Esri · Maxar · Garmin',maxZoom:19})
};
const DARK_BASES=new Set(['Google Hybrid','Google Satellite']);
let curBase='Topográfico';      // mapa topográfico de Esri por defecto
baseLayers[curBase].addTo(map);
map.getContainer().classList.add('topographic');
L.control.layers(baseLayers,null,{position:'bottomright',collapsed:true}).addTo(map);
map.on('baselayerchange',e=>{curBase=e.name;if(layer)styleAll();});
const isDark=()=>DARK_BASES.has(curBase);
let layer=null;
let anpOpacity=0.55;        // opacidad de relleno de las ANP (slider)
let anpVisible=true;        // visibilidad de la capa ANP (checkbox)

/* Diagnóstico de capas base: si una capa no entrega NINGÚN tile en ~5s
   (bloqueo por sandbox de previsualización, CSP, ad-blocker o mixed-content),
   se revierte automáticamente a Cartográfico claro y se explica la causa. */
const toast=document.getElementById('toast');
let toastT=null;
function showToast(msg){
  toast.innerHTML=msg;toast.style.display='block';
  clearTimeout(toastT);toastT=setTimeout(()=>toast.style.display='none',11000);
}
const FALLBACK='Cartográfico claro';
Object.entries(baseLayers).forEach(([nombre,lyr])=>{
  let ok=0,fail=0,revisado=false;
  lyr.on('load',()=>{ok++;});
  lyr.on('tileerror',()=>{fail++;});
  lyr.on('add',()=>{
    ok=0;fail=0;revisado=false;
    setTimeout(()=>{
      if(revisado||curBase!==nombre||ok>0)return; // cargó bien, o ya no es la capa activa
      revisado=true;
      const mixto=location.protocol==='https:'&&/^http:/.test(lyr._url);
      const motivo=mixto
        ? `usa <code>http://</code> y el navegador la bloquea en páginas HTTPS (contenido mixto)`
        : `el entorno de previsualización o un bloqueador de anuncios está impidiendo la conexión a <code>${new URL(lyr._url.replace('{s}','mt1').replace(/\{[xyz]\}/g,'0')).hostname}</code>`;
      showToast(`<b>«${nombre}» no cargó ningún tile.</b> Lo más probable es que ${motivo}. `+
        `Se restableció la capa <b>${FALLBACK}</b>. Prueba abrir el archivo descargado directamente en el navegador (fuera de la previsualización) o revisa la consola (F12) para el detalle exacto.`);
      if(baseLayers[FALLBACK]&&curBase!==FALLBACK){
        map.removeLayer(lyr);map.addLayer(baseLayers[FALLBACK]);curBase=FALLBACK;styleAll();
      }
    },5000);
  });
});


function styleFor(p,hover){
  const c=COLORS[colorBy][p[colorBy]]||'#777';const dark=isDark();
  const fo=hover?Math.min(1,anpOpacity+0.2):anpOpacity;
  return {color:hover?(dark?'#fff':'#263238'):(dark?'#ffffffcc':c),weight:hover?2.4:(dark?1.3:1),
    fillColor:c,fillOpacity:fo,opacity:dark?.95:.9};
}
function styleAll(){map.getContainer().classList.toggle("topographic",curBase==="Topográfico");if(layer)layer.eachLayer(l=>l.setStyle(styleFor(l.feature.properties,false)));}
let drawMap;
/* ---------- selector de traslapes (esquemas superpuestos) ---------- */
/* Devuelve los features filtrados cuya geometría contiene al punto dado. */
function overlapsAt(latlng){
  const pt=turf.point([latlng.lng,latlng.lat]); const out=[];
  for(const f of filtered()){
    const bb=f._bb;
    if(bb&&(latlng.lng<bb[0]||latlng.lng>bb[2]||latlng.lat<bb[1]||latlng.lat>bb[3]))continue;
    try{ if(turf.booleanPointInPolygon(pt,f)) out.push(f); }catch(e){}
  }
  return out;
}
function layerForFid(fid){
  if(!layer)return null; let found=null;
  layer.eachLayer(l=>{ if(l.feature&&l.feature.properties.fid===fid) found=l; });
  return found;
}
const opEl=document.getElementById('overlapPicker');
const opBody=document.getElementById('opBody');
const opTitle=document.getElementById('opTitle');
let opOpenAt=0, opHi=[];
function closePicker(){
  opEl.classList.remove('open'); opEl.setAttribute('aria-hidden','true');
  opHi.forEach(h=>{ try{h.l.setStyle(styleFor(h.p,false));}catch(e){} });
  opHi=[]; opBody.innerHTML='';
}
function showPicker(latlng,feats,cp){
  closePicker();
  feats=feats.slice().sort((a,b)=>a.properties.SUPERFICIE-b.properties.SUPERFICIE);
  opTitle.textContent=feats.length+' registros superpuestos';
  feats.forEach((f,i)=>{
    const p=f.properties;
    const row=document.createElement('button');
    row.type='button'; row.className='op-row'; row.style.animationDelay=(i*40)+'ms';
    row.innerHTML=`<span class="op-dot" style="background:${ADMIN_COL[p.ADMIN]||'#64748B'}"></span>`+
      `<span class="op-info"><span class="op-name">${escapeHTML(p.NOM_ANP)}</span>`+
      `<span class="op-meta">${escapeHTML(p.TIPO)} · <span class="mono">${fmtHa(p.SUPERFICIE)} ha</span></span></span>`+
      `<span class="op-goto">▸</span>`;
    const lyr=layer.getLayers().find(candidate=>candidate.feature===f) || layerForFid(p.fid);
    row.onmouseenter=()=>{ if(lyr){ lyr.setStyle(styleFor(p,true)); lyr.bringToFront(); opHi.push({l:lyr,p}); } };
    row.onmouseleave=()=>{ if(lyr){ lyr.setStyle(styleFor(p,false)); opHi=opHi.filter(h=>h.l!==lyr); } };
    row.onclick=ev=>{ ev.stopPropagation(); closePicker(); openPopup(p,lyr); };
    opBody.appendChild(row);
  });
  opEl.classList.add('open'); opEl.setAttribute('aria-hidden','false');
  opOpenAt=Date.now();
  /* posición junto al clic, contenida dentro del mapa */
  const sz=map.getSize(); const pw=opEl.offsetWidth, ph=opEl.offsetHeight;
  let x=cp.x+14, y=cp.y+14;
  if(x+pw>sz.x-8) x=cp.x-pw-14;
  if(y+ph>sz.y-8) y=cp.y-ph-14;
  opEl.style.left=Math.max(8,x)+'px'; opEl.style.top=Math.max(8,y)+'px';
}
function handlePolygonClick(e,p,lyr){ if(measureMode)return;
  const hits=(e&&e.latlng)?overlapsAt(e.latlng):[ {properties:p} ];
  if(hits.length<=1){ closePicker(); openPopup(p,lyr); return; }
  showPicker(e.latlng,hits,e.containerPoint);
}
document.getElementById('opClose').onclick=e=>{ e.stopPropagation(); closePicker(); };
L.DomEvent.disableClickPropagation(opEl);
L.DomEvent.disableScrollPropagation(opEl);
map.on('click',()=>{ if(opEl.classList.contains('open')&&Date.now()-opOpenAt>350) closePicker(); });
map.on('zoomstart movestart',()=>{ if(opEl.classList.contains('open')) closePicker(); });

/* ---------- capa de límite municipal ---------- */
map.createPane('munPane');
map.getPane('munPane').style.zIndex=450;       // encima del overlayPane (400) → límites visibles sobre las ANP
const munStyle={color:'#536668',weight:.85,fill:false,opacity:.56,lineJoin:'round'};
const munStyleHover={color:'#16467e',weight:2,fill:false,opacity:1};
const munLayer=L.geoJSON(MUN_GEO,{
  pane:'munPane',style:munStyle,
  onEachFeature:(f,lyr)=>{
    lyr.on('mouseover',()=>lyr.setStyle(munStyleHover));
    lyr.on('mouseout',()=>lyr.setStyle(munStyle));
  }
});
/* Etiquetas permanentes en layerGroup aparte para poder prenderlas/apagarlas sin tocar el trazado */
const munLabelLayer=L.layerGroup();
munLayer.eachLayer(lyr=>{
  const name=lyr.feature.properties.nombre;
  let c; try{c=lyr.getBounds().getCenter();}catch(e){return;}
  munLabelLayer.addLayer(L.tooltip({permanent:true,direction:'center',className:'mun-label'})
    .setLatLng(c).setContent(name));
});
munLayer.addTo(map);                            // visible por defecto

/* ---------- panel de capas (overlays + opacidad) ---------- */
document.getElementById('lp-hd').onclick=()=>{
  document.getElementById('layerpanel').classList.toggle('collapsed');
  requestAnimationFrame(()=>{ positionLegendUnderLayers(); requestAnimationFrame(positionLegendUnderLayers); });
};
document.getElementById('lp-anp').onchange=e=>{
  anpVisible=e.target.checked;
  if(anpVisible&&layer&&!map.hasLayer(layer))layer.addTo(map);
  else if(!anpVisible&&layer&&map.hasLayer(layer))map.removeLayer(layer);
  document.getElementById('lp-anp-op').disabled=!anpVisible;
};
const lpAnpOp=document.getElementById('lp-anp-op'),lpAnpPct=document.getElementById('lp-anp-pct');
lpAnpOp.oninput=e=>{
  anpOpacity=+e.target.value/100;
  lpAnpPct.textContent=e.target.value+'%';
  styleAll();
};
const lpMun=document.getElementById('lp-mun'),lpMunLab=document.getElementById('lp-mun-labels');
lpMun.onchange=e=>{
  if(e.target.checked){munLayer.addTo(map);if(lpMunLab.checked)munLabelLayer.addTo(map);}
  else{map.removeLayer(munLayer);map.removeLayer(munLabelLayer);}
  lpMunLab.disabled=!e.target.checked;
};
lpMunLab.onchange=e=>{
  e.target.checked?munLabelLayer.addTo(map):map.removeLayer(munLabelLayer);
};
function popupMaxWidth(){
  const w=map.getSize().x||window.innerWidth;
  if(w<=380) return Math.max(220,Math.min(280,w-36));
  if(w<=768) return Math.min(300,Math.floor(w*0.88));
  if(w>=1600) return 340;
  return 300;
}
let justOpenedPanel=false;
function openPopup(p,lyr){ justOpenedPanel=true; showInfoPanel(p); setTimeout(()=>{justOpenedPanel=false;},200); }
/* Panel de información lateral */
function showInfoPanel(p){
  const panel=document.getElementById('infoPanel');
  const body=document.getElementById('ip-body');
  const foot=document.getElementById('ip-foot');
  const adm=document.getElementById('ip-admin');
  const c=ADMIN_COL[p.ADMIN]||'#64748B';
  adm.textContent=p.ADMIN||'—';
  adm.style.color='#fff';
  adm.parentElement.style.background=`linear-gradient(135deg,${c},${c}dd)`;
  const lat=(typeof p.lat==='number')?p.lat.toFixed(4):'—';
  const lon=(typeof p.lon==='number')?p.lon.toFixed(4):'—';
  body.innerHTML=`
    <h3 class="ip-name">${escapeHTML(p.NOM_ANP||'—')}</h3>
    <div class="ip-row"><span class="k">Tipo</span><span class="v">${escapeHTML(p.TIPO||'—')}</span></div>
    <div class="ip-row"><span class="k">Región / JIMA</span><span class="v">${escapeHTML(p.REGION||'—')} · ${escapeHTML(p.JIMA||'—')}</span></div>
    <div class="ip-row"><span class="k">Zona</span><span class="v">${escapeHTML(p.ZONA||'—')}</span></div>
    <div class="ip-row"><span class="k">Subzona</span><span class="v">${escapeHTML(p.SUBZONA||'—')}</span></div>
    <div class="ip-row"><span class="k">Municipio</span><span class="v">${escapeHTML(p.MUNICIPIO||'—')}, ${escapeHTML(p.ENTIDAD||'—')}</span></div>
    <div class="ip-row"><span class="k">Superficie</span><span class="v">${fmtHa(p.SUPERFICIE)} ha</span></div>
    <div class="ip-row"><span class="k">Punto de referencia</span><span class="v">${lat}, ${lon}</span></div>`;
  foot.innerHTML=`
    <button type="button" class="btn primary" id="ip-isolate">Aislar área</button>
    <button type="button" class="btn" id="ip-zoom">Zoom</button>`;
  const iso=document.getElementById('ip-isolate');
  if(iso)iso.onclick=()=>{ state.q=p.NOM_ANP;document.getElementById('q').value=state.q;closeInfoPanel();apply(); };
  const zm=document.getElementById('ip-zoom');
  if(zm)zm.onclick=()=>{
    const fs=F.filter(x=>x.properties.NOM_ANP===p.NOM_ANP);
    if(fs.length){map.fitBounds(L.geoJSON({type:'FeatureCollection',features:fs}).getBounds(),{padding:[40,40],maxZoom:12});}
  };
  panel.classList.add('open');
  panel.setAttribute('aria-hidden','false');
}
function closeInfoPanel(){
  const panel=document.getElementById('infoPanel');
  panel.classList.remove('open');
  panel.setAttribute('aria-hidden','true');
}
document.getElementById('ip-close').addEventListener('click',(e)=>{ e.stopPropagation(); closeInfoPanel(); });
/* clic en el mapa cierra el panel (sin interferir con el clic en polígonos) */
map.on('click',()=>{
  const panel=document.getElementById('infoPanel');
  /* The area sheet is closed explicitly, never by a map click. */
});

/* ---------- charts ---------- */
const baseOpts={responsive:true,maintainAspectRatio:false,animation:{duration:280},
  plugins:{legend:{display:false},tooltip:{backgroundColor:'#263238',padding:9,cornerRadius:7,
    titleFont:{family:'Poppins',size:12},bodyFont:{family:'IBM Plex Mono',size:11.5}}}};
Chart.defaults.font.family='Poppins';Chart.defaults.color='#546E7A';Chart.defaults.font.size=12;

const chAdmin=new Chart(document.getElementById('ch-admin'),{type:'doughnut',
  data:{labels:[],datasets:[{data:[],backgroundColor:[],borderColor:'#FFFFFF',borderWidth:2}]},
  options:{...baseOpts,cutout:'58%',plugins:{...baseOpts.plugins,
    legend:{display:true,position:'right',labels:{boxWidth:11,boxHeight:11,padding:9,font:{size:11}}},
    tooltip:{...baseOpts.plugins.tooltip,callbacks:{label:c=>` ${c.label}: ${adminMetric==='sup'?fmtHa(c.raw)+' ha':c.raw+' pol.'}`}}}}});

function hbar(id,onClick){
  let ch;
  ch=new Chart(document.getElementById(id),{type:'bar',
    data:{labels:[],datasets:[{data:[],backgroundColor:[],borderRadius:4,barThickness:'flex',maxBarThickness:22}]},
    options:{...baseOpts,indexAxis:'y',
      scales:{x:{grid:{color:'#E3E7EA'},ticks:{callback:v=>v>=1000?(v/1000)+'k':v}},
              y:{grid:{display:false},ticks:{font:{size:10.5},crossAlign:'far'}}},
      plugins:{...baseOpts.plugins,tooltip:{...baseOpts.plugins.tooltip,
        callbacks:{label:c=>` ${fmtHa(c.raw)} ha`}}},
      onClick:(e,el)=>{if(el.length&&onClick)onClick(ch.data.labels[el[0].index]);}}});
  return ch;
}
const chTipo=hbar('ch-tipo',null);
const chRegion=hbar('ch-region',(label)=>{
  if(state.region.has(label))state.region.delete(label);else state.region.add(label);
  syncMulti('region');apply();
});
const chZona=hbar('ch-zona',(label)=>{
  const key=zonaLevel==='ZONA'?'zona':'subzona';
  if(state[key].has(label))state[key].delete(label);else state[key].add(label);
  syncMulti(key);apply();
});
chZona.options.plugins.tooltip.callbacks.label=c=>zonaMetric==='sup'?` ${fmtHa(c.raw)} ha`:` ${c.raw} pol.`;

function agg(feats,key,metric){
  const m={};feats.forEach(f=>{const p=f.properties;const v=p[key];
    m[v]=(m[v]||0)+(metric==='cnt'?1:p.SUPERFICIE);});
  return Object.entries(m).sort((a,b)=>b[1]-a[1]);
}
function updateCharts(feats){
  // admin donut
  const a=agg(feats,'ADMIN',adminMetric);
  chAdmin.data.labels=a.map(x=>x[0]);
  chAdmin.data.datasets[0].data=a.map(x=>Math.round(x[1]*(adminMetric==='sup'?1:1)));
  chAdmin.data.datasets[0].backgroundColor=a.map(x=>ADMIN_COL[x[0]]||'#999');
  chAdmin.update();
  // tipo
  const t=agg(feats,'TIPO','sup');
  chTipo.data.labels=t.map(x=>x[0]);
  chTipo.data.datasets[0].data=t.map(x=>Math.round(x[1]));
  chTipo.data.datasets[0].backgroundColor=t.map(x=>COLORS.TIPO[x[0]]);
  chTipo.update();
  // region
  const r=agg(feats,'REGION','sup');
  chRegion.data.labels=r.map(x=>x[0]);
  chRegion.data.datasets[0].data=r.map(x=>Math.round(x[1]));
  chRegion.data.datasets[0].backgroundColor=r.map(x=>state.region.size? (state.region.has(x[0])?COLORS.REGION[x[0]]:'#cfd3c4') : COLORS.REGION[x[0]]);
  chRegion.update();
  // zonificación (zona / subzona)
  const zk=zonaLevel;
  const zkey=zk==='ZONA'?'zona':'subzona';
  const z=agg(feats,zk,zonaMetric);
  chZona.data.labels=z.map(x=>x[0]);
  chZona.data.datasets[0].data=z.map(x=>Math.round(x[1]));
  chZona.data.datasets[0].backgroundColor=z.map(x=>{
    const base=(COLORS[zk]&&COLORS[zk][x[0]])||'#3F9E8A';
    return state[zkey].size?(state[zkey].has(x[0])?base:'#cfd3c4'):base;
  });
  chZona.update();
}

/* ---------- KPIs ---------- */
const KICO={
  shield:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
  area:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3h18v18H3z"/><path d="M3 9h18"/><path d="M9 21V9"/></svg>',
  mun:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-7.58 8-13a8 8 0 1 0-16 0c0 5.42 8 13 8 13z"/><circle cx="12" cy="9" r="2.5"/></svg>',
  pct:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 5L5 19"/><circle cx="6.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/></svg>',
  fed:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21h18"/><path d="M5 21V7l7-4 7 4v14"/><path d="M9 21v-6h6v6"/></svg>',
  est:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 21h18"/><path d="M4 21V8h16v13"/><path d="M8 21v-9"/><path d="M12 21v-9"/><path d="M16 21v-9"/></svg>',
  munp:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l9-7 9 7"/><path d="M5 9.5V21h14V9.5"/><path d="M9 21v-6h6v6"/></svg>'
};
function kpiCard(ico,val,label,bg,fg,accent){
  return `<div class="kpi${accent?' accent':''}"><div class="kico" style="background:${bg};color:${fg}">${KICO[ico]}</div><div><div class="v">${val}</div><div class="l">${label}</div></div></div>`;
}
const DOM_ADMIN=(()=>{
  const acc={};
  P.forEach(p=>{
    const o=acc[p.NOM_ANP]||(acc[p.NOM_ANP]={});
    const e=o[p.ADMIN]||(o[p.ADMIN]={n:0,ha:0});
    e.n++;e.ha+=p.SUPERFICIE||0;
  });
  const dom={};
  Object.keys(acc).forEach(n=>{
    dom[n]=Object.keys(acc[n]).sort((a,b)=>acc[n][b].n-acc[n][a].n||acc[n][b].ha-acc[n][a].ha)[0];
  });
  return dom;
})();
function updateKPIs(feats){
  const ps=feats.map(f=>f.properties);
  const esq=uniq(ps.map(p=>p.NOM_ANP)).length;
  const sup=ps.reduce((s,p)=>s+p.SUPERFICIE,0);
  const mun=uniq(ps.filter(p=>p.ENTIDAD==='Jalisco'&&p.MUNICIPIO!=='Sin asignar').map(p=>p.MUNICIPIO)).length;
  const cnt=a=>uniq(ps.map(p=>p.NOM_ANP).filter(n=>DOM_ADMIN[n]===a)).length;
  const fed=cnt('Federal');
  const est=cnt('Estatal');
  const munp=cnt('Municipal');
  document.getElementById('kpis').innerHTML=
    kpiCard('shield',esq,'Áreas de conservación','#E3F2EC','#1E6F5C',false)+
    kpiCard('area',fmtHa(feats.length===F.length?STATS.union_ha:sup),feats.length===F.length?'Cobertura de Jalisco sin traslapes (ha)':'Suma con traslapes (ha)','#E3F2EC','#1E6F5C',true)+
    kpiCard('mun',mun,'Municipios','#FDF1DC','#B45309',false)+
    kpiCard('area',fmtHa(feats.length===F.length?sup:STATS.union_ha),feats.length===F.length?'Suma con traslapes (ha)':'Cobertura estatal sin traslapes (ha)','#E8EEF7','#1F5AA6',false)+
    kpiCard('fed',fed,'Áreas federales*','#E8EEF7','#1F5AA6',false)+
    kpiCard('est',est,'Áreas estatales*','#E3F2EC','#1E6F5C',false)+
    kpiCard('munp',munp,'Áreas municipales*','#FDF1DC','#B45309',false);
}

/* ---------- table ---------- */
let tPage=0; const tPerPage=15; let tQuery='';
function updateTable(feats){
  let rows=feats.map(f=>f.properties).sort((a,b)=>{
    let r=a[sortKey]<b[sortKey]?-1:a[sortKey]>b[sortKey]?1:0;return r*sortDir;});
  if(tQuery){
    const q=tQuery.toLowerCase();
    rows=rows.filter(p=>[p.NOM_ANP,p.TIPO,p.ADMIN,p.REGION,p.ZONA,p.MUNICIPIO].some(v=>String(v||'').toLowerCase().includes(q)));
  }
  const total=rows.length;
  const pages=Math.max(1,Math.ceil(total/tPerPage));
  if(tPage>=pages)tPage=pages-1;
  const pageRows=rows.slice(tPage*tPerPage,(tPage+1)*tPerPage);
  const tb=document.getElementById('tbody');
  document.getElementById('empty').style.display=total?'none':'block';
  document.getElementById('tshown').textContent=total;
  document.getElementById('ttotal').textContent=F.length;
  document.getElementById('tcount').textContent=total+' filas';
  const tpInfo=document.getElementById('tp-info');
  if(tpInfo)tpInfo.textContent=(tPage+1)+' / '+pages;
  const tpPrev=document.getElementById('tp-prev'),tpNext=document.getElementById('tp-next');
  if(tpPrev)tpPrev.disabled=tPage<=0;
  if(tpNext)tpNext.disabled=tPage>=pages-1;
  tb.innerHTML=pageRows.map(p=>`<tr data-fid="${p.fid}">
    <td><span class="tdot" style="background:${ADMIN_COL[p.ADMIN]}"></span>${escapeHTML(p.NOM_ANP)}</td>
    <td>${escapeHTML(p.TIPO)}</td><td>${escapeHTML(p.ADMIN)}</td><td>${escapeHTML(p.REGION)}</td><td>${escapeHTML(p.ZONA||'—')}</td><td>${escapeHTML(p.MUNICIPIO)}</td>
    <td class="num">${fmtHa(p.SUPERFICIE)}</td></tr>`).join('');
  tb.querySelectorAll('tr').forEach(tr=>tr.onclick=()=>{
    const f=F.find(x=>x.properties.fid==tr.dataset.fid);
    const pad=isMobile()?[28,52]:[40,40];
    map.fitBounds(L.geoJSON(f).getBounds(),{maxZoom:12,padding:pad});
    setTimeout(()=>openPopup(f.properties),280);});
  document.querySelectorAll('thead th').forEach(th=>{
    th.classList.toggle('sorted',th.dataset.c===sortKey);
    const ar=th.querySelector('.ar');if(ar)ar.textContent=th.dataset.c===sortKey?(sortDir>0?'↑':'↓'):'↕';});
}
document.getElementById('tq').oninput=e=>{tQuery=e.target.value.trim();tPage=0;updateTable(filtered());};
document.getElementById('tp-prev').onclick=()=>{if(tPage>0){tPage--;updateTable(filtered());}};
document.getElementById('tp-next').onclick=()=>{tPage++;updateTable(filtered());};

/* ---------- legend (debajo del panel de capas, posición adaptativa) ---------- */
function positionLegendUnderLayers(){
  const lp=document.getElementById('layerpanel');
  const lg=document.getElementById('legend');
  const wrap=document.querySelector('.map-wrap');
  if(!lp||!lg||!wrap) return;
  const wrapRect=wrap.getBoundingClientRect();
  const lpRect=lp.getBoundingClientRect();
  const gap=8;
  // top relativo al map-wrap: justo debajo del panel de capas
  let top=Math.max(8, lpRect.bottom - wrapRect.top + gap);
  // evitar que se salga por abajo del mapa
  const maxTop=Math.max(8, wrapRect.height - 48);
  if(top>maxTop) top=maxTop;
  lg.style.top=top+'px';
  lg.style.setProperty('--key-room', Math.max(82, wrapRect.height-top-105)+'px');
  lg.style.right=getComputedStyle(lp).right || (window.innerWidth<=768?'8px':'12px');
  lg.style.left='auto';
  lg.style.bottom='auto';
  // misma anchura visual que el panel cuando ambos están abiertos
  if(!lp.classList.contains('collapsed') && !lg.classList.contains('collapsed')){
    lg.style.width=Math.round(lpRect.width)+'px';
    lg.style.maxWidth=Math.round(lpRect.width)+'px';
  }else if(lg.classList.contains('collapsed')){
    lg.style.width='auto';
    lg.style.maxWidth=Math.min(228, Math.round(wrapRect.width - 60))+'px';
  }else{
    lg.style.width='';
    lg.style.maxWidth='';
  }
}
function updateLegend(){
  const m=COLORS[colorBy];const title={ADMIN:'Nivel administrativo',TIPO:'Modalidad de conservación',REGION:'Región',ZONA:'Zona de manejo',SUBZONA:'Subzona',MUNICIPIO:'Municipio',JIMA:'JIMA'}[colorBy];
  const entries=Object.entries(m).filter(([k])=>uniq(P.map(p=>p[colorBy])).includes(k))
    .sort((a,b)=>a[0].localeCompare(b[0]));
  const titleEl=document.getElementById('lg-title');
  const bodyEl=document.getElementById('lg-body');
  if(titleEl) titleEl.textContent=title;
  if(bodyEl) bodyEl.innerHTML=entries.map(([k,v])=>`<div class="li"><span class="sw" style="background:${v}"></span>${escapeHTML(k)}</div>`).join('');
  requestAnimationFrame(positionLegendUnderLayers);
}
const legendEl=document.getElementById('legend');
const lgHd=document.getElementById('lg-hd');
if(lgHd&&legendEl){
  lgHd.onclick=e=>{
    e.stopPropagation();
    legendEl.classList.toggle('collapsed');lgHd.setAttribute('aria-expanded',String(!legendEl.classList.contains('collapsed')));
    requestAnimationFrame(()=>{ positionLegendUnderLayers(); requestAnimationFrame(positionLegendUnderLayers); });
  };
  if(window.innerWidth<=768) legendEl.classList.add('collapsed');lgHd.setAttribute('aria-expanded',String(!legendEl.classList.contains('collapsed')));
  requestAnimationFrame(positionLegendUnderLayers);
}

/* ---------- master apply ---------- */
function apply(){
  const feats=filtered();
  applyCascade();
  drawMap(feats);updateKPIs(feats);updateCharts(feats);updateTable(feats);
  renderActiveChips();
  const fc=feats.length+' / '+F.length;
  document.getElementById('fcount').textContent=fc;
  const fcm=document.getElementById('fcount-m');if(fcm)fcm.textContent=fc;
  document.getElementById('q').value=state.q;
}
/* chips de filtros activos */
function renderActiveChips(){
  const box=document.getElementById('active-chips');if(!box)return;
  const chips=[];
  if(state.q&&state.q.trim())chips.push({label:'«'+state.q.trim()+'»',clear:()=>{state.q='';document.getElementById('q').value='';}});
  [['admin','admin'],['tipo','tipo'],['region','región'],['jima','JIMA'],['zona','zona'],['subzona','subzona'],['mun','municipio']].forEach(([key,lab])=>{
    state[key].forEach(v=>chips.push({label:v,tag:lab,clear:()=>{state[key].delete(v);syncMulti(key);
      const cb=document.querySelector('#f-'+key+' input[value="'+CSS.escape(v)+'"]');if(cb)cb.checked=false;}}));
  });
  if(state.supMin>supExtent[0]||state.supMax<supExtent[1])chips.push({label:'Superficie acotada',clear:()=>{state.supMin=supExtent[0];state.supMax=supExtent[1];smin.value=0;smax.value=100;updRangeUI();}});
  box.classList.toggle('has',chips.length>0);
  box.innerHTML='';
  chips.forEach(c=>{
    const el=document.createElement('span');el.className='achip';
    el.innerHTML=(c.tag?'<span style="opacity:.65;font-weight:500">'+c.tag+':</span>':'')+
      '<span>'+escapeHTML(c.label)+'</span><button type="button" class="ax" title="Quitar filtro">×</button>';
    el.querySelector('.ax').onclick=()=>{c.clear();apply();};
    box.appendChild(el);
  });
  if(chips.length){
    const cl=document.createElement('button');cl.type='button';cl.className='aclear';cl.textContent='Limpiar filtros';
    cl.onclick=()=>{document.getElementById('reset').click();};
    box.appendChild(cl);
  }
}

/* ---------- build filter UI ---------- */
function buildChips(){
  const wrap=document.getElementById('f-admin');
  ['Federal','Estatal','Municipal','Sin asignar'].filter(a=>P.some(p=>p.ADMIN===a)).forEach(a=>{
    const b=document.createElement('button');b.className='chip';b.setAttribute('aria-pressed','false');
    b.dataset.val=a;
    b.innerHTML=`<span class="dot" style="background:${ADMIN_COL[a]}"></span>${a}`;
    b.onclick=()=>{b.getAttribute('aria-pressed')==='true'?(state.admin.delete(a),b.setAttribute('aria-pressed','false')):(state.admin.add(a),b.setAttribute('aria-pressed','true'));apply();};
    wrap.appendChild(b);});
}
function buildMulti(propKey,stateKey,elId,cntId){
  const counts={};P.forEach(p=>counts[p[propKey]]=(counts[p[propKey]]||0)+1);
  const vals=Object.keys(counts).sort((a,b)=>counts[b]-counts[a]);
  const el=document.getElementById(elId);
  el.innerHTML=vals.map(v=>`<label><input type="checkbox" value="${escapeHTML(v)}"><span class="nm" title="${escapeHTML(v)}">${escapeHTML(v)}</span><span class="qt">${counts[v]}</span></label>`).join('');
  el.querySelectorAll('input').forEach(cb=>cb.onchange=()=>{
    cb.checked?state[stateKey].add(cb.value):state[stateKey].delete(cb.value);
    document.getElementById(cntId).textContent=state[stateKey].size?state[stateKey].size+' sel.':'';apply();});
}
const MULTI_EL={mun:'f-mun',jima:'f-jima',tipo:'f-tipo',region:'f-region',zona:'f-zona',subzona:'f-subzona'};
const MULTI_CNT={mun:'c-mun',jima:'c-jima',tipo:'c-tipo',region:'c-region',zona:'c-zona',subzona:'c-subzona'};
function syncMulti(stateKey){
  const elId=MULTI_EL[stateKey];if(!elId)return;
  document.querySelectorAll('#'+elId+' input').forEach(cb=>cb.checked=state[stateKey].has(cb.value));
  document.getElementById(MULTI_CNT[stateKey]).textContent=state[stateKey].size?state[stateKey].size+' sel.':'';
}

/* superficie dual range (log-scaled for usability) */
const LMIN=Math.log10(Math.max(supExtent[0],0.1)),LMAX=Math.log10(supExtent[1]);
const toVal=s=>Math.round(Math.pow(10,LMIN+(s/100)*(LMAX-LMIN))*100)/100;
const toSlider=v=>Math.round((Math.log10(Math.max(v,0.1))-LMIN)/(LMAX-LMIN)*100);
function updRangeUI(){
  const lo=+smin.value,hi=+smax.value;
  document.getElementById('sup-lo').textContent=fmtHa(toVal(lo))+' ha';
  document.getElementById('sup-hi').textContent=fmtHa(toVal(hi))+' ha';
  const fill=document.getElementById('sup-fill');fill.style.left=lo+'%';fill.style.width=(hi-lo)+'%';
  const act=(state.supMin>supExtent[0]||state.supMax<supExtent[1]);
  document.getElementById('c-sup').textContent=act?'activo':'';
}
const smin=document.getElementById('sup-min'),smax=document.getElementById('sup-max');
function rangeChange(){
  if(+smin.value>+smax.value){if(this===smin)smin.value=smax.value;else smax.value=smin.value;}
  state.supMin=+smin.value<=0?supExtent[0]:toVal(+smin.value);
  state.supMax=+smax.value>=100?supExtent[1]:toVal(+smax.value);
  updRangeUI();apply();
}
smin.oninput=smax.oninput=rangeChange;

/* ---------- events ---------- */
/* Expandir gráfica: siempre modal (móvil a pantalla completa vía CSS) */
let cmChart=null;
const cmEl=document.getElementById('chartModal');
const cmBg=document.getElementById('cmBg');
const cmClose=document.getElementById('cmClose');
const cmCanvas=document.getElementById('cmCanvas');
const cmTitle=document.getElementById('cmTitle');
const isMobile=()=>window.matchMedia('(max-width:768px)').matches || window.innerWidth<768;

function expandChart(srcCanvasId,title){
  const src=Chart.getChart(srcCanvasId);
  if(!src) return;
  if(cmChart){ cmChart.destroy(); cmChart=null; }
  cmTitle.textContent=title;
  cmEl.classList.add('open');
  cmEl.setAttribute('aria-hidden','false');
  document.body.style.overflow='hidden';
  const legendPos=isMobile()?'bottom':'right';
  const cfg={
    type:src.config.type,
    data:{labels:src.data.labels.slice(),datasets:src.data.datasets.map(d=>({...d,data:d.data.slice()}))},
    options:Object.assign({},src.options,{
      responsive:true,maintainAspectRatio:false,
      animation:false,
      plugins:Object.assign({},src.options.plugins||{},{
        legend:src.options.plugins&&src.options.plugins.legend
          ?Object.assign({},src.options.plugins.legend,{position:src.config.type==='doughnut'?legendPos:(src.options.plugins.legend.position||'top'),labels:Object.assign({},src.options.plugins.legend.labels,{font:{family:'Poppins',size:isMobile()?12:13},boxWidth:14,padding:isMobile()?8:11})})
          :{display:false}
      })
    })
  };
  if(cfg.options.scales){
    cfg.options.scales=Object.assign({},cfg.options.scales);
    if(cfg.options.scales.x) cfg.options.scales.x=Object.assign({},cfg.options.scales.x,{ticks:Object.assign({},cfg.options.scales.x.ticks||{},{font:{size:isMobile()?10:12}})});
    if(cfg.options.scales.y) cfg.options.scales.y=Object.assign({},cfg.options.scales.y,{ticks:Object.assign({},cfg.options.scales.y.ticks||{},{font:{size:isMobile()?10:12}})});
  }
  requestAnimationFrame(()=>{ cmChart=new Chart(cmCanvas,cfg); });
}
function closeChartModal(){
  cmEl.classList.remove('open');
  cmEl.returnFocus?.focus({preventScroll:true});
  cmEl.setAttribute('aria-hidden','true');
  document.body.style.overflow='';
  if(cmChart){ cmChart.destroy(); cmChart=null; }
}
document.querySelectorAll('.chart-expand').forEach(btn=>btn.onclick=()=>{
  expandChart(btn.dataset.chart, btn.dataset.title);
});
cmClose.onclick=closeChartModal;
cmBg.onclick=closeChartModal;
document.addEventListener('keydown',e=>{ if(e.key==='Escape'&&cmEl.classList.contains('open')) closeChartModal(); });

/* Filtros: drawer deslizante en móvil */
const filtersCol=document.getElementById('filtersCol');
const filtersToggle=document.getElementById('filtersToggle');
const drawerBackdrop=document.getElementById('drawerBackdrop');
function setDrawer(open){
  if (open === filtersCol.classList.contains('open')) return;

  filtersCol.classList.toggle('open',open);
  filtersToggle.setAttribute('aria-expanded',open?'true':'false');
  if(drawerBackdrop)drawerBackdrop.classList.toggle('show',open);
  if(open) {
    filtersCol.scrollTop=0;
    const search = document.getElementById('q');
    (search.getClientRects().length ? search : document.getElementById('close-filters')).focus();
  } else filtersToggle.focus({preventScroll:true});
}
if(filtersToggle&&filtersCol){
  filtersToggle.onclick=()=>setDrawer(!filtersCol.classList.contains('open'));
}
if(drawerBackdrop)drawerBackdrop.onclick=()=>setDrawer(false);

document.getElementById('q').oninput=e=>{state.q=e.target.value;apply();};
document.getElementById('mf-mun').oninput=()=>{applyCascade();};
/* acordeones de filtros */
document.querySelectorAll('.fgroup > .flabel').forEach(lb=>{
  lb.setAttribute('aria-expanded',String(!lb.parentElement.classList.contains('closed')));
  lb.addEventListener('click',()=>lb.setAttribute('aria-expanded',String(!lb.parentElement.classList.toggle('closed'))));
});
document.getElementById('mf-subzona').oninput=()=>{applyCascade();};
document.querySelectorAll('#colorby button').forEach(b=>b.onclick=()=>{
  document.querySelectorAll('#colorby button').forEach(x=>x.setAttribute('aria-pressed','false'));
  b.setAttribute('aria-pressed','true');colorBy=b.dataset.k;updateLegend();drawMap(filtered());});
document.querySelectorAll('#mt-admin button').forEach(b=>b.onclick=()=>{
  document.querySelectorAll('#mt-admin button').forEach(x=>x.setAttribute('aria-pressed','false'));
  b.setAttribute('aria-pressed','true');adminMetric=b.dataset.m;updateCharts(filtered());});
document.querySelectorAll('#mz-zona button').forEach(b=>b.onclick=()=>{
  document.querySelectorAll('#mz-zona button').forEach(x=>x.setAttribute('aria-pressed','false'));
  b.setAttribute('aria-pressed','true');zonaMetric=b.dataset.m;updateCharts(filtered());});
document.querySelectorAll('#zl-zona button').forEach(b=>b.onclick=()=>{
  document.querySelectorAll('#zl-zona button').forEach(x=>x.setAttribute('aria-pressed','false'));
  b.setAttribute('aria-pressed','true');zonaLevel=b.dataset.l;updateCharts(filtered());});
document.querySelectorAll('thead th').forEach(th=>th.onclick=()=>{
  const k=th.dataset.c;if(sortKey===k)sortDir*=-1;else{sortKey=k;sortDir=k==='SUPERFICIE'?-1:1;}updateTable(filtered());});
document.getElementById('reset').onclick=()=>{
  state.admin.clear();state.tipo.clear();state.region.clear();state.jima.clear();state.zona.clear();state.subzona.clear();state.mun.clear();state.q='';
  state.supMin=supExtent[0];state.supMax=supExtent[1];
  document.querySelectorAll('#f-admin .chip').forEach(c=>c.setAttribute('aria-pressed','false'));
  document.querySelectorAll('.multi input').forEach(c=>c.checked=false);
  ['c-tipo','c-region','c-jima','c-zona','c-subzona','c-mun'].forEach(id=>document.getElementById(id).textContent='');
  document.getElementById('q').value='';
  document.getElementById('mf-mun').value='';
  document.getElementById('mf-subzona').value='';
  document.querySelectorAll('#f-mun label,#f-subzona label').forEach(lb=>lb.style.display='');
  smin.value=0;smax.value=100;updRangeUI();apply();};
document.getElementById('zoomres').onclick=()=>{const f=filtered();setDrawer(false);
  if(f.length)map.fitBounds(L.geoJSON({type:'FeatureCollection',features:f}).getBounds(),{padding:isMobile()?[24,40]:[30,30]});
  if(isMobile()&&filtersCol){setDrawer(false);}
  setTimeout(refreshMapSize,100);};
document.getElementById('csv').onclick=()=>{
  const rows=filtered().map(f=>f.properties);
  const cols=['NOM_ANP','TIPO','ADMIN','REGION','JIMA','ZONA','SUBZONA','MUNICIPIO','ENTIDAD','SUPERFICIE','lat','lon'];
  const esc=v=>`"${String(v).replace(/"/g,'""')}"`;
  const csv=[cols.join(',')].concat(rows.map(p=>cols.map(c=>esc(p[c])).join(','))).join('\n');
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob(['\ufeff'+csv],{type:'text/csv'}));
  a.download='anp_jalisco_filtrado.csv';a.click();};

/* ---------- acciones del header ---------- */
document.getElementById('hd-download').onclick=()=>{ document.getElementById('csv').click(); };
document.getElementById('hd-share').onclick=async()=>{
  const url=shareURL();
  try{
    if(navigator.share){ await navigator.share({title:document.title,url}); }
    else{ await navigator.clipboard.writeText(url); showToast('<b>Enlace copiado</b> al portapapeles.'); }
  }catch(_){ try{ await navigator.clipboard.writeText(url); showToast('<b>Enlace copiado</b> al portapapeles.'); }catch(__){} }
};

/* Interfaz clara, sin selector de tema. */
document.documentElement.dataset.theme='';

/* ---------- descargas JSON / KML de la capa ANP filtrada ---------- */
function downloadBlob(content,filename,mime){
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([content],{type:mime}));
  a.download=filename;a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),2000);
}
function escapeXml(s){
  return String(s).replace(/[<>&"']/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":"&apos;"}[c]));
}
function coordToKml([lng,lat,alt]){return `${lng},${lat}${alt!==undefined?','+alt:''}`;}
function ringToKml(coords,close=true){
  let s='';
  coords.forEach(c=>{s+=coordToKml(c)+' ';}
  );
  if(close&&coords.length)s+=coordToKml(coords[0])+' ';
  return s.trim();
}
function geomToKml(g){
  if(g.type==='Point')return `<Point><coordinates>${coordToKml(g.coordinates)}</coordinates></Point>`;
  if(g.type==='MultiPoint')return `<MultiGeometry>${g.coordinates.map(c=>`<Point><coordinates>${coordToKml(c)}</coordinates></Point>`).join('')}</MultiGeometry>`;
  if(g.type==='LineString')return `<LineString><tessellate>1</tessellate><coordinates>${g.coordinates.map(coordToKml).join(' ')}</coordinates></LineString>`;
  if(g.type==='Polygon'){
    const outer=ringToKml(g.coordinates[0]);const inner=g.coordinates.slice(1).map(r=>`<innerBoundaryIs><LinearRing><coordinates>${ringToKml(r)}</coordinates></LinearRing></innerBoundaryIs>`).join('');
    return `<Polygon><outerBoundaryIs><LinearRing><coordinates>${outer}</coordinates></LinearRing></outerBoundaryIs>${inner}</Polygon>`;
  }
  if(g.type==='MultiPolygon')return `<MultiGeometry>${g.coordinates.map(p=>{const outer=ringToKml(p[0]);const inner=p.slice(1).map(r=>`<innerBoundaryIs><LinearRing><coordinates>${ringToKml(r)}</coordinates></LinearRing></innerBoundaryIs>`).join('');return `<Polygon><outerBoundaryIs><LinearRing><coordinates>${outer}</coordinates></LinearRing></outerBoundaryIs>${inner}</Polygon>`;}).join('')}</MultiGeometry>`;
  if(g.type==='GeometryCollection')return `<MultiGeometry>${g.geometries.map(geomToKml).join('')}</MultiGeometry>`;
  return '';
}
function geoJSONToKML(fc,docName){
  let styles='';
  // estilo por ADMIN
  styles+=`<Style id="s-Federal"><PolyStyle><color>a62A6F97</color><outline>1</outline></PolyStyle><LineStyle><width>1</width><color>FF2A6F97</color></LineStyle></Style>`;
  styles+=`<Style id="s-Estatal"><PolyStyle><color>a62772688</color><outline>1</outline></PolyStyle><LineStyle><width>1</width><color>FF2772688</color></LineStyle></Style>`;
  styles+=`<Style id="s-Municipal"><PolyStyle><color>a6AD5900</color><outline>1</outline></PolyStyle><LineStyle><width>1</width><color>FFAD5900</color></LineStyle></Style>`;
  styles+=`<Style id="s-Sin asignar"><PolyStyle><color>a69AA0A6</color><outline>1</outline></PolyStyle><LineStyle><width>1</width><color>FF9AA0A6</color></LineStyle></Style>`;
  const placemarks=fc.features.map(f=>{
    const p=f.properties;
    const extData=Object.entries(p).filter(([k])=>!['geometry'].includes(k))
      .map(([k,v])=>`<Data name="${escapeXml(k)}"><value>${escapeXml(v)}</value></Data>`).join('');
    return `<Placemark><name>${escapeXml(p.NOM_ANP||'')}</name><styleUrl>#s-${escapeXml(p.ADMIN||'Sin asignar')}</styleUrl><ExtendedData>${extData}</ExtendedData>${geomToKml(f.geometry)}</Placemark>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
<Document><name>${escapeXml(docName)}</name><description>Atlas de Áreas Naturales Protegidas · SEMADET Jalisco</description>${styles}${placemarks}</Document>
</kml>`;
}
document.getElementById('dl-json').onclick=()=>{
  const fc={type:'FeatureCollection',features:filtered()};
  downloadBlob(JSON.stringify(fc,null,2),`anp_jalisco_${(STATS.fuente||'capa').replace(/[.]/g,'-')}.geojson`,'application/geo+json');
};
document.getElementById('dl-kml').onclick=()=>{
  const fc={type:'FeatureCollection',features:filtered()};
  downloadBlob(geoJSONToKML(fc,`ANP SEMADET Jalisco — ${STATS.fuente||''}`),`anp_jalisco_${(STATS.fuente||'capa').replace(/[.]/g,'-')}.kml`,'application/vnd.google-earth.kml+xml');
};

/* ---------- pantalla completa ---------- */
const mapEl=document.getElementById('map');
const mapCard=mapEl.closest('.mapcard');
const fsBtn=document.getElementById('mt-fullscreen');
function setFsIcon(active){
  fsBtn.classList.toggle('active',active);
  fsBtn.innerHTML=active
    ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M16 3v3a2 2 0 0 0 2 2h3"/><path d="M8 21v-3a2 2 0 0 0-2-2H3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/></svg>`
    : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 9V3h6"/><path d="M21 9V3h-6"/><path d="M3 15v6h6"/><path d="M21 15v6h-6"/></svg>`;
}
fsBtn.onclick=()=>{
  if(!document.fullscreenElement){
    (mapCard.requestFullscreen||mapCard.webkitRequestFullscreen||function(){}).call(mapCard);
  }else{
    (document.exitFullscreen||document.webkitExitFullscreen||function(){}).call(document);
  }
};
function refreshMapSize(){
  map.invalidateSize({pan:false});
}
document.addEventListener('fullscreenchange',()=>{
  setFsIcon(!!document.fullscreenElement);
  setTimeout(refreshMapSize,60);
  setTimeout(refreshMapSize,200);
  setTimeout(refreshMapSize,450);
  syncModalsToFullscreen();
});
document.addEventListener('webkitfullscreenchange',()=>{
  setFsIcon(!!document.webkitFullscreenElement);
  setTimeout(refreshMapSize,60);
  setTimeout(refreshMapSize,200);
  setTimeout(refreshMapSize,450);
  syncModalsToFullscreen();
});
/* La Fullscreen API solo muestra el elemento en pantalla completa y sus descendientes,
   así que los modales deben vivir dentro de él mientras dure la pantalla completa. */
function syncModalsToFullscreen(){
  const fsEl=document.fullscreenElement||document.webkitFullscreenElement;
  [document.getElementById('uploadModal'),document.getElementById('chartModal')].forEach(m=>{
    if(!m)return;
    if(fsEl){ if(m.parentElement!==fsEl){ m._origParent=m.parentElement; fsEl.appendChild(m); } }
    else if(m._origParent){ m._origParent.appendChild(m); m._origParent=null; }
  });
}

/* Resize / orientation: recalcular tamaño Leaflet y chrome del mapa */
let resizeT=null, lastMapW=0;
function onViewportChange(){
  clearTimeout(resizeT);
  resizeT=setTimeout(()=>{
    refreshMapSize();
    const w=window.innerWidth;
    if(lastMapW!==w && (w<=768 || lastMapW<=768)){
      legendEl.classList.toggle('collapsed',w<=768);lgHd.setAttribute('aria-expanded',String(w>768));
      if (window.AtlasApp && !isolatedAreaId && filtered().length===F.length && map.getZoom()<=8) map.fitBounds(munLayer.getBounds(),{padding:[30,30]});
    }
    const lp=document.getElementById('layerpanel');
    if(lp){
      if(w>1080) lp.classList.remove('collapsed');
      else if(lastMapW>1080 || lastMapW===0) lp.classList.add('collapsed');
    }
    lastMapW=w;
    if(cmChart) cmChart.resize();
    positionLegendUnderLayers();
  },120);
}
window.addEventListener('resize',onViewportChange,{passive:true});
window.addEventListener('orientationchange',()=>setTimeout(onViewportChange,180));
if(window.visualViewport){
  window.visualViewport.addEventListener('resize',onViewportChange,{passive:true});
}
(function initLayerPanel(){
  const lp=document.getElementById('layerpanel');
  if(!lp) return;
  if(window.innerWidth>1080) lp.classList.remove('collapsed');
  else lp.classList.add('collapsed');
  lastMapW=window.innerWidth;
  setTimeout(()=>{ refreshMapSize(); positionLegendUnderLayers(); },80);
})();

/* ---------- centrar a municipios ---------- */
document.getElementById('mt-zoommun').onclick=()=>{
  if(map.hasLayer(munLayer)){ map.fitBounds(munLayer.getBounds(),{padding:[30,30]}); }
  else{ munLayer.addTo(map); map.fitBounds(munLayer.getBounds(),{padding:[30,30]}); document.getElementById('lp-mun').checked=true; document.getElementById('lp-mun-labels').disabled=false; }
};

/* ---------- nuevas herramientas de mapa ---------- */
document.getElementById('mt-home').onclick=()=>{ map.fitBounds(munLayer.getBounds(),{padding:[32,32]}); };
document.getElementById('mt-geo').onclick=()=>{
  if(!navigator.geolocation){ showToast('El navegador <b>no soporta</b> geolocalización.'); return; }
  showToast('Obteniendo <b>ubicación</b>…');
  navigator.geolocation.getCurrentPosition(
    pos=>{ map.setView([pos.coords.latitude,pos.coords.longitude],12);
      L.circleMarker([pos.coords.latitude,pos.coords.longitude],{radius:8,color:'#1F5AA6',fillColor:'#1F5AA6',fillOpacity:.5,weight:2}).addTo(map); },
    ()=>showToast('<b>No se pudo</b> obtener la ubicación.'),
    {enableHighAccuracy:true,timeout:8000}
  );
};
document.getElementById('mt-print').onclick=()=>{ window.print(); };
document.getElementById('mt-share').onclick=()=>{ document.getElementById('hd-share').click(); };
/* menú "Más herramientas" */
const mtMore=document.getElementById('mt-more');
const mtMoreMenu=document.getElementById('mtMoreMenu');
function setMoreMenu(open){
  mtMoreMenu.classList.toggle('open',open);
  mtMore.classList.toggle('active-more',open);
  mtMore.setAttribute('aria-expanded',open?'true':'false');
  mtMoreMenu.setAttribute('aria-hidden',open?'false':'true');
}
mtMore.onclick=(e)=>{ e.stopPropagation(); setMoreMenu(!mtMoreMenu.classList.contains('open')); };
mtMoreMenu.querySelectorAll('.mt-btn').forEach(b=>b.addEventListener('click',()=>setMoreMenu(false)));
document.addEventListener('click',(e)=>{
  if(mtMoreMenu.classList.contains('open') && !mtMoreMenu.contains(e.target) && e.target!==mtMore) setMoreMenu(false);
});

/* ---------- herramienta de medición (distancia y superficie) ---------- */
let measureMode=null;                 // 'line' | 'area' | null
let measureLayer=L.featureGroup().addTo(map);
let measurePoints=[];
let measureShape=null;                // polyline | polygon actual
let measureTip=null;                  // tooltip fijo del resultado
function fmtDist(m){return m<1000?`${m.toFixed(1)} m`:`${(m/1000).toFixed(m<10000?2:1)} km`;}
function fmtArea(m2){
  if(m2<10000)return `${m2.toFixed(1)} m²`;
  if(m2<1000000)return `${(m2/10000).toFixed(2)} ha`;
  return `${(m2/1000000).toFixed(m2<100000000?2:0)} km²`;
}
function pathLength(latlngs){
  let d=0;for(let i=1;i<latlngs.length;i++)d+=latlngs[i-1].distanceTo(latlngs[i]);return d;
}
function sphericalPolygonArea(latlngs){
  // Fórmula del área esférica (L'Huilier) sobre el elipsoide esférico — precisión adecuada para escalas regionales
  const R=6378137;let area=0;const n=latlngs.length;
  if(n<3)return 0;
  for(let i=0;i<n;i++){
    const p1=latlngs[i],p2=latlngs[(i+1)%n];
    area+=(p2.lng-p1.lng)*Math.PI/180*(2+Math.sin(p1.lat*Math.PI/180)+Math.sin(p2.lat*Math.PI/180));
  }
  return Math.abs(area*R*R/2);
}
const measureActions=document.getElementById('measureActions');
function showMeasureActions(show){
  if(!measureActions)return;
  measureActions.classList.toggle('show',!!show);
  measureActions.setAttribute('aria-hidden',show?'false':'true');
}
let lastMeasure=null;   // {mode, latlngs:[{lng,lat}], shape} — última forma terminada, analizable
function updateAnalyzeBtn(){
  const b=document.getElementById('mt-measure-analyze');
  if(!b)return;
  const ok=measureMode==='line'?measurePoints.length>=2:measurePoints.length>=3;
  b.disabled=!ok;
}
function setMeasureBarDrawing(){
  document.getElementById('mt-measure-undo').style.display='';
  document.getElementById('mt-measure-done').style.display='';
  document.getElementById('mt-measure-close').style.display='none';
  updateAnalyzeBtn();
}
function setMeasureBarFinished(){
  document.getElementById('mt-measure-undo').style.display='none';
  document.getElementById('mt-measure-done').style.display='none';
  document.getElementById('mt-measure-close').style.display='';
  const b=document.getElementById('mt-measure-analyze');
  if(b) b.disabled=!lastMeasure;
}
function setMeasureMode(mode){ closePicker();if(window.AtlasApp)clearTerritoryTip();
  if(measureMode===mode){ stopMeasure(); return; }
  stopMeasure();
  /* limpiar el dibujo previo al entrar/cambiar de modo */
  measurePoints=[]; if(measureShape){measureLayer.removeLayer(measureShape);measureShape=null;}
  lastMeasure=null;
  measureMode=mode;
  map.getContainer().style.cursor='crosshair';
  map.doubleClickZoom.disable();
  map.getContainer().classList.add('measuring');
  document.getElementById('mt-measure-line').classList.toggle('active',mode==='line');
  document.getElementById('mt-measure-area').classList.toggle('active',mode==='area');
  showMeasureActions(true);
  setMeasureBarDrawing();
}
function stopMeasure(){
  measureMode=null;
  map.getContainer().style.cursor='';
  map.doubleClickZoom.enable();
  map.getContainer().classList.remove('measuring');
  document.getElementById('mt-measure-line').classList.remove('active');
  document.getElementById('mt-measure-area').classList.remove('active');
  showMeasureActions(false);
}
function finishMeasure(){
  if(!measureShape)return;
  /* guardar la forma para poder analizarla después de terminarla */
  if(measurePoints.length){
    lastMeasure={mode:measureMode, latlngs:measurePoints.map(ll=>({lng:ll.lng,lat:ll.lat})), shape:measureShape};
  }
  const latlngs=measureShape.getLatLngs();
  let label='';
  if(measureMode==='line'){ label=`Distancia: ${fmtDist(pathLength(latlngs))}`; }
  else if(measureMode==='area'&&latlngs.length>=3){ label=`Área: ${fmtArea(sphericalPolygonArea(latlngs))} · Perímetro: ${fmtDist(pathLength(latlngs.concat([latlngs[0]])))}`; }
  if(label){
    const c=measureShape.getBounds().getCenter();
    const tipHint=isMobile()?'toca la medición para borrarla':'clic para borrar · Terminar / doble-clic para finalizar';
    measureShape.bindTooltip(label+'<br><span style="opacity:.7;font-size:9.5px">'+tipHint+'</span>',
      {permanent:true,direction:'center',className:'measure-tip'}).openTooltip(c);
  }
  measureShape.on('click',ev=>{ L.DomEvent.stopPropagation(ev); measureLayer.removeLayer(measureShape); });
  measureShape.on('contextmenu',ev=>{ L.DomEvent.stopPropagation(ev); measureLayer.removeLayer(measureShape); });
  measurePoints=[];measureShape=null;
}
function onMeasureClick(e){
  if(!measureMode)return;
  measurePoints.push(e.latlng);
  redrawMeasure();
}
function onMeasureDblClick(){
  if(!measureMode)return;
  finishMeasure();stopMeasure();
  if(lastMeasure){ showMeasureActions(true); setMeasureBarFinished(); }
}
function undoLastPoint(){
  if(!measureMode||!measurePoints.length)return;
  measurePoints.pop();redrawMeasure();
}
function clearAllMeasurements(){
  stopMeasure();
  measurePoints=[];measureShape=null;lastMeasure=null;
  measureLayer.clearLayers();
  clearUploadedLayer();   // limpia también la forma analizada y sus intersecciones
}
function redrawMeasure(){
  updateAnalyzeBtn();
  if(measureShape){measureLayer.removeLayer(measureShape);measureShape=null;}
  if(measurePoints.length===0)return;
  const hint=isMobile()?'usa Terminar / Deshacer abajo':'doble-clic terminar · clic derecho deshace';
  if(measureMode==='line'){
    measureShape=L.polyline(measurePoints,{color:'#145244',weight:2.5,dashArray:'6 4'}).addTo(measureLayer);
    const d=pathLength(measurePoints);
    measureShape.bindTooltip(fmtDist(d)+'<br><span style="opacity:.7;font-size:9.5px">'+hint+'</span>',
      {permanent:false,direction:'top',className:'measure-tip'}).openTooltip(measurePoints[measurePoints.length-1]);
  }else{
    const pts=measurePoints.slice();
    const isPolygon=pts.length>=3;
    measureShape=(isPolygon?L.polygon:L.polyline)(pts,{color:'#145244',weight:2.5,dashArray:'6 4',fillColor:'#1E6F5C',fillOpacity:.18}).addTo(measureLayer);
    let label;
    if(isPolygon)label=`Área: ${fmtArea(sphericalPolygonArea(pts))}`;
    else label=fmtDist(pathLength(pts));
    measureShape.bindTooltip(label+'<br><span style="opacity:.7;font-size:9.5px">'+hint+'</span>',
      {permanent:false,direction:'top',className:'measure-tip'}).openTooltip(pts[pts.length-1]);
  }
}
document.getElementById('mt-measure-line').onclick=()=>setMeasureMode('line');
document.getElementById('mt-measure-area').onclick=()=>setMeasureMode('area');
document.getElementById('mt-measure-clear').onclick=(e)=>{
  if(e){ L.DomEvent.stop(e); }
  clearAllMeasurements();
  showToast('<b>Mediciones y análisis borrados</b> del mapa.');
};
const mtDone=document.getElementById('mt-measure-done');
const mtUndo=document.getElementById('mt-measure-undo');
const mtAnalyze=document.getElementById('mt-measure-analyze');
const mtClose=document.getElementById('mt-measure-close');
if(mtDone) mtDone.onclick=e=>{ e.preventDefault(); if(measureMode){ finishMeasure(); stopMeasure(); if(lastMeasure){showMeasureActions(true);setMeasureBarFinished();} } };
if(mtUndo) mtUndo.onclick=e=>{ e.preventDefault(); undoLastPoint(); };
if(mtClose) mtClose.onclick=e=>{ e.preventDefault(); lastMeasure=null; stopMeasure(); };
if(mtAnalyze) mtAnalyze.onclick=e=>{
  e.preventDefault();
  let isLine, coords, label;
  if(measureMode){
    /* dibujando: analizar el trazo en curso */
    isLine=measureMode==='line';
    const minPts=isLine?2:3;
    if(measurePoints.length<minPts){
      showToast(isLine?'Dibuja al menos <b>2 puntos</b> para analizar una línea.':'Dibuja al menos <b>3 puntos</b> para analizar un polígono.');
      return;
    }
    coords=measurePoints.map(p=>[p.lng,p.lat]);
    if(measureShape)measureLayer.removeLayer(measureShape);
    stopMeasure(); measurePoints=[];measureShape=null; lastMeasure=null;
  }else if(lastMeasure){
    /* forma ya terminada: analizarla y quitarla del mapa (la capa de análisis la representa) */
    isLine=lastMeasure.mode==='line';
    coords=lastMeasure.latlngs.map(p=>[p.lng,p.lat]);
    if(lastMeasure.shape)measureLayer.removeLayer(lastMeasure.shape);
    lastMeasure=null; stopMeasure();
  }else{
    return;
  }
  label=isLine?'Línea dibujada en el mapa':'Polígono dibujado en el mapa';
  let feat;
  if(isLine){
    feat={type:'Feature',properties:{name:label},geometry:{type:'LineString',coordinates:coords}};
  }else{
    const ring=coords.slice(); ring.push(ring[0].slice());   // cerrar el anillo
    feat={type:'Feature',properties:{name:label},geometry:{type:'Polygon',coordinates:[ring]}};
  }
  const geo={type:'FeatureCollection',features:[feat]};
  analyzeUploaded(geo,label,{fromDrawing:true,mode:isLine?'line':'area'});
};
map.on('click',onMeasureClick);
map.on('dblclick',onMeasureDblClick);
map.on('contextmenu',e=>{ if(measureMode){ L.DomEvent.stopPropagation(e); undoLastPoint(); } });
document.addEventListener('keydown',e=>{
  if(e.key!=='Escape')return;
  if(measureMode){ stopMeasure(); measurePoints=[]; lastMeasure=null; if(measureShape){measureLayer.removeLayer(measureShape);measureShape=null;} }
  else if(lastMeasure){ lastMeasure=null; showMeasureActions(false); }
});

/* ---------- subir archivo y analizar intersección ---------- */
const uploadInput=document.getElementById('upload-input');
const umEl=document.getElementById('uploadModal'),umBg=document.getElementById('umBg'),umClose=document.getElementById('umClose'),umBody=document.getElementById('umBody'),umTitle=document.getElementById('umTitle');
let uploadedLayer=null;
let uploadedHitLayer=null;
let lastUploadName='';

function openUploadModal(html,title='Análisis de polígono'){
  umTitle.textContent=title;umBody.innerHTML=html;umEl.classList.add('open');umEl.setAttribute('aria-hidden','false');
  document.body.style.overflow='hidden';
  wireUploadModalActions();
}
function closeUploadModal(){
  umEl.classList.remove('open');umEl.setAttribute('aria-hidden','true');
  document.body.style.overflow='';
}
let lastAnalysis=null;   // {title, html, fromDrawing, mode} — último análisis, para reabrirlo con clic
let lastBreakdownData=null; // {area:{pieces,total}, line:{pieces,total}} — datos para re-filtrar por ANP
function reopenAnalysis(){
  if(lastAnalysis){ openUploadModal(lastAnalysis.html, lastAnalysis.title); }
}
function clearUploadedLayer(){
  if(uploadedLayer){map.removeLayer(uploadedLayer);uploadedLayer=null;}
  if(uploadedHitLayer){map.removeLayer(uploadedHitLayer);uploadedHitLayer=null;}
  lastAnalysis=null;
  lastBreakdownData=null;
}
umClose.onclick=closeUploadModal;umBg.onclick=closeUploadModal;
document.addEventListener('keydown',e=>{ if(e.key==='Escape'&&umEl.classList.contains('open'))closeUploadModal(); });

function uploadIntroHtml(){
  return `<div class="upload-drop" id="uploadDrop" tabindex="0" role="button" aria-label="Seleccionar archivo para analizar">
    <div class="ud-ico">⬆</div>
    <h4>Analizar polígono contra ANP</h4>
    <p>Arrastra un archivo aquí o haz clic para seleccionarlo. Se calculará la superficie e intersección con las Áreas Naturales Protegidas.</p>
    <div class="ud-formats"><span>KML</span><span>GeoJSON</span><span>JSON</span><span>GPKG</span></div>
  </div>
  <p class="hint" style="margin-top:12px">Recomendado: geometrías en <b>WGS84 (EPSG:4326)</b>. Archivos en UTM u otro CRS se rechazan automáticamente.</p>
  <p class="hint" style="margin-top:8px">También puedes <b>dibujar un polígono o una línea</b> directamente en el mapa con las herramientas de medición y presionar <b>Analizar vs ANP</b>.</p>
  ${(uploadedLayer||lastAnalysis)?`<div class="upload-actions">
    ${uploadedLayer?`<button type="button" class="btn" id="um-focus">Ver capa en mapa</button>`:''}
    ${lastAnalysis?`<button type="button" class="btn" id="um-analysis">Ver ficha de análisis</button>`:''}
    ${uploadedLayer?`<button type="button" class="btn" id="um-clear">Quitar capa subida</button>`:''}
  </div>`:''}`;
}
function showUploadIntro(){ openUploadModal(uploadIntroHtml(),'Subir y analizar archivo'); }

function wireUploadModalActions(){
  const drop=document.getElementById('uploadDrop');
  if(drop){
    const pick=()=>uploadInput.click();
    drop.onclick=pick;
    drop.onkeydown=e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); pick(); } };
    drop.ondragover=e=>{ e.preventDefault(); drop.classList.add('dragover'); };
    drop.ondragleave=()=>drop.classList.remove('dragover');
    drop.ondrop=e=>{
      e.preventDefault(); drop.classList.remove('dragover');
      const f=e.dataTransfer&&e.dataTransfer.files&&e.dataTransfer.files[0];
      if(f) processUploadFile(f);
    };
  }
  const focusBtn=document.getElementById('um-focus');
  if(focusBtn) focusBtn.onclick=()=>{
    if(uploadedLayer){ map.fitBounds(uploadedLayer.getBounds(),{padding:[40,40]}); closeUploadModal(); }
  };
  const analysisBtn=document.getElementById('um-analysis');
  if(analysisBtn) analysisBtn.onclick=()=>reopenAnalysis();
  const clearBtn=document.getElementById('um-clear');
  if(clearBtn) clearBtn.onclick=()=>{
    clearUploadedLayer();
    showToast('<b>Capa subida eliminada</b> del mapa.');
    showUploadIntro();
  };
  umBody.querySelectorAll('[data-zoom-anp]').forEach(el=>{
    el.onclick=()=>{
      const name=decodeURIComponent(el.getAttribute('data-zoom-anp')||'');
      const feat=F.find(f=>f.properties&&f.properties.NOM_ANP===name);
      if(!feat) return;
      closeUploadModal();
      try{
        map.fitBounds(L.geoJSON(feat).getBounds(),{maxZoom:13,padding:[40,40]});
        setTimeout(()=>openPopup(feat.properties),280);
      }catch(_){}
    };
  });
  const reanalyze=document.getElementById('um-reanalyze');
  if(reanalyze) reanalyze.onclick=()=>showUploadIntro();
  const redraw=document.getElementById('um-redraw');
  if(redraw) redraw.onclick=()=>{
    const mode=(lastAnalysis&&lastAnalysis.mode)||'area';
    clearUploadedLayer();
    closeUploadModal();
    setMeasureMode(mode);
  };
  wireAnpSelectors();
}

document.getElementById('mt-upload').onclick=()=>showUploadIntro();

async function processUploadFile(file){
  if(!file) return;
  const fname=file.name.toLowerCase();
  lastUploadName=file.name;
  try{
    openUploadModal(`<div class="upload-loading">
      <div class="row"><div class="spinner"></div><span>Procesando <b>${escapeHTML(file.name)}</b>…</span></div>
      <div class="upload-progress"><i id="upBar" style="width:18%"></i></div>
      <span id="upStatus" style="font-size:11px">Leyendo archivo…</span>
    </div>`,'Procesando archivo');
    const setProg=(pct,msg)=>{
      const bar=document.getElementById('upBar'); const st=document.getElementById('upStatus');
      if(bar) bar.style.width=pct+'%'; if(st) st.textContent=msg;
    };
    setProg(28,'Parseando geometrías…');
    let geo=null;
    if(fname.endsWith('.kml')){ geo=await parseKML(file); }
    else if(fname.endsWith('.json')||fname.endsWith('.geojson')){ geo=await parseJSONFile(file); }
    else if(fname.endsWith('.gpkg')){ setProg(40,'Leyendo GeoPackage…'); geo=await parseGPKG(file); }
    else{ throw new Error('Formato no soportado. Use KML, JSON/GeoJSON o GeoPackage (.gpkg).'); }
    if(!geo||!geo.features||!geo.features.length)throw new Error('No se encontraron geometrías válidas en el archivo.');
    setProg(62,'Validando coordenadas…');
    await new Promise(r=>setTimeout(r,30));
    setProg(78,'Calculando intersecciones con ANP…');
    analyzeUploaded(geo,file.name,{fromDrawing:false});
  }catch(err){
    console.error(err);
    openUploadModal(`<div style="padding:14px;color:#D32F2F"><b>Error al procesar el archivo.</b><br>
      <span style="font-family:'IBM Plex Mono';font-size:11px">${String(err.message||err)}</span></div>
      <div class="upload-actions"><button type="button" class="btn primary" id="um-reanalyze">Intentar de nuevo</button></div>`,'Error');
  }finally{
    uploadInput.value='';
  }
}

uploadInput.onchange=async(e)=>{
  const file=e.target.files[0];if(!file)return;
  await processUploadFile(file);
};

async function parseJSONFile(file){
  const txt=await file.text();
  const obj=JSON.parse(txt);
  if(obj.type==='FeatureCollection')return obj;
  if(obj.type==='Feature')return {type:'FeatureCollection',features:[obj]};
  if(obj.type&&obj.coordinates)return {type:'FeatureCollection',features:[{type:'Feature',properties:{},geometry:obj}]};
  throw new Error('El JSON no parece ser GeoJSON válido.');
}

async function parseKML(file){
  const txt=await file.text();
  const doc=new DOMParser().parseFromString(txt,'text/xml');
  if(doc.getElementsByTagName('parsererror').length)throw new Error('KML mal formado.');
  const feats=[];
  const placemarks=doc.getElementsByTagName('Placemark');
  for(let i=0;i<placemarks.length;i++){
    const pm=placemarks[i];
    const props={name:textOf(pm,'name'),description:textOf(pm,'description')};
    const geo=parseKmlGeometry(pm);
    if(geo)feats.push({type:'Feature',properties:props,geometry:geo});
  }
  return {type:'FeatureCollection',features:feats};
}
function textOf(parent,tag){
  const el=parent.getElementsByTagName(tag)[0];return el?el.textContent.trim():'';
}
function parseKmlCoordinates(text){
  return text.trim().split(/\s+/).map(t=>t.split(',').map(Number));
}
function parseKmlGeometry(pm){
  const pt=pm.getElementsByTagName('Point')[0];
  if(pt)return {type:'Point',coordinates:parseKmlCoordinates(pt.getElementsByTagName('coordinates')[0].textContent)[0]};
  const ls=pm.getElementsByTagName('LineString')[0];
  if(ls)return {type:'LineString',coordinates:parseKmlCoordinates(ls.getElementsByTagName('coordinates')[0].textContent)};
  const pg=pm.getElementsByTagName('Polygon')[0];
  if(pg){
    const outer=parseKmlCoordinates(pg.getElementsByTagName('outerBoundaryIs')[0].getElementsByTagName('coordinates')[0].textContent);
    const inners=[...pg.getElementsByTagName('innerBoundaryIs')].map(ib=>parseKmlCoordinates(ib.getElementsByTagName('coordinates')[0].textContent));
    return {type:'Polygon',coordinates:[outer,...inners]};
  }
  const mg=pm.getElementsByTagName('MultiGeometry')[0];
  if(mg){
    const polys=[...mg.getElementsByTagName('Polygon')].map(p=>{
      const outer=parseKmlCoordinates(p.getElementsByTagName('outerBoundaryIs')[0].getElementsByTagName('coordinates')[0].textContent);
      const inners=[...p.getElementsByTagName('innerBoundaryIs')].map(ib=>parseKmlCoordinates(ib.getElementsByTagName('coordinates')[0].textContent));
      return [outer,...inners];
    });
    if(polys.length)return {type:'MultiPolygon',coordinates:polys};
  }
  return null;
}

async function parseGPKG(file){
  // Carga diferida de sql.js (solo cuando se sube un .gpkg). WKB se parsea inline.
  const SQL=await loadScript('/static/vendor/sql/sql-wasm.js','initSqlJs').then(initSqlJs=>initSqlJs({locateFile:f=>'/static/vendor/sql/'+f}));
  const buf=await file.arrayBuffer();
  const db=new SQL.Database(new Uint8Array(buf));
  // Identificar tabla con geometrías
  let geomTable=null,geomCol='geom';
  try{
    const r=db.exec("SELECT table_name,column_name FROM gpkg_geometry_columns LIMIT 1;");
    if(r.length){geomTable=r[0].values[0][0];geomCol=r[0].values[0][1];}
  }catch(e){}
  if(!geomTable){
    const t=db.exec("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'gpkg_%' AND name NOT LIKE 'rtree_%' LIMIT 1;");
    if(!t.length)throw new Error('GeoPackage sin tablas de datos.');
    geomTable=t[0].values[0][0];
  }
  const colsR=db.exec(`PRAGMA table_info("${geomTable}");`);
  const cols=colsR.length?colsR[0].values.map(r=>r[1]):[];
  const propsCols=cols.filter(c=>c!==geomCol);
  const sel=propsCols.length?propsCols.map(c=>`"${c}"`).join(',')+',':`'' AS ,`;
  const q=`SELECT ${sel} "${geomCol}" AS __g FROM "${geomTable}";`;
  const rows=db.exec(q);
  if(!rows.length)throw new Error('La tabla no contiene filas.');
  const colNames=rows[0].columns;const values=rows[0].values;
  const feats=[];
  for(const row of values){
    const geomBlob=row[row.length-1];
    let geo=null;
    try{
      if(geomBlob&&geomBlob.length){
        const u8=new Uint8Array(geomBlob);
        const flags=u8[3];
        const envelopeIndicator=(flags>>1)&7;
        const envelopeLen=[0,32,48,48,48,64,64,64][envelopeIndicator]||0;
        const headerLen=8+envelopeLen;       // 8 bytes fijos + envelope
        geo=parseWKB(u8,headerLen);
      }
    }catch(e){ /* skip */ }
    if(!geo)continue;
    const props={};
    colNames.slice(0,-1).forEach((c,i)=>props[c]=row[i]);
    feats.push({type:'Feature',properties:props,geometry:geo});
  }
  db.close();
  return {type:'FeatureCollection',features:feats};
}

/* Parser mínimo de WKB (Well-Known Binary) → GeoJSON.
   Soporta Point, LineString, Polygon, MultiPoint, MultiLineString,
   MultiPolygon y GeometryCollection, con variantes Z/M. */
function parseWKB(u8,offset){
  const dv=new DataView(u8.buffer,u8.byteOffset,u8.byteLength);
  const little=dv.getUint8(offset)===1;offset++;
  let type=dv.getUint32(offset,little);offset+=4;
  const hasZ=type>=1000&&type<3000;const hasM=type>=3000;
  if(type>=1000)type=type%1000;             // 1001 -> 1, 2001 -> 1, etc.
  if(type===1){                              // Point
    const coords=[];let n=hasZ||hasM?3:2;
    for(let i=0;i<n;i++){coords.push(dv.getFloat64(offset,little));offset+=8;}
    return {type:'Point',coordinates:coords.slice(0,2)};
  }
  if(type===2){                              // LineString
    const n=dv.getUint32(offset,little);offset+=4;const coords=[];
    for(let i=0;i<n;i++){const c=parsePoint(dv,offset,little);offset+=8*(hasZ||hasM?3:2);coords.push(c);}
    return {type:'LineString',coordinates:coords};
  }
  if(type===3){                              // Polygon
    const nRings=dv.getUint32(offset,little);offset+=4;const rings=[];
    for(let r=0;r<nRings;r++){
      const n=dv.getUint32(offset,little);offset+=4;const ring=[];
      for(let i=0;i<n;i++){const c=parsePoint(dv,offset,little);offset+=8*(hasZ||hasM?3:2);ring.push(c);}
      rings.push(ring);
    }
    return {type:'Polygon',coordinates:rings};
  }
  if(type===4){                              // MultiPoint
    const n=dv.getUint32(offset,little);offset+=4;const coords=[];
    for(let i=0;i<n;i++){const pt=parseWKB(u8,offset);offset+=wkbLen(dv,offset,little);coords.push(pt.coordinates);}
    return {type:'MultiPoint',coordinates:coords};
  }
  if(type===5){                              // MultiLineString
    const n=dv.getUint32(offset,little);offset+=4;const coords=[];
    for(let i=0;i<n;i++){const g=parseWKB(u8,offset);offset=wkbSkip(dv,offset,little);coords.push(g.coordinates);}
    return {type:'MultiLineString',coordinates:coords};
  }
  if(type===6){                              // MultiPolygon
    const n=dv.getUint32(offset,little);offset+=4;const coords=[];
    for(let i=0;i<n;i++){const g=parseWKB(u8,offset);offset=wkbSkip(dv,offset,little);coords.push(g.coordinates);}
    return {type:'MultiPolygon',coordinates:coords};
  }
  if(type===7){                              // GeometryCollection
    const n=dv.getUint32(offset,little);offset+=4;const geoms=[];
    for(let i=0;i<n;i++){const g=parseWKB(u8,offset);offset=wkbSkip(dv,offset,little);geoms.push(g);}
    return {type:'GeometryCollection',geometries:geoms};
  }
  throw new Error('Tipo WKB no soportado: '+type);
}
function parsePoint(dv,offset,little){
  return [dv.getFloat64(offset,little),dv.getFloat64(offset+8,little)];
}
function wkbSkip(dv,offset,little){
  // Devuelve offset después de saltar una geometría WKB completa
  const start=offset;
  const littleWKB=dv.getUint8(offset)===1;offset++;
  let type=dv.getUint32(offset,littleWKB);offset+=4;
  const hasZ=type>=1000&&type<3000;const hasM=type>=3000;
  if(type>=1000)type=type%1000;
  const dim=(hasZ||hasM)?3:2;
  const pt=8*dim;
  if(type===1){offset+=pt;}
  else if(type===2||type===3){
    const n=dv.getUint32(offset,littleWKB);offset+=4;
    if(type===2){offset+=n*pt;}
    else{for(let i=0;i<n;i++){const rn=dv.getUint32(offset,littleWKB);offset+=4+rn*pt;}}
  }
  else if(type>=4&&type<=7){
    const n=dv.getUint32(offset,littleWKB);offset+=4;
    for(let i=0;i<n;i++){offset=wkbSkip(dv,offset,littleWKB);}
  }
  return offset;
}
function wkbLen(dv,offset,little){return wkbSkip(dv,offset,little)-offset;}
function loadScript(url,globalName){
  return new Promise((res,rej)=>{
    if(window[globalName])return res(window[globalName]);
    const s=document.createElement('script');s.src=url;s.async=true;
    s.onload=()=>res(window[globalName]);
    s.onerror=()=>rej(new Error(`No se pudo cargar ${url}. Verifica conexión a internet.`));
    document.head.appendChild(s);
  });
}

function turfIntersectSafe(a,b){
  try{ return turf.intersect(turf.featureCollection([a,b])); }
  catch(_e7){
    try{ return turf.intersect(a,b); }catch(_e6){ return null; }
  }
}
function featureAreaSafe(f){
  try{ return turf.area(f)||0; }catch(_){ return 0; }
}
function bboxOverlap(a,b){
  try{
    const ba=turf.bbox(a), bb=turf.bbox(b);
    return !(ba[2]<bb[0]||ba[0]>bb[2]||ba[3]<bb[1]||ba[1]>bb[3]);
  }catch(_){ return true; }
}
/* Longitud (km) y tramos de una línea que quedan DENTRO de un polígono.
   Corta la línea con el perímetro del polígono y conserva los tramos cuyo
   punto medio cae dentro. Devuelve {len, segs}. */
function lineInsideSegments(lineFt,polyFt){
  const out={len:0,segs:[]};
  try{
    let boundary=null;
    try{ boundary=turf.polygonToLine(polyFt); }catch(_){ boundary=null; }
    let pieces=null;
    if(boundary){ try{ pieces=turf.lineSplit(lineFt,boundary); }catch(_){ pieces=null; } }
    const parts=(pieces&&pieces.type==='FeatureCollection')?pieces.features:[lineFt];
    for(const pc of parts){
      if(!pc||!pc.geometry)continue;
      let L=0,mid=null;
      try{ L=turf.length(pc); mid=turf.along(pc,L/2); }catch(_){ continue; }
      if(L<=0||!mid)continue;
      let inside=false;
      try{ inside=turf.booleanPointInPolygon(mid,polyFt); }catch(_){ inside=false; }
      if(inside){ out.len+=L; out.segs.push(pc); }
    }
  }catch(_){}
  return out;
}
function analyzeUploaded(geo,fileName,opts){
  opts=opts||{};
  clearUploadedLayer();
  const allLatOk=geo.features.every(f=>coordOk(f.geometry));
  if(!allLatOk){
    openUploadModal(`<div style="padding:14px;color:#D32F2F"><b>Coordenadas fuera de rango.</b><br>
      Las geometrías del archivo no están en WGS84 (lat/lon). Reproyecta el archivo a <b>EPSG:4326</b> antes de subirlo.</div>
      <div class="upload-actions"><button type="button" class="btn primary" id="um-reanalyze">Subir otro archivo</button></div>`,'Coordenadas inválidas');
    return;
  }

  uploadedLayer=L.geoJSON(geo,{
    style:{color:'#DD6B20',weight:2.4,fillColor:'#DD6B20',fillOpacity:.2,dashArray:'2 0'},
    pointToLayer:(f,ll)=>L.circleMarker(ll,{radius:7,color:'#DD6B20',weight:2,fillColor:'#F4A300',fillOpacity:.8}),
    onEachFeature:(f,lyr)=>{
      lyr.on('click',()=>reopenAnalysis());
      lyr.on('mouseover',()=>{ map.getContainer().style.cursor='pointer'; try{lyr.setStyle({weight:3.5,fillOpacity:.32});}catch(_){} });
      lyr.on('mouseout',()=>{ map.getContainer().style.cursor=''; try{lyr.setStyle({weight:2.4,fillOpacity:.2});}catch(_){} });
      lyr.bindTooltip('Clic para ver el análisis',{sticky:true,direction:'top',className:'measure-tip'});
    }
  }).addTo(map);
  try{ map.fitBounds(uploadedLayer.getBounds(),{padding:isMobile()?[28,48]:[40,40],maxZoom:15}); }catch(_){}

  const fcs=geo.features.filter(f=>f.geometry&&(f.geometry.type==='Polygon'||f.geometry.type==='MultiPolygon'));
  const points=geo.features.filter(f=>f.geometry&&(f.geometry.type==='Point'||f.geometry.type==='MultiPoint'));
  const lines=geo.features.filter(f=>f.geometry&&(f.geometry.type==='LineString'||f.geometry.type==='MultiLineString'));

  // Puntos: conteo de ANP que contienen el punto
  const pointHits=[];
  points.forEach((pt,i)=>{
    const hits=[];
    for(const anpFt of F){
      try{
        if(turf.booleanPointInPolygon(pt,anpFt)) hits.push(anpFt.properties);
      }catch(_){}
    }
    pointHits.push({pt,hits,idx:i+1});
  });

  if(fcs.length===0 && pointHits.length===0 && lines.length===0){
    openUploadModal(`<div style="margin-bottom:10px;font-size:12px;color:var(--ink2)">
      <b style="color:var(--ink)">${escapeHTML(fileName)}</b> · ${geo.features.length} elemento(s) ·
      ${fcs.length} polígono(s), ${lines.length} línea(s), ${points.length} punto(s).
    </div>
    <div style="padding:12px;background:var(--panel2);border-radius:8px;font-size:11.5px;color:var(--ink2)">
      No hay geometrías analizables. Usa un polígono (recomendado), una línea o un punto.</div>
    <div class="upload-actions">
      <button type="button" class="btn" id="um-focus">Ver capa en mapa</button>
      <button type="button" class="btn primary" id="um-reanalyze">Subir otro archivo</button>
    </div>`,`Archivo cargado — ${escapeHTML(fileName)}`);
    return;
  }

  const anpFeatures=F;
  let totalAreaM2=0, totalInterM2=0;
  const summaries=[];
  const hitGeoms=[];
  const interPieces=[];   // {anp, val:m²} para los desgloses

  fcs.forEach((feat)=>{
    let uploadArea=featureAreaSafe(feat);
    totalAreaM2+=uploadArea;
    const intersects=[];
    for(const anpFt of anpFeatures){
      try{
        const anpGeom=anpFt.geometry;
        if(!anpGeom) continue;
        if(!bboxOverlap(feat,anpFt)) continue;
        const parts=anpGeom.type==='MultiPolygon'
          ? anpGeom.coordinates.map(c=>({type:'Polygon',coordinates:c}))
          : [anpGeom];
        let interArea=0;
        const interParts=[];
        for(const part of parts){
          const inter=turfIntersectSafe(feat,turf.feature(part,{}));
          const feats=inter?(inter.type==='FeatureCollection'?inter.features:(inter.geometry?[inter]:[])):[];
          feats.forEach(ff=>{
            const a=featureAreaSafe(ff);
            if(a>0.0001){ interArea+=a; interParts.push(ff); }
          });
        }
        if(interArea>0.0001){
          intersects.push({anp:anpFt.properties,interArea,interParts});
          interPieces.push({anp:anpFt.properties,val:interArea});
          totalInterM2+=interArea;
          interParts.forEach(p=>hitGeoms.push(p));
        }
      }catch(e){}
    }
    // dedupe por esquema + orden de gobierno: si un esquema contiene polígonos
    // con administración mixta (estatal y municipal) se reporta cada administración,
    // de modo que las estadísticas aparezcan para ambos casos
    const byName={};
    intersects.forEach(it=>{
      const k=(it.anp.NOM_ANP||'')+'│'+(it.anp.ADMIN||'');
      if(!byName[k]) byName[k]=it;
      else byName[k].interArea+=it.interArea;
    });
    summaries.push({feat,uploadArea,intersects:Object.values(byName).sort((a,b)=>b.interArea-a.interArea)});
  });

  // Líneas: longitud total y longitud dentro de cada ANP
  let totalLineLen=0, totalLineInside=0;
  const lineCrossings=[];
  const linePieces=[];   // {anp, val:metros} para los desgloses
  lines.forEach((ln,i)=>{
    let totalLen=0; try{ totalLen=turf.length(ln); }catch(_){ totalLen=0; }
    totalLineLen+=totalLen;
    const crosses=[];
    for(const anpFt of anpFeatures){
      try{
        const anpGeom=anpFt.geometry; if(!anpGeom)continue;
        if(!bboxOverlap(ln,anpFt))continue;
        const parts=anpGeom.type==='MultiPolygon'
          ? anpGeom.coordinates.map(c=>({type:'Polygon',coordinates:c}))
          : [anpGeom];
        let len=0; const segs=[];
        for(const part of parts){
          const r=lineInsideSegments(ln,turf.feature(part,{}));
          len+=r.len; r.segs.forEach(s=>segs.push(s));
        }
        if(len>0.001){
          crosses.push({anp:anpFt.properties,lenKm:len,segs});
          linePieces.push({anp:anpFt.properties,val:len*1000});
          totalLineInside+=len;
          segs.forEach(s=>hitGeoms.push(s));
        }
      }catch(_){}
    }
    const byName={};
    crosses.forEach(c=>{ const k=(c.anp.NOM_ANP||'')+'│'+(c.anp.ADMIN||'');
      if(!byName[k])byName[k]=c; else {byName[k].lenKm+=c.lenKm; byName[k].segs=byName[k].segs.concat(c.segs);} });
    lineCrossings.push({ln,totalLen,crosses:Object.values(byName).sort((a,b)=>b.lenKm-a.lenKm),idx:i+1});
  });

  // Capa de intersecciones (verde): polígonos de solape y tramos de línea dentro de ANP
  if(hitGeoms.length){
    try{
      uploadedHitLayer=L.geoJSON({type:'FeatureCollection',features:hitGeoms},{
        interactive:false,
        style:(f)=>{
          const gt=f&&f.geometry?f.geometry.type:'';
          return (gt==='LineString'||gt==='MultiLineString')
            ? {color:'#1E6F5C',weight:3.5,opacity:.95}
            : {color:'#145244',weight:1.5,fillColor:'#1E6F5C',fillOpacity:.45};
        }
      }).addTo(map);
    }catch(_){}
  }

  const anpNames=new Set();
  summaries.forEach(s=>s.intersects.forEach(it=>anpNames.add(it.anp.NOM_ANP)));
  lineCrossings.forEach(lc=>lc.crosses.forEach(c=>anpNames.add(c.anp.NOM_ANP)));
  pointHits.forEach(ph=>ph.hits.forEach(h=>anpNames.add(h.NOM_ANP)));
  const anpCount=anpNames.size;
  const pctGlobal=totalAreaM2>0?(100*totalInterM2/totalAreaM2):0;
  const pctLine=totalLineLen>0?(100*totalLineInside/totalLineLen):0;
  const hasPolys=fcs.length>0, hasLines=lines.length>0, hasPoints=pointHits.length>0;
  const both=hasPolys&&hasLines;

  const cards=[];
  cards.push({k:'Fuente',v:fileName,accent:true,small:true});
  cards.push({k:'Elementos',v:geo.features.length});
  if(hasPolys){
    cards.push({k:'Polígonos',v:fcs.length});
    cards.push({k:'Superficie',v:fmtArea(totalAreaM2)});
    cards.push({k:'En ANP'+(both?' (sup.)':''),v:fmtArea(totalInterM2)});
    cards.push({k:'% en ANP'+(both?' (sup.)':''),v:pctGlobal.toFixed(1)+'%'});
  }
  if(hasLines){
    cards.push({k:'Líneas',v:lines.length});
    cards.push({k:'Longitud',v:fmtDist(totalLineLen*1000)});
    cards.push({k:'En ANP'+(both?' (long.)':''),v:fmtDist(totalLineInside*1000)});
    cards.push({k:'% en ANP'+(both?' (long.)':''),v:pctLine.toFixed(1)+'%'});
  }
  if(hasPoints){ cards.push({k:'Puntos',v:points.length}); }
  cards.push({k:'ANP tocadas',v:anpCount});
  let html=`<div class="upload-summary">`+cards.map(c=>
    `<div class="us-card${c.accent?' accent':''}"><div class="k">${c.k}</div>`+
    `<div class="v"${c.small?' style="font-size:12px;word-break:break-word"':''}>${c.v}</div></div>`).join('')+`</div>`;

  html+=`<div class="upload-actions">
    <button type="button" class="btn primary" id="um-focus">Ver en mapa</button>
    <button type="button" class="btn" id="um-clear">Quitar capa</button>
    ${opts.fromDrawing
      ? `<button type="button" class="btn" id="um-redraw">Redibujar</button>`
      : `<button type="button" class="btn" id="um-reanalyze">Subir otro</button>`}
  </div>`;

  lastBreakdownData={
    area:{pieces:interPieces,total:totalInterM2},
    line:{pieces:linePieces,total:totalLineInside*1000}
  };
  if(interPieces.length){
    html+=`<div class="bk-heading">Desglose de la superficie dentro de ANP</div>`;
    html+=anpSelectorHtml(interPieces,'um-anp-sel-area');
    html+=`<div id="um-bk-area">`+renderBreakdowns(interPieces,totalInterM2,fmtArea)+`</div>`;
  }
  if(linePieces.length){
    html+=`<div class="bk-heading">Desglose de la longitud dentro de ANP</div>`;
    html+=anpSelectorHtml(linePieces,'um-anp-sel-line');
    html+=`<div id="um-bk-line">`+renderBreakdowns(linePieces,totalLineInside*1000,fmtDist)+`</div>`;
  }

  summaries.forEach((s,idx)=>{ html+=renderIntersectionResult(s,idx+1); });
  lineCrossings.forEach(lc=>{ html+=renderLineResult(lc); });

  if(pointHits.length){
    html+=`<div class="anp-result"><div class="ar-hd"><span>Puntos (${pointHits.length})</span></div>`;
    pointHits.forEach(ph=>{
      if(!ph.hits.length){
        html+=`<div class="anp-hit"><div><div class="ah-name">Punto ${ph.idx}</div><div class="ah-meta">Fuera de ANP</div></div></div>`;
      }else{
        ph.hits.forEach(p=>{
          html+=`<div class="anp-hit" data-zoom-anp="${encodeURIComponent(p.NOM_ANP)}">
            <div><div class="ah-name">Punto ${ph.idx} · ${escapeHTML(p.NOM_ANP)}</div>
            <div class="ah-meta">${escapeHTML(p.ADMIN||'')} · ${escapeHTML(p.TIPO||'')}</div></div>
            <div class="ah-val">Dentro</div></div>`;
        });
      }
    });
    html+=`</div>`;
  }

  const anyHit=summaries.some(s=>s.intersects.length)||lineCrossings.some(lc=>lc.crosses.length)||pointHits.some(ph=>ph.hits.length);
  if(!anyHit && (summaries.length||lineCrossings.length||pointHits.length)){
    html+=`<div style="padding:12px;background:var(--panel2);border-radius:8px;font-size:11.5px;color:var(--ink2);margin-top:8px">
      Ninguna de las geometrías intersecta un Área Natural Protegida registrada en este atlas.</div>`;
  }

  let titleTxt;
  if(anpCount===0) titleTxt='Análisis — sin intersección con ANP';
  else if(hasPolys) titleTxt=`Análisis — ${anpCount} ANP · ${pctGlobal.toFixed(1)}% de la superficie en ANP`;
  else if(hasLines) titleTxt=`Análisis — ${anpCount} ANP · ${pctLine.toFixed(1)}% de la longitud en ANP`;
  else titleTxt=`Análisis — ${anpCount} ANP`;
  lastAnalysis={title:titleTxt, html, fromDrawing:!!opts.fromDrawing, mode:opts.mode||null};
  openUploadModal(html,titleTxt);
}
function renderIntersectionResult(s,idx){
  const pctTotal=s.uploadArea>0?(100*s.intersects.reduce((a,b)=>a+b.interArea,0)/s.uploadArea):0;
  const name=(s.feat.properties&&(s.feat.properties.name||s.feat.properties.NOM_ANP||s.feat.properties.nombre))||`Polígono ${idx}`;
  let html=`<div class="anp-result">
    <div class="ar-hd"><span>${escapeHTML(name)} · ${fmtArea(s.uploadArea)}</span>
      <span class="ar-tag" style="background:${pctTotal>0?'#1E6F5C':'#64748B'}">${pctTotal.toFixed(1)}% en ANP</span></div>`;
  if(s.intersects.length===0){
    html+=`<div class="ar-rows" style="grid-template-columns:1fr"><div class="v" style="color:var(--ink2);font-family:inherit;font-size:11px">No intersecta ninguna ANP.</div></div>`;
  }else{
    s.intersects.forEach(it=>{
      const p=it.anp;
      const admCol=ADMIN_COL[p.ADMIN]||'#64748B';
      const pct=s.uploadArea>0?(100*it.interArea/s.uploadArea):0;
      html+=`<div class="anp-hit" data-zoom-anp="${encodeURIComponent(p.NOM_ANP)}" title="Ver ANP en el mapa">
        <div>
          <div class="ah-name">${escapeHTML(p.NOM_ANP)}</div>
          <div class="ah-meta"><span style="display:inline-block;padding:1px 6px;border-radius:4px;background:${admCol};color:#fff;font-size:9.5px;margin-right:4px">${escapeHTML(p.ADMIN||'—')}</span>
            ${escapeHTML(p.TIPO||'—')} · ${escapeHTML(p.MUNICIPIO||'—')}</div>
        </div>
        <div class="ah-val">${fmtArea(it.interArea)}<br><span style="font-weight:500;opacity:.8">${pct.toFixed(1)}%</span></div>
      </div>`;
    });
  }
  html+=`</div>`;
  return html;
}
function renderLineResult(lc){
  const insideKm=lc.crosses.reduce((a,c)=>a+c.lenKm,0);
  const pct=lc.totalLen>0?(100*insideKm/lc.totalLen):0;
  const name=(lc.ln.properties&&(lc.ln.properties.name||lc.ln.properties.NOM_ANP||lc.ln.properties.nombre))||`Línea ${lc.idx}`;
  let html=`<div class="anp-result">
    <div class="ar-hd"><span>${escapeHTML(name)} · ${fmtDist(lc.totalLen*1000)}</span>
      <span class="ar-tag" style="background:${pct>0?'#1E6F5C':'#64748B'}">${pct.toFixed(1)}% en ANP</span></div>`;
  if(!lc.crosses.length){
    html+=`<div class="ar-rows" style="grid-template-columns:1fr"><div class="v" style="color:var(--ink2);font-family:inherit;font-size:11px">No cruza ninguna ANP.</div></div>`;
  }else{
    lc.crosses.forEach(c=>{
      const p=c.anp;
      const admCol=ADMIN_COL[p.ADMIN]||'#64748B';
      const pctc=lc.totalLen>0?(100*c.lenKm/lc.totalLen):0;
      html+=`<div class="anp-hit" data-zoom-anp="${encodeURIComponent(p.NOM_ANP)}" title="Ver ANP en el mapa">
        <div>
          <div class="ah-name">${escapeHTML(p.NOM_ANP)}</div>
          <div class="ah-meta"><span style="display:inline-block;padding:1px 6px;border-radius:4px;background:${admCol};color:#fff;font-size:9.5px;margin-right:4px">${escapeHTML(p.ADMIN||'—')}</span>
            ${escapeHTML(p.TIPO||'—')} · ${escapeHTML(p.MUNICIPIO||'—')}</div>
        </div>
        <div class="ah-val">${fmtDist(c.lenKm*1000)}<br><span style="font-weight:500;opacity:.8">${pctc.toFixed(1)}%</span></div>
      </div>`;
    });
  }
  html+=`</div>`;
  return html;
}
function renderSchemeBreakdown(pieces,total,fmt){
  const agg={};
  pieces.forEach(p=>{
    const name=(p.anp.NOM_ANP&&String(p.anp.NOM_ANP).trim())||'Sin asignar';
    const adm=(p.anp.ADMIN&&String(p.anp.ADMIN).trim())||'Sin asignar';
    const o=agg[name]||(agg[name]={total:0,byAdmin:{}});
    o.total+=p.val;
    o.byAdmin[adm]=(o.byAdmin[adm]||0)+p.val;
  });
  const entries=Object.entries(agg).sort((a,b)=>b[1].total-a[1].total);
  if(!entries.length)return '';
  const maxV=entries[0][1].total||1;
  const row=(label,val,color)=>{
    const w=Math.max(3,(val/maxV)*100);
    const pct=total>0?(100*val/total):0;
    const bar=color?` style="width:${w.toFixed(1)}%;background:${color}"`:` style="width:${w.toFixed(1)}%"`;
    return `<div class="bk-row"><span class="bk-label" title="${escapeXml(label)}">${escapeXml(label)}</span>`+
      `<span class="bk-bar"><i${bar}></i></span>`+
      `<span class="bk-val">${fmt(val)} · ${pct.toFixed(1)}%</span></div>`;
  };
  let rows='';
  entries.forEach(([name,o])=>{
    const adms=Object.keys(o.byAdmin);
    if(adms.length===1){ rows+=row(name,o.total,null); }
    else{
      /* esquema con administración mixta: una fila por orden de gobierno */
      adms.sort((a,b)=>o.byAdmin[b]-o.byAdmin[a]).forEach(adm=>{
        rows+=row(name+' · '+adm,o.byAdmin[adm],ADMIN_COL[adm]||null);
      });
    }
  });
  return `<div class="bk-card"><div class="bk-title">Por área de conservación</div>${rows}</div>`;
}
function renderBreakdowns(pieces,total,fmt){
  const dims=[
    ['Por municipio','MUNICIPIO'],
    ['Por región','REGION'],
    ['Por zona','ZONA'],
    ['Por subzona','SUBZONA'],
    ['Por nivel administrativo','ADMIN'],
    ['Por modalidad de conservación','TIPO'],
  ];
  let cards=renderSchemeBreakdown(pieces,total,fmt);
  dims.forEach(([title,key])=>{
    const agg={};
    pieces.forEach(p=>{
      let k=p.anp[key];
      if(k==null||String(k).trim()===''||String(k).trim().toLowerCase()==='n/a')k='Sin asignar';
      agg[k]=(agg[k]||0)+p.val;
    });
    const entries=Object.entries(agg).sort((a,b)=>b[1]-a[1]);
    if(!entries.length)return;
    const maxV=entries[0][1]||1;
    const rows=entries.map(([k,v])=>{
      const w=Math.max(3,(v/maxV)*100);
      const pct=total>0?(100*v/total):0;
      return `<div class="bk-row"><span class="bk-label" title="${k}">${k}</span>`+
        `<span class="bk-bar"><i style="width:${w.toFixed(1)}%"></i></span>`+
        `<span class="bk-val">${fmt(v)} · ${pct.toFixed(1)}%</span></div>`;
    }).join('');
    cards+=`<div class="bk-card"><div class="bk-title">${title}</div>${rows}</div>`;
  });
  if(!cards)return '';
  return `<div class="bk-grid">${cards}</div>`;
}
function anpSelectorHtml(pieces,selId){
  const names=[...new Set(pieces.map(p=>String((p.anp&&p.anp.NOM_ANP)||'').trim()).filter(Boolean))];
  if(names.length<2)return '';
  let chips=`<button type="button" class="anp-chip active" data-anp="">Todas</button>`;
  names.forEach(n=>{ chips+=`<button type="button" class="anp-chip" data-anp="${encodeURIComponent(n)}">${escapeXml(n)}</button>`; });
  return `<div class="anp-sel" id="${selId}">${chips}</div>`;
}
function wireAnpSelectors(){
  const setup=(selId,containerId,dataKey,fmt)=>{
    const sel=document.getElementById(selId);
    const container=document.getElementById(containerId);
    if(!sel||!container||!lastBreakdownData||!lastBreakdownData[dataKey])return;
    const pieces=lastBreakdownData[dataKey].pieces;
    sel.querySelectorAll('.anp-chip').forEach(chip=>{
      chip.onclick=()=>{
        sel.querySelectorAll('.anp-chip').forEach(c=>c.classList.remove('active'));
        chip.classList.add('active');
        const anpName=decodeURIComponent(chip.getAttribute('data-anp')||'');
        const filtered=anpName?pieces.filter(p=>String((p.anp&&p.anp.NOM_ANP)||'').trim()===anpName):pieces;
        const filteredTotal=filtered.reduce((a,p)=>a+p.val,0);
        container.innerHTML=renderBreakdowns(filtered,filteredTotal,fmt);
      };
    });
  };
  setup('um-anp-sel-area','um-bk-area','area',fmtArea);
  setup('um-anp-sel-line','um-bk-line','line',fmtDist);
}
function coordOk(g){
  if(!g||!g.coordinates)return true;   // sin geometría se omite silenciosamente
  let ok=true;
  const visit=(c)=>{
    if(Array.isArray(c[0]))c.forEach(visit);
    else{const lng=c[0],lat=c[1];if(typeof lng!=='number'||typeof lat!=='number'||Math.abs(lat)>90||Math.abs(lng)>180)ok=false;}
  };
  visit(g.coordinates);return ok;
}

/* ---------- init ---------- */
buildChips();
buildMulti('TIPO','tipo','f-tipo','c-tipo');
buildMulti('REGION','region','f-region','c-region');
buildMulti('JIMA','jima','f-jima','c-jima');
buildMulti('ZONA','zona','f-zona','c-zona');
buildMulti('SUBZONA','subzona','f-subzona','c-subzona');
buildMulti('MUNICIPIO','mun','f-mun','c-mun');
updRangeUI();
/* Local application integration: preserve legacy tools, enhance layout/documents. */
let activeContext='ADMIN',selectedProperties=null,atlasMetric='sup',mapView='general';
const GENERAL_GEO=await requestJSON('/api/areas/general');
const legacyFiltered=filtered;filtered=function(){const rows=legacyFiltered();return isolatedAreaId?rows.filter(f=>f.properties.area_id===isolatedAreaId):rows};
const contextNames={ADMIN:'Nivel administrativo',TIPO:'Tipo',REGION:'Región',ZONA:'Zona de manejo',SUBZONA:'Subzona',MUNICIPIO:'Municipio',JIMA:'JIMA'};
const documentSession=await requestJSON('/api/admin/session').catch(()=>({authenticated:false}));
const documentEndpoint=documentSession.authenticated?'/api/admin/documents':'/api/documents';
if(documentSession.authenticated){document.querySelector('.library-note').textContent='Vista administrativa: incluye instrumentos internos pendientes de revisión. Los enlaces Drive pueden requerir tu cuenta institucional. La consulta pública muestra únicamente documentos públicos verificados.';const badge=document.createElement('span');badge.className='scope-label';badge.textContent='Sesión administrativa · repositorio institucional';document.querySelector('.atlas-query').append(badge);}
const stateKeys={ADMIN:'admin',TIPO:'tipo',REGION:'region',ZONA:'zona',SUBZONA:'subzona',MUNICIPIO:'mun',JIMA:'jima'};
document.getElementById('kpis').dataset.expanded='false';
const summaryNote=document.createElement('p');summaryNote.id='summary-note';summaryNote.className='scope-note';summaryNote.hidden=true;summaryNote.textContent='La cobertura estatal cuenta una sola vez cada superficie bajo esquema de conservación en Jalisco. La suma de los registros filtrados puede contar zonas superpuestas más de una vez. *El nivel de cada área se determina por mayoría de registros.';document.querySelector('.atlas-overview').append(summaryNote);
document.getElementById('summary-toggle').onclick=()=>{const row=document.getElementById('kpis'),open=row.dataset.expanded!=='true';row.dataset.expanded=String(open);summaryNote.hidden=!open;document.getElementById('summary-toggle').setAttribute('aria-expanded',String(open));setTimeout(refreshMapSize,30);};
document.getElementById('close-filters').onclick=()=>setDrawer(false);
document.addEventListener('keydown',e=>{if(e.key==='Escape')setDrawer(false)});
let queryTimer;
document.getElementById('quick-query').oninput=e=>{clearTimeout(queryTimer);queryTimer=setTimeout(()=>{state.q=e.target.value;document.getElementById('q').value=state.q;tPage=0;apply();},160)};
document.getElementById('quick-reset').onclick=()=>{document.getElementById('quick-query').value='';document.getElementById('reset').click()};
const statusEl=document.getElementById('data-status');
const sourceName=CATALOG.version?.filename||STATS.fuente||'Capa versionada';
statusEl.innerHTML='<span><b>Jalisco · áreas de conservación</b></span><span>Selecciona un área para explorar su zonificación y consultar su ficha.</span>';
document.getElementById('footsrc').textContent='SEMADET · Dirección de Áreas Naturales Protegidas y Especies Prioritarias';
document.querySelectorAll('.app footer span').forEach(el=>{if(el.textContent.includes('Proyección original'))el.textContent='Cartografía e información para consulta pública.'});
const mapModes=document.createElement('section');mapModes.className='area-map-modes';mapModes.setAttribute('aria-label','Nivel de detalle del mapa');mapModes.innerHTML='<div><b>Vista del mapa</b><span id="area-view-caption">Contornos generales de las ANP</span></div><nav><button data-map-view="general" aria-pressed="true">General</button><button data-map-view="zoning" disabled aria-pressed="false">Zonificación</button><button data-map-view="subzones" disabled aria-pressed="false">Subzonificación</button><button id="all-areas">Ver todas las ANP</button></nav>';document.querySelector('.atlas-query').after(mapModes);
const analysis = document.querySelector('.analysis-dock');
const analysisToggle = document.createElement('button');
analysisToggle.type='button';
analysisToggle.id='toggle-analysis';
analysisToggle.textContent='Gráficas y lectura del territorio';
analysis.id='analysis-panel';
analysisToggle.setAttribute('aria-controls',analysis.id);
analysisToggle.setAttribute('aria-expanded','true');
analysisToggle.onclick=()=>{
  analysis.hidden=!analysis.hidden;
  analysisToggle.setAttribute('aria-expanded',String(!analysis.hidden));
};
analysis.before(analysisToggle);
function refreshMapModes(){document.getElementById('quick-reset').hidden=!!isolatedAreaId;const banner=document.getElementById('isolation-banner');const name=isolatedAreaId?F.find(f=>f.properties.area_id===isolatedAreaId)?.properties.NOM_ANP:null;if(banner){banner.hidden=!isolatedAreaId;document.getElementById('isolation-label').textContent=name?'ANP aislada: '+name:'';}document.getElementById('all-areas').textContent=isolatedAreaId?'Ver todas las ANP ('+CATALOG.areas.length+')':'Ver todas las ANP';mapModes.querySelectorAll('[data-map-view]').forEach(b=>{b.disabled=false;b.setAttribute('aria-pressed',String(b.dataset.mapView===mapView))});document.getElementById('area-view-caption').textContent=(mapView==='general'?'Contornos generales':mapView==='zoning'?'Zonificación':'Subzonificación')+' · '+(name||'Todas las ANP que coinciden con los filtros');}
function changeMapView(view,isolateFromSheet=false){map.closePopup();if(isolateFromSheet&&selectedProperties)isolateSelection(true);mapView=view;activeContext=view==='general'?'ADMIN':view==='zoning'?'ZONA':'SUBZONA';colorBy=activeContext;zonaLevel=view==='subzones'?'SUBZONA':'ZONA';document.getElementById('color-select').value=colorBy;document.querySelectorAll('.analysis-tabs button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.context===activeContext)));drawMap(filtered());refreshMapModes();updateLegend();renderCompactChart();if(selectedProperties)renderSelection(selectedProperties);}
mapModes.querySelectorAll('[data-map-view]').forEach(b=>b.onclick=()=>changeMapView(b.dataset.mapView));
const originalFilterReset=document.getElementById('reset').onclick;
function clearCriteria() {
  clearTimeout(queryTimer);
  originalFilterReset();
  setDrawer(false);
  if (isolatedAreaId) document.getElementById('zoomres').click();
  else map.fitBounds(munLayer.getBounds(),{padding:[30,30]});
  if(location.hash.startsWith('#vista='))history.replaceState(null,'',location.pathname);
}
function restoreAtlas(){if(location.hash.startsWith('#vista='))history.replaceState(null,'',location.pathname);clearTimeout(queryTimer);isolatedAreaId=null;mapView='general';activeContext='ADMIN';colorBy='ADMIN';zonaLevel='ZONA';tPage=0;document.getElementById('color-select').value='ADMIN';document.querySelectorAll('.analysis-tabs button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.context==='ADMIN')));closePicker();map.closePopup();clearTerritoryTip();originalFilterReset();updateLegend();refreshMapModes();setDrawer(false);requestAnimationFrame(()=>{refreshMapSize();map.fitBounds(munLayer.getBounds(),{padding:[32,32]});});}
document.getElementById('all-areas').onclick=restoreAtlas;
document.getElementById('reset').onclick=clearCriteria;document.getElementById('reset').textContent='Limpiar filtros';
document.getElementById('quick-reset').onclick=clearCriteria;
const isolationBanner=document.createElement('div');isolationBanner.id='isolation-banner';isolationBanner.className='isolation-banner';isolationBanner.hidden=true;isolationBanner.innerHTML='<span id="isolation-label"></span><button type="button" id="exit-isolation">Salir del aislamiento</button>';mapModes.append(isolationBanner);document.getElementById('exit-isolation').onclick=restoreAtlas;
const metricRow=document.createElement('div');metricRow.className='analysis-metric-row';metricRow.innerHTML='<span>Porcentaje del total filtrado</span><label>Métrica <select id="analysis-metric"><option value="sup">Hectáreas</option><option value="cnt">Polígonos</option></select></label>';document.querySelector('.analysis-tabs').after(metricRow);
document.querySelectorAll('.charts>.card').forEach(card=>{const wrap=document.createElement('div');wrap.className='atlas-compact-chart';wrap.innerHTML='<div class="atlas-bars"></div><div class="atlas-bars-note"><span>Incluye «Sin asignar» en el total.</span><span class="atlas-chart-unit"></span></div>';card.querySelector('.bd').prepend(wrap)});
function orderedRows(feats,key,metric) {
  const rows = agg(feats,key,metric);
  if(key==='MUNICIPIO') rows.sort((a,b)=> Number(a[0]==='Sin asignar') - Number(b[0]==='Sin asignar'));
  return rows;
}
function renderCompactChart(){
 const feats=filtered(),key=activeContext==='ZONA'?zonaLevel:activeContext,rows=orderedRows(feats,key,atlasMetric),total=rows.reduce((sum,r)=>sum+r[1],0),max=Math.max(1,...rows.map(r=>r[1]));
 document.querySelectorAll('.charts>.card').forEach(c=>c.classList.toggle('context-active',c.dataset.context===activeContext||activeContext==='SUBZONA'&&c.dataset.context==='ZONA'));
 const card=document.querySelector(`.charts>.card[data-context="${['MUNICIPIO','JIMA'].includes(activeContext)?'REGION':activeContext==='SUBZONA'?'ZONA':activeContext}"]`);
 if(['MUNICIPIO','JIMA'].includes(activeContext))card.classList.add('context-active');
 const heading=card.querySelector('h2');
 const categoryCount = Math.min(rows.length,5)+' de '+rows.length+' categorías';
 if(heading)heading.textContent=(key==='MUNICIPIO'?'Municipios':contextNames[key])+' · '+categoryCount;
 const missing = rows.find(row=>row[0]==='Sin asignar');
 const note = card.querySelector('.atlas-bars-note span');
 note.textContent = key==='MUNICIPIO' && missing ? (rows.length-1)+' municipios identificados. La categoría «Sin asignar» se incluye en el total y se muestra al final de la lista completa.' : missing ? 'Los porcentajes incluyen «Sin asignar» en el total.' : '';
 const wrap=card?.querySelector('.atlas-bars');if(!wrap)return;
 wrap.innerHTML=rows.slice(0,5).map(([label,value])=>{const percent=total?100*value/total:0,c=(COLORS[key]&&COLORS[key][label])||'#277B6F';return `<button type="button" class="atlas-bar" data-value="${escapeHTML(label)}" aria-pressed="${state[stateKeys[key]]?.has(label)||false}" title="${escapeHTML(label)}: ${fmtHa(value)} ${atlasMetric==='sup'?'ha':'polígonos'} · ${percentage(value,total)}"><span class="atlas-bar-label">${escapeHTML(label)}</span><span class="atlas-bar-number">${fmtHa(value)} <small>· ${percentage(value,total)}</small></span><span class="atlas-bar-track"><span class="atlas-bar-fill" style="width:${value/max*100}%;background:${c}"></span></span></button>`}).join('')||'<p class="scope-note">No hay registros con los filtros actuales.</p>';
 wrap.querySelectorAll('button').forEach(b=>b.onclick=()=>{const sk=stateKeys[key],label=b.dataset.value;if(state[sk].has(label))state[sk].delete(label);else state[sk].add(label);document.querySelectorAll('#f-'+sk+' input').forEach(cb=>cb.checked=state[sk].has(cb.value));document.querySelectorAll('#f-admin button').forEach(cb=>cb.setAttribute('aria-pressed',String(state.admin.has(cb.dataset.val))));apply()});
 card.querySelector('.atlas-chart-unit').textContent=`${contextNames[key]} · ${Math.min(rows.length,5)} de ${rows.length} categorías`;
}
function setContext(key){map.closePopup();activeContext=key;colorBy=key;mapView=key==='ZONA'?'zoning':key==='SUBZONA'?'subzones':'general';zonaLevel=key==='SUBZONA'?'SUBZONA':'ZONA';refreshMapModes();document.getElementById('color-select').value=key;document.querySelectorAll('.analysis-tabs button').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.context===key)));updateLegend();drawMap(filtered());renderCompactChart();if(selectedProperties)renderSelection(selectedProperties);}
document.querySelectorAll('.analysis-tabs button').forEach(b=>b.onclick=()=>setContext(b.dataset.context));
document.getElementById('color-select').onchange=e=>setContext(e.target.value);
document.getElementById('analysis-metric').onchange=e=>{atlasMetric=e.target.value;adminMetric=atlasMetric;zonaMetric=atlasMetric;updateCharts(filtered());renderCompactChart()};
function containFocus(event, panel) {
  if (event.key !== 'Tab') return;
  const nodes = [...panel.querySelectorAll('button,input,select,a[href],[tabindex="0"]')]
    .filter(node => !node.disabled && node.tabIndex >= 0 && node.getClientRects().length);
  const first = nodes[0], last = nodes.at(-1);
  if (!first) return;
  if (!panel.contains(document.activeElement) || document.activeElement === (event.shiftKey ? first : last)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}
document.addEventListener('keydown', e => {
  if (document.querySelector('dialog[open]')) return;
  if (cmEl.classList.contains('open')) containFocus(e, cmEl);
  else if (filtersCol.classList.contains('open')) containFocus(e, filtersCol);
});
const findResults = document.getElementById('find-results');
function showResults() {
  clearTimeout(queryTimer);
  state.q = document.getElementById('quick-query').value;
  tPage = 0;
  apply();
  if (filtered().length) {
    document.getElementById('zoomres').click();
    map.getContainer().scrollIntoView({block:'nearest'});
  } else showToast('No hay áreas que coincidan con la búsqueda.');
}
findResults.onclick = showResults;
document.getElementById('quick-query').addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.isComposing) showResults();
});

function shareURL() {
  const url = new URL(location.pathname, location.origin);
  const params = new URLSearchParams({vista: activeContext, metrica: atlasMetric});
  if (isolatedAreaId) params.set('area', isolatedAreaId);
  if (state.q) params.set('q', state.q);
  for (const {state:key} of FILTER_DEFS) {
    for (const value of state[key]) params.append(key, value);
  }
  params.set('rango', [smin.value,smax.value].join(','));
  url.hash = params.toString();
  return url.href;
}
function restoreLink() {
  const params = new URLSearchParams(location.hash.slice(1));
  const requested = params.get('vista');
  if (!Object.hasOwn(contextNames, requested)) return false;
  const area = P.find(p => p.area_id === params.get('area'));
  if (area) {
    selectedProperties = area;
    isolatedAreaId = area.area_id;
  }
  for (const {state:key, prop} of FILTER_DEFS) {
    const allowed = new Set(P.map(p => p[prop]));
    for (const value of params.getAll(key)) if (allowed.has(value)) state[key].add(value);
  }
  const [lo,hi] = (params.get('rango') || '').split(',').map(Number);
  if (Number.isInteger(lo) && Number.isInteger(hi) && lo >= 0 && lo <= hi && hi <= 100) {
    smin.value = lo;
    smax.value = hi;
  }
  state.q = params.get('q') || '';
  atlasMetric = params.get('metrica') === 'cnt' ? 'cnt' : 'sup';
  adminMetric = zonaMetric = atlasMetric;
  document.getElementById('analysis-metric').value = atlasMetric;
  rangeChange();
  setContext(requested);
  document.getElementById('zoomres').click();
  return true;
}
function syncFilters() {
  FILTER_DEFS.forEach(def => syncMulti(def.state));
  document.querySelectorAll('#f-admin .chip').forEach(b => b.setAttribute('aria-pressed', String(state.admin.has(b.dataset.val))));
  findResults.hidden = !state.q.trim() || !!isolatedAreaId;
}
function officialDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}(?: 00:00:00)?$/.test(value)) return value;
  const [year,month,day] = value.slice(0,10).split('-').map(Number);
  const date = new Date(year,month-1,day);
  return date.getMonth() === month-1 ? date.toLocaleDateString('es-MX',{dateStyle:'long'}) : value;
}
function percentage(value,total) {
  const pc = total ? value / total * 100 : 0;
  return pc > 0 && pc < .05 ? '&lt;0.1%' : pc.toFixed(1) + '%';
}
expandChart = function() {
  const rows = orderedRows(filtered(),activeContext,atlasMetric);
  const total = rows.reduce((s,r) => s+r[1],0);
  const max = Math.max(1,...rows.map(r => r[1]));
  const metric = atlasMetric === 'sup' ? 'Hectáreas' : 'Polígonos';
  cmTitle.textContent = contextNames[activeContext]+' · '+rows.length+' categorías';
  const body = cmEl.querySelector('.cm-body');
  body.tabIndex = 0;
  body.innerHTML = '<table class="analysis-table"><thead><tr><th scope="col">Categoría</th><th scope="col">'+metric+'</th><th scope="col">%</th></tr></thead><tbody>'+
    rows.map(([label,value]) => {
      const bar = document.createElement('span');
      bar.className = 'category-bar';
      bar.style.backgroundColor = COLORS[activeContext][label] || '#66717A';
      bar.style.width = (value/max*100)+'%';
      return '<tr><th scope="row">'+escapeHTML(label)+bar.outerHTML+'</th><td>'+value.toLocaleString('es-MX',{maximumFractionDigits:2})+'</td><td>'+percentage(value,total)+'</td></tr>';
    }).join('')+'</tbody></table>';
  cmEl.returnFocus = document.activeElement;
  cmEl.classList.add('open');
  cmEl.setAttribute('aria-hidden','false');
  document.body.style.overflow='hidden';
  body.scrollTop=0;
  cmClose.focus();
};
function symbolFor(label) {
  const defined = SYMBOLS[colorBy]?.[label];
  if (Array.isArray(defined)) return defined;
  const color = COLORS[colorBy]?.[label];
  return color ? [color,.55,[]] : SYMBOLS.fallback;
}
styleFor = function(p,hover) {
  const [color,opacity,dash] = symbolFor(p[colorBy]);
  const weight = colorBy === 'SUBZONA' ? 1.25 : colorBy === 'ADMIN' && p.ADMIN === 'Municipal' ? 2.4 : 1.8;
  return {color:hover?'#14282E':color, fillColor:surfacePaint(p[colorBy],color), weight:hover?weight+1.5:weight,
    fillOpacity:Math.min(1,opacity*(anpOpacity/.55)*(hover?1.35:1)),opacity:1,dashArray:dash.join(' ') || null};
};
updateLegend = function() {
  document.getElementById('lg-title').textContent = contextNames[colorBy];
  const legend = document.getElementById('lg-body');
  const labels = new Set(layer?.getLayers().map(l => l.feature.properties[colorBy]));
  const known = Object.keys(SYMBOLS[colorBy] || COLORS[colorBy]).filter(k=>labels.has(k));
  for (const k of labels) if (Object.hasOwn(COLORS[colorBy],k) && !known.includes(k)) known.push(k);
  if (known.length < labels.size) known.push('Área con múltiples valores');
  if (['MUNICIPIO','JIMA'].includes(colorBy)) known.sort((a,b)=>a.localeCompare(b,'es'));
  legend.replaceChildren();
  legend.scrollTop=0;
  legend.classList.toggle('subzone-key', colorBy==='SUBZONA');
  for (const name of known) {
    const actionable = ['MUNICIPIO','JIMA'].includes(colorBy) && labels.has(name);
    const row = document.createElement(actionable?'button':'div');
    row.className='li';
    row.innerHTML=mapSwatch(name)+escapeHTML(name);
    if (actionable) {
      row.title = 'Filtrar por '+name;
      const group = state[stateKeys[colorBy]];
      row.setAttribute('aria-pressed',String(group.has(name)));
      row.onclick = () => {
        if (group.has(name)) group.delete(name); else group.add(name);
        apply();
        document.getElementById('zoomres').click();
      };
    }
    legend.append(row);
  }
  requestAnimationFrame(positionLegendUnderLayers);
};

/* General contours hide internal fragment borders; detail always uses the whole selected area. */
/* Shared interior symbols. SVG tiles are in screen pixels so their spacing
   stays legible across map scales. Paths keep the original polygon geometry. */
const textureMarks = {
  rise: '<path d="M-1 1L1 -1M-1 11L11 -1M9 11L11 9"/>',
  fall: '<path d="M-1 9L1 11M-1 -1L11 11M9 -1L11 1"/>',
  dots: '<circle cx="5" cy="5" r="1.65" stroke="none" fill="white"/>',
  grid: '<path d="M5 0V10M0 5H10"/>',
  horizontal: '<path d="M0 5H10"/>',
  vertical: '<path d="M5 0V10"/>',
  cross: '<path d="M2.5 2.5L7.5 7.5M2.5 7.5L7.5 2.5"/>',
  rings: '<circle cx="5" cy="5" r="2.4" stroke="#35434F"/>'
};
const subzoneFills = new Map();
const tileSVG = document.createElementNS('http://www.w3.org/2000/svg','svg');
tileSVG.setAttribute('width', '0');
tileSVG.setAttribute('height', '0');
tileSVG.setAttribute('aria-hidden','true');
tileSVG.style.position='absolute';
const defs = document.createElementNS(tileSVG.namespaceURI, 'defs');
tileSVG.append(defs);
document.body.append(tileSVG);
for (const [label,[color,,,texture]] of Object.entries(SYMBOLS.SUBZONA)) {
  if (!textureMarks[texture]) continue;
  const pattern = document.createElementNS(tileSVG.namespaceURI,'pattern');
  pattern.id = 'subzone-fill-'+subzoneFills.size;
  pattern.setAttribute('patternUnits','userSpaceOnUse');
  pattern.setAttribute('width','10');
  pattern.setAttribute('height','10');
  pattern.innerHTML = '<rect width="10" height="10" fill="'+color+'"/>'+
    '<g stroke="white" stroke-width="1.45" fill="none" opacity=".89">'+textureMarks[texture]+'</g>';
  defs.append(pattern);
  subzoneFills.set(label,'url(#'+pattern.id+')');
}
function surfacePaint(label, color) {
  return colorBy==='SUBZONA' ? subzoneFills.get(label) || color : color;
}
function mapSwatch(label) {
  const [color,opacity,dash] = symbolFor(label);
  const texture = colorBy==='SUBZONA';
  const width = texture ? 41 : 31;
  const height = texture ? 26 : 18;
  return '<svg class="map-key" width="'+width+'" height="'+height+'" aria-hidden="true">'+
    '<rect x="1" y="1" width="'+(width-2)+'" height="'+(height-2)+'" rx="1" fill="'+surfacePaint(label,color)+
    '" fill-opacity="'+opacity+'" stroke="'+color+'" stroke-width="'+(texture?1:2)+
    '" stroke-dasharray="'+(dash.join(' ')||'none')+'"/></svg>';
}

/* One non-interactive card for the polygon under the pointer. */
const territoryTip = document.createElement('aside');
territoryTip.className='territory-tip';
territoryTip.hidden=true;
territoryTip.setAttribute('role','tooltip');
document.getElementById('readout').replaceWith(territoryTip);
let hovered=null, tipPoint=null, frameId=0, nearby=[], currentKey=null;
const areaNumber = new Intl.NumberFormat('es-MX',{maximumFractionDigits:2});
function clearTerritoryTip() {
  if(frameId) cancelAnimationFrame(frameId);
  frameId=0;
  territoryTip.hidden=true;
  if(hovered) hovered.setStyle(styleFor(hovered.feature.properties,false));
  currentKey?.classList.remove('under-pointer');
  currentKey=null;
  hovered=null;
  nearby=[];
}
function tipContent(p) {
  const municipalities=String(p.MUNICIPIO || 'Sin asignar').split(' · ');
  const municipality=municipalities.slice(0,2).join(', ')+(municipalities.length>2?' y '+(municipalities.length-2)+' más':'');
  const field = (title,value) => '<div><dt>'+title+'</dt><dd>'+escapeHTML(value||'Sin asignar')+'</dd></div>';
  const fields = mapView==='general'
    ? field('Modalidad',p.TIPO)+(colorBy==='REGION'||colorBy==='JIMA'?field(contextNames[colorBy],p[colorBy]):'')
    : (mapView==='subzones'?field('Subzona',p.SUBZONA):'')+field('Zona',p.ZONA);
  const area = p.coverage_ha ?? p.SUPERFICIE;
  return '<header>'+mapSwatch(p[colorBy])+'<div><strong>'+escapeHTML(p.NOM_ANP)+'</strong>'+
    '<span>'+escapeHTML(p.ADMIN || 'Sin asignar')+'</span></div></header><dl>'+fields+
    field(municipalities.length===1?'Municipio':'Municipios',municipality)+
    (Number.isFinite(area)?field(p.coverage_ha!=null?'Cobertura SIG':'Superficie SIG',areaNumber.format(area)+' ha'):'')+
    '</dl><p hidden></p>';
}
function placeTerritoryTip() {
  frameId=0;
  if (!hovered || !tipPoint) return;
  const {x,y}=tipPoint, size=map.getSize();
  if(nearby.length) {
    const ll=map.containerPointToLatLng(tipPoint);
    const point=turf.point([ll.lng,ll.lat]);
    const extra=new Set();
    for(const item of nearby) {
      if(item.territoryBounds.contains(ll) && turf.booleanPointInPolygon(point,item.feature))
        extra.add(item.feature.properties.area_id);
    }
    const note=territoryTip.querySelector('p');
    if(note.hidden===!!extra.size) note.hidden=!extra.size;
    if(extra.size && note.dataset.count!==String(extra.size)) { note.dataset.count=String(extra.size);note.textContent=(extra.size+1)+' áreas superpuestas · Haz clic para elegir'; }
  }
  const w=territoryTip.offsetWidth,h=territoryTip.offsetHeight;
  const left = x+w+22 <= size.x ? x+16 : x-w-16;
  const top = y+h+22 <= size.y ? y+14 : y-h-14;
  territoryTip.style.left=Math.max(6,Math.min(size.x-w-6,left))+'px';
  territoryTip.style.top=Math.max(6,Math.min(size.y-h-6,top))+'px';
}
function inspectPolygon(item,e) {
  if(measureMode || opEl.classList.contains('open') || e.originalEvent?.buttons ||
     e.originalEvent?.pointerType==='touch' || e.originalEvent?.sourceCapabilities?.firesTouchEvents ||
     (!hovered && document.querySelector('dialog[open]'))) return;
  tipPoint=e.containerPoint;
  if(!tipPoint) return;
  if(hovered!==item) {
    clearTerritoryTip();
    hovered=item;
    const p=item.feature.properties;
    const legend=document.getElementById('lg-body');
    currentKey=[...legend.children].find(row=>row.textContent===p[colorBy]);
    if(currentKey && legend.clientHeight) {
      currentKey.classList.add('under-pointer');
      const row=currentKey.getBoundingClientRect(), box=legend.getBoundingClientRect();
      if(row.top<box.top || row.bottom>box.bottom) legend.scrollTop+=row.top-box.top-(box.height-row.height)/2;
    }
    const bounds=item.territoryBounds;
    nearby=layer.getLayers().filter(other=>other.feature.properties.area_id!==p.area_id && bounds.intersects(other.territoryBounds));
    item.setStyle(styleFor(p,true));
    territoryTip.innerHTML=tipContent(p);
    territoryTip.hidden=false;
    placeTerritoryTip();
  } else if(!frameId) frameId=requestAnimationFrame(placeTerritoryTip);
}
map.on('zoomstart movestart click',clearTerritoryTip);
map.getContainer().addEventListener('mouseleave',clearTerritoryTip);
window.addEventListener('blur',clearTerritoryTip);
document.addEventListener('keydown',e=>{if(e.key==='Escape')clearTerritoryTip()});
document.getElementById('lp-anp').addEventListener('change',clearTerritoryTip);
function addTerritoryPolygon(f) {
  const p=f.properties;
  const style=styleFor(p,false);
  const fill=L.geoJSON(f,{smoothFactor:0,style:{...style,stroke:!f.display_outline}});
  const outline=f.display_outline ? L.geoJSON({type:'Feature',properties:p,geometry:f.display_outline},
    {interactive:false,smoothFactor:0,style:{...style,fill:false}}) : null;
  const item=L.featureGroup(outline?[fill,outline]:[fill]);
  item.feature=f;
  item.territoryBounds=fill.getBounds();
  item.on('mouseover mousemove',e=>inspectPolygon(item,e));
  item.on('mouseout',()=>{if(hovered===item)clearTerritoryTip()});
  item.on('click',e=>{
    if(measureMode) return;
    clearTerritoryTip();
    const point=turf.point([e.latlng.lng,e.latlng.lat]);
    const hits=new Map();
    for(const candidate of layer.getLayers()) {
      if(candidate.territoryBounds.contains(e.latlng) && turf.booleanPointInPolygon(point,candidate.feature))
        hits.set(candidate.feature.properties.area_id,candidate.feature);
    }
    if(hits.size>1) showPicker(e.latlng,[...hits.values()],e.containerPoint);
    else {
      openPopup(p);
      if(isolatedAreaId || new Set(layer.getLayers().map(l=>l.feature.properties.area_id)).size===1)
        showObjectPopup(p,e.latlng);
    }
  });
  layer.addLayer(item);
}


const areaDetailCache=new Map();
drawMap=function(feats){clearTerritoryTip();closePicker();const detailScope=isolatedAreaId||'all',detailKey=detailScope+':'+mapView;if(mapView!=='general'&&!areaDetailCache.has(detailKey)){areaDetailCache.set(detailKey,null);requestJSON(isolatedAreaId?'/api/areas/'+encodeURIComponent(isolatedAreaId)+'/geometry.geojson?view='+mapView:'/api/areas/detail?view='+mapView).then(data=>{areaDetailCache.set(detailKey,data.features);if((isolatedAreaId||'all')+':'+mapView===detailKey) {
  const point = hovered && tipPoint;
  drawMap(filtered());
  if(point && anpVisible) {
    const pos = map.containerPointToLatLng(point);
    const pt = turf.point([pos.lng,pos.lat]);
    const match = layer.getLayers().reverse().find(l=>l.territoryBounds.contains(pos) && turf.booleanPointInPolygon(pt,l.feature));
    if(match)inspectPolygon(match,{containerPoint:point});
  }
}}).catch(()=>{areaDetailCache.delete(detailKey);showToast('No fue posible preparar la vista detallada.');});}if(layer)map.removeLayer(layer);const ids=new Set(feats.map(f=>f.properties.area_id));const byRecord = ['MUNICIPIO','JIMA','REGION'].includes(colorBy) || (mapView!=='general' && feats.length< F.length && (state.zona.size || state.subzona.size || state.mun.size || state.region.size ||state.jima.size ||state.supMin>supExtent[0] || state.supMax<supExtent[1]));
const displayed=byRecord?feats:mapView==='general'?GENERAL_GEO.features.filter(f=>ids.has(f.properties.area_id)):(areaDetailCache.get(detailKey)||F).filter(f=>ids.has(f.properties.area_id)&&(!isolatedAreaId||f.properties.area_id===isolatedAreaId));
  layer=L.featureGroup();
  for(const feature of displayed) addTerritoryPolygon(feature);
  if(anpVisible)layer.addTo(map);
  updateLegend();
};
function showObjectPopup(p,latlng){const concise=value=>{const text=String(value||'Sin asignar');return text.length>150?text.slice(0,147)+'…':text;};const row=(label,value)=>'<div class="object-popup-row"><span>'+escapeHTML(label)+'</span><b>'+escapeHTML(concise(value))+'</b></div>';const surface=Number(p.coverage_ha??p.SUPERFICIE);const html='<article class="object-popup"><small>'+escapeHTML(mapView==='general'?'POLÍGONO GENERAL':mapView==='zoning'?'ZONA SELECCIONADA':'SUBZONA SELECCIONADA')+'</small><h3>'+escapeHTML(p.NOM_ANP)+'</h3>'+row('Modalidad',p.TIPO)+row('Nivel administrativo',p.ADMIN)+row('Municipios',p.MUNICIPIO)+(mapView!=='general'?row('Zona',p.ZONA):'')+(mapView==='subzones'?row('Subzona',p.SUBZONA):'')+row(p.coverage_ha!=null?'Superficie cartográfica':'Superficie de referencia',Number.isFinite(surface)?surface.toLocaleString('es-MX',{maximumFractionDigits:2})+' ha':'No disponible')+'<p>Consulta el detalle y los documentos en la ficha del ANP.</p></article>';L.popup({className:'atlas-object-popup',maxWidth:350,minWidth:235,autoPan:true}).setLatLng(latlng).setContent(html).openOn(map);}
const legacyApply=apply;
apply=function(){legacyApply();syncFilters();document.getElementById('quick-query').value=state.q;renderCompactChart();refreshMapModes();if(selectedProperties)renderSelection(selectedProperties)};
closeInfoPanel=function(){document.getElementById('area-sheet-dialog')?.close()};
function isolateSelection(zoom=true){if(!selectedProperties)return;isolatedAreaId=selectedProperties.area_id;for(const key of Object.values(stateKeys))state[key].clear();document.querySelectorAll('.multi input').forEach(c=>c.checked=false);document.querySelectorAll('#f-admin .chip').forEach(c=>c.setAttribute('aria-pressed','false'));state.supMin=supExtent[0];state.supMax=supExtent[1];clearTimeout(queryTimer);smin.value=0;smax.value=100;updRangeUI();state.q='';document.getElementById('q').value=state.q;apply();if(zoom){const fs=F.filter(f=>f.properties.area_id===isolatedAreaId);map.fitBounds(L.geoJSON({type:'FeatureCollection',features:fs}).getBounds(),{padding:[35,35],maxZoom:14});}}
function areaRow(key,value){return `<div class="ip-row"><span class="k">${escapeHTML(key)}</span><span class="v">${escapeHTML(value)}</span></div>`;}
const sheetDialog=document.createElement('dialog');sheetDialog.id='area-sheet-dialog';sheetDialog.setAttribute('aria-label','Ficha del área de conservación');document.body.append(sheetDialog);sheetDialog.append(document.getElementById('infoPanel'));
const selectionColumn=document.querySelector('.selection-column');const reopen=document.createElement('button');reopen.id='reopen-area-sheet';reopen.className='btn primary';reopen.textContent='Consultar ficha del ANP';reopen.hidden=true;selectionColumn.append(reopen);reopen.onclick=()=>sheetDialog.showModal();sheetDialog.addEventListener('click',e=>{if(e.target===sheetDialog)sheetDialog.close()});
function renderSelection(p){const fs=F.filter(f=>f.properties.area_id===p.area_id),ps=fs.map(f=>f.properties),values=k=>[...new Set(ps.map(p=>p[k]))].join(' · '),footprint=GENERAL_GEO.features.find(g=>g.properties.area_id===p.area_id),areaTotal=ps.reduce((s,p)=>s+(p.SUPERFICIE||0),0);const panel=document.getElementById('infoPanel');panel.classList.add('open');panel.setAttribute('aria-hidden','false');document.getElementById('ip-admin').textContent='FICHA DEL ÁREA DE CONSERVACIÓN';const body=document.getElementById('ip-body');body.scrollTop=0;body.innerHTML=`<small class="area-kicker">LECTURA DEL TERRITORIO · ${isolatedAreaId===p.area_id?'ANP AISLADA':'FICHA DEL ANP'}</small><h2 class="ip-name">${escapeHTML(p.NOM_ANP)}</h2><section class="official-summary"><h3>Información del instrumento oficial</h3><p>Consultando datos y documento fuente…</p></section><section class="area-documents"><h3>Decretos, programas de manejo y documentos de consulta</h3><div class="area-documents-results">Consultando documentos…</div></section><details class="area-cartography"><summary>Información cartográfica de referencia</summary>${areaRow('Municipios en la capa',values('MUNICIPIO'))}${areaRow('Modalidad en la capa',values('TIPO'))}${areaRow('Región / JIMA',values('REGION')+' / '+values('JIMA'))}${areaRow('Superficie registrada en la capa',fmtHa(areaTotal)+' ha')}${areaRow('Cobertura geométrica',fmtHa(footprint?.properties.coverage_ha||0)+' ha')}<p class="scope-note">Datos calculados o registrados en la capa; pueden diferir de los instrumentos oficiales. La suma puede incluir superposiciones.</p><div class="area-gis"></div></details><div class="area-detail-buttons"><button data-detail="zoning">Zonificación de esta ANP</button><button data-detail="subzones">Subzonificación de esta ANP</button></div>`;
 body.querySelectorAll('[data-detail]').forEach(b=>b.onclick=()=>{changeMapView(b.dataset.detail,true);sheetDialog.close()});
 const foot=document.getElementById('ip-foot');foot.innerHTML='<button type="button" class="btn primary" id="ip-isolate">Aislar ANP</button><button type="button" class="btn" id="ip-zoom">Centrar mapa</button><a class="btn area-pdf" id="ip-pdf">Descargar ficha PDF</a>';
 document.getElementById('ip-isolate').textContent=isolatedAreaId===p.area_id?'Salir del aislamiento':'Aislar ANP';document.getElementById('ip-isolate').onclick=()=>{if(isolatedAreaId===p.area_id)restoreAtlas();else isolateSelection();sheetDialog.close()};document.getElementById('ip-zoom').onclick=()=>{map.fitBounds(L.geoJSON({type:'FeatureCollection',features:fs}).getBounds(),{padding:[35,35],maxZoom:14});sheetDialog.close()};const pdf=document.getElementById('ip-pdf');pdf.href='/api/areas/'+encodeURIComponent(p.area_id)+'/sheet.pdf?view='+mapView;pdf.setAttribute('download','');
 analysis.hidden=false;analysisToggle.setAttribute('aria-expanded','true');reopen.hidden=false;reopen.textContent='Consultar ficha · '+p.NOM_ANP;if(isolatedAreaId===p.area_id){const gpkg=document.createElement('a');gpkg.id='ip-gpkg';gpkg.className='btn primary';gpkg.href='/api/areas/'+encodeURIComponent(p.area_id)+'/layer.gpkg';gpkg.setAttribute('download','');gpkg.textContent='Descargar GeoPackage';gpkg.title='Registros completos de esta ANP en el ámbito Jalisco, con zonas y subzonas y geometrías de origen';foot.append(gpkg)}loadAreaDetails(p.area_id,body);loadAreaDocuments(p.area_id,body.querySelector('.area-documents-results'));refreshMapModes();
}
showInfoPanel=function(p){clearTerritoryTip();const raw=F.find(f=>f.properties.area_id===p.area_id);selectedProperties=raw?.properties||p;renderSelection(selectedProperties);if(!sheetDialog.open)sheetDialog.showModal()};
async function loadAreaDetails(id,body){try{const [d,docs]=await Promise.all([requestJSON('/api/areas/'+encodeURIComponent(id)+(documentSession.authenticated?'?include_private=1':'')),requestJSON(documentEndpoint+'?area_id='+encodeURIComponent(id))]);if(!body.isConnected||selectedProperties?.area_id!==id)return;const legal=d.decree||{},source=(docs.documents||[]).find(x=>x.id===legal.source_document_id),verified=legal.verified===true,repository=legal.official_repository===true,available=verified||repository;const target=body.querySelector('.official-summary');target.innerHTML='<h3>Información del instrumento oficial</h3>'+areaRow('Fuente',verified?'Documento fuente cotejado':repository?'Base oficial facilitada · Repositorio ANPs 30 x 30':'Pendiente de cotejo documental')+areaRow('Denominación oficial',legal.official_name||d.area.name)+areaRow('Categoría',legal.category||'No disponible')+areaRow('Nivel administrativo',legal.administrative_level||'No disponible')+areaRow('Superficie del instrumento',available&&legal.surface_ha!=null?Number(legal.surface_ha).toLocaleString('es-MX',{minimumFractionDigits:2,maximumFractionDigits:6})+' ha':'Pendiente de validación')+areaRow('Municipios del instrumento',available&&legal.municipalities?legal.municipalities:'Pendiente de captura y validación')+areaRow('Publicación / instrumento',legal.instrument||'No disponible')+areaRow('Fecha de referencia',officialDate(legal.date)||'No disponible')+areaRow('Vigencia registrada',legal.validity||'No disponible')+'<p class="scope-note">'+(available?'Superficie y municipios del instrumento según la fuente indicada. Pueden abarcar otras entidades; no se limitan al cálculo cartográfico de Jalisco.':'Sin datos del instrumento capturados; no se sustituyen por cálculos de la capa.')+'</p>';
 if(!available&&legal.surface_ha!=null){const reference=document.createElement('p');reference.className='scope-note';reference.textContent='Superficie de referencia del repositorio, sin validar: '+Number(legal.surface_ha).toLocaleString('es-MX',{minimumFractionDigits:2,maximumFractionDigits:6})+' ha.';target.append(reference)}
 if(legal.instrument_correction_source){const correction=document.createElement('a');correction.className='source-link';correction.textContent='Consultar la referencia oficial del instrumento';correction.href=safeDocumentURL(legal.instrument_correction_source)||'#';correction.target='_blank';correction.rel='noopener noreferrer';target.append(correction)}
 if(repository){const provenance=document.createElement('p');provenance.className='scope-note';provenance.textContent='Procedencia: '+legal.repository_source.title+' · '+legal.repository_source.sheet+' · fila '+legal.repository_source.row+'.';target.append(provenance)}
 if(source){const b=document.createElement('button');b.className='btn primary';b.textContent='Visualizar documento fuente · '+source.title;b.onclick=()=>openDocument(source);target.append(b)}else if(verified){const note=document.createElement('p');note.className='scope-note';note.textContent='El documento fuente no está disponible en esta vista de consulta.';target.append(note)}
 if(!source){for(const doc of (docs.documents||[]).filter(x=>['decreto','programa_manejo','plan_manejo'].includes(x.kind))){const b=document.createElement('button');b.className='btn';b.textContent='Visualizar '+documentLabel(doc.kind,doc.title)+' · '+doc.title;b.onclick=()=>openDocument(doc);target.append(b)}}
 const primaryDocs=(docs.documents||[]).filter(x=>['decreto','programa_manejo','plan_manejo','etj'].includes(x.kind));if(legal.minimum_document_status==='support_only'||(!primaryDocs.length&&legal.minimum_document_status!=='instrument_available')){const notice=document.createElement('p');notice.className='minimum-document-notice scope-note';notice.textContent=legal.minimum_document_note||'Instrumento mínimo pendiente de incorporación: decreto, certificado o instrumento jurídico que corresponda a esta modalidad. Los documentos complementarios no lo sustituyen.';target.append(notice)}
 const base='/api/areas/'+encodeURIComponent(id)+'/geometry.',view=mapView;body.querySelector('.area-gis').innerHTML='<h3>Archivos SIG del Atlas</h3>'+areaRow('GeoJSON y KML','Jalisco · WGS84 (EPSG:4326)')+(isolatedAreaId===id?areaRow('GeoPackage','Coordenadas originales de la capa'):'')+'<div class="area-downloads"><a href="'+base+'geojson?view='+view+'">Descargar GeoJSON</a><a href="'+base+'kml?view='+view+'">Descargar KML</a></div>';
 if(d.original_sig?.length)body.querySelector('.area-gis').insertAdjacentHTML('beforeend','<details><summary>Archivos SIG originales · acceso institucional</summary>'+d.original_sig.map(f=>'<p><a target="_blank" rel="noopener noreferrer" href="'+escapeHTML(safeDocumentURL(f.url)||'#')+'">'+escapeHTML(f.title)+'</a></p>').join('')+'</details>');
 }catch(e){if(body.isConnected&&selectedProperties?.area_id===id)body.querySelector('.official-summary').textContent='No fue posible consultar los datos del instrumento.';}}
async function loadAreaDocuments(id,target){if(!id)return;try{const response=await requestJSON(documentEndpoint+'?area_id='+encodeURIComponent(id));if(!target.isConnected)return;renderDocuments(response.documents||[],target,true);}catch(error){target.textContent='No fue posible consultar los documentos. '+error.message;}}
function documentStateLabel(state){return {published:'Instrumento publicado · vigencia por revisar',draft:'Borrador',validation:'En validación',unknown:'Estado por verificar'}[state]||'Estado por verificar'}
function documentLabel(kind,title=''){if(/^Certificado\b/i.test(title))return 'Certificado';if(/^Ficha oficial Ramsar/i.test(title))return 'Ficha Ramsar';return {programa_manejo:'Programa de manejo',pm:'Programa de manejo',etj:'Estudio técnico justificativo',decreto:'Decreto / declaratoria',complementario:'Instrumento complementario',plan_manejo:'Plan de manejo',reglamento:'Reglamento del visitante',otro:'Instrumento complementario'}[kind]||kind||'Documento'}
function safeDocumentURL(raw){try{const u=new URL(raw,location.origin);return ['https:','http:'].includes(u.protocol)?u.href:null}catch(_){return null}}
function openDocument(doc){const source=safeDocumentURL(doc.file_url||doc.source_url),preview=safeDocumentURL(doc.preview_url||doc.file_url||doc.source_url);if(!preview)return;document.getElementById('document-viewer-title').textContent=doc.title;document.getElementById('document-viewer-source').textContent=[doc.area_name,documentLabel(doc.kind,doc.title),documentStateLabel(doc.document_state)].filter(Boolean).join(' · ');document.getElementById('document-frame').src=preview;document.getElementById('document-external').href=source||preview;document.getElementById('document-viewer').showModal()}
function renderDocuments(docs,target,compact=false){if(!docs.length){target.innerHTML='<p class="pending">No hay PDFs públicos verificados vinculados a esta consulta. El repositorio institucional puede revisarse al iniciar sesión en Administración.</p>';return}target.innerHTML=docs.map((doc,i)=>`<article class="document-card"><small>${escapeHTML(documentLabel(doc.kind,doc.title))}${doc.status==='draft'?' · ACCESO ADMINISTRATIVO':''}</small><h3>${escapeHTML(doc.title)}</h3>${compact?'':`<p>${escapeHTML(doc.area_name||'')}</p>`}<p>${escapeHTML(documentStateLabel(doc.document_state))}</p><button type="button" data-document="${i}">Consultar PDF</button></article>`).join('');target.querySelectorAll('[data-document]').forEach(b=>b.onclick=()=>openDocument(docs[Number(b.dataset.document)]));}
const library=document.getElementById('document-library');let docTimer;
async function searchDocuments(){const q=document.getElementById('document-search').value,kind=document.getElementById('document-kind').value,target=document.getElementById('library-results');target.innerHTML='<p class="scope-note">Consultando biblioteca…</p>';try{const response=await requestJSON(documentEndpoint+'?q='+encodeURIComponent(q));const docs=(response.documents||[]).filter(d=>!kind||d.kind===kind||(kind==='programa_manejo'&&/programa/i.test(d.title))||(kind==='plan_manejo'&&/plan de manejo/i.test(d.title))||(kind==='decreto'&&/decreto|certifica|constancia/i.test(d.title)));renderDocuments(docs,target)}catch(error){target.textContent=error.message}}
library.addEventListener('toggle',()=>{if(library.open)searchDocuments()});document.getElementById('document-search').oninput=()=>{clearTimeout(docTimer);docTimer=setTimeout(searchDocuments,200)};document.getElementById('document-kind').onchange=searchDocuments;
document.getElementById('close-document-viewer').onclick=()=>{document.getElementById('document-viewer').close();document.getElementById('document-frame').removeAttribute('src')};
document.getElementById('document-viewer').addEventListener('close',()=>document.getElementById('document-frame').removeAttribute('src'));
document.getElementById('document-viewer').addEventListener('click',e=>{if(e.target===e.currentTarget)e.currentTarget.close()});
/* Keep source-analysis documents scoped to the intersected areas, including reopen. */
const originalAnalysisModal=openUploadModal;
openUploadModal=function(html,title){originalAnalysisModal(html,title);if(umBody.querySelector('.upload-summary'))mountAnalysisDocuments();};
function mountAnalysisDocuments(){
 const areas=new Map();for(const key of ['area','line'])for(const piece of lastBreakdownData?.[key]?.pieces||[]){const p=piece.anp;if(p?.area_id)areas.set(p.area_id,p);}
 umBody.querySelectorAll('[data-zoom-anp]').forEach(el=>{let name;try{name=decodeURIComponent(el.dataset.zoomAnp)}catch(_){return}const found=F.find(f=>f.properties.NOM_ANP===name);if(found)areas.set(found.properties.area_id,found.properties);});
 const section=document.createElement('section');section.className='analysis-documents';section.id='analysis-documents';const title=document.createElement('h3');title.textContent='Documentos de las ANP intersectadas';section.append(title);
 if(!areas.size){const message=document.createElement('p');message.className='scope-note';message.textContent='No se identificaron ANP intersectadas para consultar sus documentos.';section.append(message);}
 for(const [id,p] of areas){const details=document.createElement('details');details.className='analysis-area-documents';details.open=areas.size===1;const summary=document.createElement('summary');summary.textContent=p.NOM_ANP;details.append(summary);const actions=document.createElement('div');actions.className='analysis-area-actions';const sheet=document.createElement('button');sheet.type='button';sheet.textContent='Ver ficha del ANP';sheet.onclick=()=>{closeUploadModal();openPopup(p);};const pdf=document.createElement('a');pdf.href='/api/areas/'+encodeURIComponent(id)+'/sheet.pdf';pdf.textContent='Descargar ficha PDF';pdf.setAttribute('download','');actions.append(sheet,pdf);details.append(actions);const results=document.createElement('div');results.className='analysis-document-results document-results';results.textContent='Consultando documentos vinculados…';details.append(results);section.append(details);loadAreaDocuments(id,results);}
 const actions=umBody.querySelector('.upload-actions');if(actions)actions.after(section);else umBody.append(section);
}
window.AtlasApp={getState:()=>({count:filtered().length,stats:STATS,source:sourceName,context:activeContext,mapView,isolatedArea:isolatedAreaId,mapZoom:map.getZoom(),baseMap:curBase,selectedArea:selectedProperties?.area_id||null,displayedCount:layer?.getLayers().length||0}),selectFeature:fid=>{const f=F.find(f=>f.properties.fid==fid);if(f)openPopup(f.properties)},getAreas:()=>CATALOG.areas};
apply();document.getElementById('atlas-loading').hidden=true;
const fromSharedLink = restoreLink();
setTimeout(()=>{refreshMapSize();if(!fromSharedLink&&!selectedProperties&&!isolatedAreaId&&!state.q)map.fitBounds(munLayer.getBounds(),{padding:[32,32]})},100);


})().catch(error=>{document.getElementById('atlas-loading').hidden=true;document.getElementById('atlas-error').hidden=false;document.getElementById('atlas-error-text').textContent=error.message;console.error(error);});

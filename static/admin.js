(()=>{
'use strict';
const el=id=>document.getElementById(id);
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const https=url=>/^https:\/\//i.test(url)?url:'#';
const date=value=>new Date(value).toLocaleString('es-MX',{dateStyle:'medium',timeStyle:'short'});
const norm=value=>value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const num=n=>Number.isFinite(n)?n.toLocaleString('es-MX',{maximumFractionDigits:2}):'—';
const docForm=el('document-form'), profile=el('profile-form'), picker=el('profile-area');
let csrf='', active=null, versions=[], docs=null, sourceData=null, staged=null, editing=null;
let page=0, seq=0, revision=null, profileId='', pending=0, tab='data', epoch=0;
const dirty=new Set();
for(const form of [docForm,profile])form.addEventListener('input',e=>{if(e.target!==picker)dirty.add(form)});
window.addEventListener('beforeunload',e=>{if(dirty.size||pending){e.preventDefault();e.returnValue=''}});
function message(text,error=false){
  const bar=el('message');
  bar.hidden=!text;bar.textContent=text;bar.classList.toggle('error',error);
}
function failed(error){message(error.message,true)}
async function api(url,options={}){
  const headers={'X-CSRF-Token':csrf};
  let body=options.body;
  if(body && !(body instanceof FormData)){
    headers['Content-Type']='application/json'; body=JSON.stringify(body);
  }
  const r=await fetch(url,{method:options.method||'GET',headers,body,cache:'no-store'});
  const result=await r.json().catch(()=>({}));
  if(r.status===401 && url!=='/api/admin/login'){
    dirty.clear();pending=0;location.replace('/admin');throw Error('Tu sesión terminó.');
  }
  if(!r.ok)throw Error(result.error||'No se completó la solicitud. Revisa tu conexión y vuelve a intentarlo.');
  if(r.headers.has('X-Profile-Revision'))result.revision=r.headers.get('X-Profile-Revision');
  return result;
}
function action(button,fn){
  return async e=>{
    e?.preventDefault();
    if(button.disabled||pending)return;
    pending++;button.disabled=true;
    try{await fn()}catch(error){failed(error)}
    finally{button.disabled=false;pending--;updateCommit()}
  };
}
function discard(form){
  return !dirty.has(form)||confirm('Hay cambios sin guardar. ¿Descartarlos?');
}
function switchTab(key){
  tab=key;
  for(const panel of document.querySelectorAll('[data-panel]'))panel.hidden=panel.dataset.panel!==key;
  for(const button of document.querySelectorAll('[data-tab]'))button.setAttribute('aria-pressed',String(button.dataset.tab===key));
  if(key==='documents'&&!docs)loadDocs().catch(failed);
  if(key==='profiles'&&!profileId)loadProfile().catch(failed);
  if(key==='sources'&&!sourceData)loadSources().catch(failed);
  if(key==='users')loadUsers().catch(failed);
  if(key!=='users'){el('new-user').reset();cancelAccess()}
  if(key==='account')loadAudit().catch(failed);
}
for(const b of document.querySelectorAll('[data-tab]'))b.onclick=()=>switchTab(b.dataset.tab);
async function loadOverview(){
  const values=await api('/api/admin/overview');
  const counts=[['Áreas',active?.stats.jalisco.n_esquemas||0],['Registros de Jalisco',active?.stats.jalisco.n_features||0],['Documentos públicos',values.published],['Privados',values.documents-values.published]];
  el('summary').innerHTML=counts.map(([k,n])=>'<div><dt>'+k+'</dt><dd>'+num(n)+'</dd></div>').join('');
}
async function loadPanel(){
  const current=++epoch;
  const [catalog,data]=await Promise.all([api('/api/catalog'),api('/api/admin/layers/versions')]);
  if(current!==epoch)return;
  if((catalog.version?.id||null)!==data.active_version_id)throw Error('Cambió la versión mientras se cargaba el panel. Pulsa Actualizar panel.');
  versions=data.versions;active=versions.find(v=>v.id===data.active_version_id);
  for(const input of [picker,el('document-area')]){
    const last=input.value;
    input.replaceChildren(...catalog.areas.map(a=>new Option(a.name,a.id)));
    if(catalog.areas.some(a=>a.id===last))input.value=last;
  }
  const select=el('layer-area'),last=select.value;
  select.replaceChildren(new Option('Selecciona un área…',''),...catalog.areas.map(a=>new Option(a.name+' · '+a.admin_levels.join(', ')+' · '+a.polygons+' reg.',a.id)));
  if(catalog.areas.some(a=>a.id===last))select.value=last;
  updateScope();
  el('active-label').textContent=active?.filename||'Sin capa activa';
  el('active-caption').textContent=active?'Capa activa · '+date(active.created_at):'Importa un GeoPackage para comenzar.';
  renderVersions();await loadOverview();
  switchTab(tab);
}
async function session(){
  const s=await api('/api/admin/session');
  csrf=s.csrf_token;
  el('login-panel').hidden=s.authenticated;
  el('admin-panel').hidden=!s.authenticated;
  el('logout').hidden=!s.authenticated;
  el('identity').textContent=s.authenticated?' · '+s.username:'';
  el('login-form').querySelector('button').disabled=false;
  if(s.authenticated){el('change-email').elements.email.value=s.username;await loadPanel()}
}
el('login-form').onsubmit=action(el('login-form').querySelector('button'),async()=>{
  const r=await api('/api/admin/login',{method:'POST',body:{username:el('username').value,password:el('password').value}});
  csrf=r.csrf_token;el('password').value='';message('');await session();
});
el('logout').onclick=action(el('logout'),async()=>{
  if(dirty.size&&!confirm('¿Cerrar sesión y descartar los cambios sin guardar?'))return;
  await api('/api/admin/logout',{method:'POST'});dirty.clear();location.replace('/admin');
});
el('refresh').onclick=action(el('refresh'),async()=>{
  if(dirty.size&&!confirm('¿Actualizar y descartar los cambios sin guardar?'))return;
  resetDocument();dirty.clear();profileId='';docs=null;sourceData=null;
  closeReview();await loadPanel();message('Panel actualizado.');
});
function updateScope(){
  const mode=el('layer-mode').value, select=el('layer-area'), link=el('download-area');
  select.disabled=el('area-choice').hidden=mode!=='replace';
  el('new-area').disabled=el('new-choice').hidden=mode!=='create';
  link.hidden=select.disabled||!select.value;
  if(!link.hidden)link.href='/api/areas/'+encodeURIComponent(select.value)+'/layer.gpkg?version='+active.id;
  el('scope-help').textContent={
    full:'Sustituye toda la capa. Antes de publicar podrás comparar los totales con la versión actual.',
    replace:'Reemplaza todos los polígonos de esta área en Jalisco. Incluye todas sus zonas y subzonas. Se conservan la ficha, los documentos, las otras áreas y los registros de otros estados.',
    create:'Incorpora una sola área al mapa. Después de activarla podrás completar su ficha y vincular documentos.'
  }[mode];
}
for(const id of ['layer-mode','layer-area'])el(id).onchange=()=>{closeReview();updateScope();el('layer-form').elements.file.value=''};
function closeReview(){staged=null;el('preview').hidden=true;el('commit-reason').value='';el('acknowledge').checked=false}
function updateCommit(){
  el('commit').disabled=!!pending||!staged||!el('acknowledge').checked||el('commit-reason').value.trim().length<10;
}
function review(v){
  closeReview();
  staged={...v,expected:active?.id||'',restore:v.status!=='staged'};
  el('preview').hidden=false;
  el('review-title').textContent=(staged.restore?'Restaurar · ':'Vista previa · ')+v.filename;
  const scope=el('scope-result'), c=v.validation?.individual;
  scope.hidden=!c;
  if(c)scope.textContent=(staged.restore?'Restauración completa de la versión que incluyó este cambio. ':'')+
    (c.mode==='create'?'Alta de ':'Actualización de ')+c.name+' · '+c.ADMIN.join(', ')+
    '\nRegistros del área en Jalisco: '+c.before+' → '+c.after+'. Otros registros conservados: '+c.preserved+
    '.\nMunicipios: '+c.MUNICIPIO.join(', ')+'.\nZonas: '+c.ZONA.join(', ')+'.\nSubzonas: '+c.SUBZONA.join(', ')+'.';
  if(!staged.restore && v.validation?.base_id!==undefined && v.validation.base_id!==staged.expected){
    closeReview();message('Esta propuesta corresponde a otra versión. Vuelve a validar el archivo sobre la capa activa.',true);return;
  }
  const fields=[['Áreas','n_esquemas'],['Registros','n_features'],['Municipios','n_municipios'],['Cobertura (ha)','union_ha'],['Suma (ha)','suma_ha']];
  el('comparison').innerHTML='<table><thead><tr><th>Jalisco</th><th>Actual</th><th>Propuesta</th><th>Cambio</th></tr></thead><tbody>'+
    fields.map(([name,k])=>{
      const old=active?.stats.jalisco[k], next=v.stats.jalisco[k], diff=next-old;
      return '<tr><td>'+name+'</td><td>'+num(old)+'</td><td>'+num(next)+'</td><td>'+(diff>0?'+':'')+num(diff)+'</td></tr>';
    }).join('')+'</tbody></table>';
  const warnings=v.validation?.warnings||[];
  el('warnings').innerHTML=warnings.length?'<strong class="alert">'+warnings.length+' observaciones por revisar</strong><ul>'+warnings.map(w=>'<li>'+escape(w)+'</li>').join('')+'</ul>':'Revisa los resultados y el alcance antes de activar.';
  el('preview-result').textContent=JSON.stringify({stats:v.stats,validation:v.validation},null,2);
  el('commit').textContent=staged.restore?'Restaurar esta versión':'Activar versión revisada';
  updateCommit();el('review-title').scrollIntoView({block:'center'});
}
function renderVersions(){
  const ordered=versions.slice().sort((a,b)=>Number(b.id===active?.id)-Number(a.id===active?.id));
  el('versions').innerHTML=ordered.map(v=>{
    const isActive=v.id===active?.id, pending=v.status==='staged';
    const stale=pending&&v.validation?.base_id!==undefined&&v.validation.base_id!==(active?.id||'');
    return '<article class="item"><strong>'+escape(v.filename)+'</strong> <span class="badge '+(isActive?'active':'')+'">'+(isActive?'Activa':pending?'Pendiente':'Archivada')+'</span><small>'+date(v.created_at)+' · '+num(v.stats.jalisco.n_features)+' registros</small><small>'+escape(v.reason)+'</small><details><summary>Estadísticas y revisión</summary><pre>'+escape(JSON.stringify({stats:v.stats,validation:v.validation},null,2))+'</pre></details>'+
       (isActive?'':stale?'<small>La base cambió. Vuelve a validar el archivo.</small>':'<button data-review="'+escape(v.id)+'">'+(pending?'Continuar revisión':'Comparar para restaurar')+'</button>')+'</article>';
  }).join('')||'<p>No hay versiones.</p>';
  for(const b of el('versions').querySelectorAll('[data-review]'))b.onclick=()=>{if(!pending)review(versions.find(v=>v.id===b.dataset.review))};
}
el('acknowledge').onchange=el('commit-reason').oninput=updateCommit;
el('layer-form').oninput=closeReview;
el('cancel-review').onclick=()=>{if(!pending)closeReview()};
el('layer-form').onsubmit=action(el('layer-form').querySelector('button'),async()=>{
  closeReview();const form=el('layer-form'),file=form.elements.file.files[0];
  if(!file||file.size>=100*1024**2)throw Error('Usa un GeoPackage menor de 100 MB.');
  const payload=new FormData(form);payload.set('base_id',active?.id||'');message('Validando geometrías, campos y estadísticas…');
  const result=await api('/api/admin/layers/preview',{method:'POST',body:payload});
  const v={...result,id:result.version_id,created_at:new Date(),filename:result.stats.jalisco.fuente||file.name,status:'staged'};
  versions.unshift(v);renderVersions();
  if(file!==form.elements.file.files[0]||['mode','layer','name','area_id'].some(k=>new FormData(form).get(k)!==payload.get(k))){
    message('La selección cambió. La versión anterior quedó en la lista de pendientes.');return;
  }
  review(v);message('Vista previa lista. La capa pública sigue sin cambios.');
});
el('commit').onclick=action(el('commit'),async()=>{
  const v=staged;
  if(dirty.size){message('Guarda o descarta los cambios de las fichas y documentos antes de cambiar la capa.',true);return}
  if(!v||!el('acknowledge').checked||!confirm('¿Aplicar '+v.filename+' al Atlas público? Se conservarán las versiones anteriores.'))return;
  const url='/api/admin/layers/'+(v.restore?v.id+'/restore':'commit');
  if(v.restore&&!confirm('Se recuperará la capa general completa de esa fecha, incluidas todas las ANP. ¿Continuar?'))return;
  await api(url,{method:'POST',body:{version_id:v.id,expected_active:v.expected,reason:el('commit-reason').value.trim(),acknowledge_warnings:true}});
  closeReview();profileId='';docs=null;resetDocument();el('layer-form').reset();message('Capa activa actualizada. Recarga el mapa para consultarla.');
  await loadPanel();
  const c=v.validation?.individual;
  if(c&&!v.restore){
    picker.value=c.area_id;el('document-area').value=c.area_id;
    message(c.name+' ya está en la capa activa. Puedes completar su ficha y vincular documentos.');
  }
});
const kinds=Object.fromEntries([...docForm.elements.kind.options].map(o=>[o.value,o.text]));
for(const [value,label] of Object.entries(kinds))el('kind-filter').add(new Option(label,value));
const states=Object.fromEntries([...docForm.elements.document_state.options].map(o=>[o.value,o.text]));
async function loadDocs(){
  const current=epoch;
  el('documents').textContent='Consultando documentos…';
  const response=await api('/api/admin/documents');
  if(current!==epoch)return;
  docs=response.documents;renderDocs();
}
function resetDocument(){
  message('');editing=null;docForm.reset();docForm.elements.file.disabled=false;
  el('document-form-title').textContent='Agregar documento';el('cancel-edit').hidden=true;dirty.delete(docForm);
}
function renderDocs(){
  if(!docs)return;
  const term=norm(el('document-search').value),kind=el('kind-filter').value,status=el('visibility').value;
  const matches=docs.filter(d=>(!status||d.status===status)&&(!kind||kind===d.kind)&&norm(d.area_name+' '+d.title).includes(term));
  const size=10;
  page=Math.max(0,Math.min(page,Math.ceil(matches.length/size)-1));
  el('prev').disabled=page===0;el('next').disabled=(page+1)*size>=matches.length;
  el('doc-count').textContent=matches.length?(page*size+1)+'–'+Math.min((page+1)*size,matches.length)+' de '+matches.length:'Sin resultados';
  const wrap=el('documents');
  wrap.innerHTML=matches.slice(page*size,page*size+size).map(d=>{
    const published=d.status==='published';
    const preview=d.file_url||https(d.preview_url);
    return '<article class="item"><strong>'+escape(d.title)+'</strong> <span class="badge '+(published?'active':'')+'">'+(published?'Público':'Privado')+'</span><small>'+escape(d.area_name)+' · '+escape(kinds[d.kind])+' · '+escape(states[d.document_state])+'</small><div class="actions">'+
    (preview!=='#'?'<a href="'+escape(preview)+'" target="_blank" rel="noopener noreferrer">Visualizar</a>':'')+
    (d.source_url?'<a href="'+escape(https(d.source_url))+'" target="_blank" rel="noopener noreferrer">Fuente</a>':'')+
    '<button data-edit="'+escape(d.id)+'">Editar</button>'+(published?'<button data-unpublish="'+escape(d.id)+'">Retirar de consulta pública</button>':'')+'</div></article>';
  }).join('')||'<p>Prueba otro título, área o tipo de instrumento.</p>';
  for(const b of wrap.querySelectorAll('[data-edit]'))b.onclick=()=>{
    if(pending||!discard(docForm))return;
    resetDocument();editing=docs.find(d=>d.id===b.dataset.edit);
    if(![...el('document-area').options].some(o=>o.value===editing.area_id))
      el('document-area').add(new Option(editing.area_name+' · fuera de la capa activa',editing.area_id));
    for(const k of ['area_id','title','kind','source_url','document_state','status','publication_note'])docForm.elements[k].value=editing[k]||'';
    docForm.elements.public_access_verified.checked=editing.public_access_verified;
    docForm.elements.file.disabled=true;
    el('document-form-title').textContent='Editar documento';el('cancel-edit').hidden=false;
    docForm.scrollIntoView({block:'center'});message('El PDF asociado se conservará al guardar.');
  };
  for(const b of wrap.querySelectorAll('[data-unpublish]'))b.onclick=action(b,async()=>{
    const d=docs.find(x=>x.id===b.dataset.unpublish);
    if(!confirm('¿Retirar «'+d.title+'» de la consulta pública? El documento seguirá disponible en Administración.'))return;
    await api('/api/admin/documents/'+d.id,{method:'DELETE',body:{updated_at:d.updated_at}});
    if(editing?.id===d.id)resetDocument();
    await Promise.all([loadOverview(),loadDocs()]);message('Documento retirado de la consulta pública.');
  });
}
for(const id of ['document-search','kind-filter','visibility'])el(id).oninput=()=>{page=0;renderDocs()};
el('next').onclick=()=>{page++;renderDocs()};el('prev').onclick=()=>{page--;renderDocs()};
el('cancel-edit').onclick=()=>{if(!pending&&discard(docForm))resetDocument()};
docForm.onsubmit=action(docForm.querySelector('button.primary'),async()=>{
  const data=new FormData(docForm);
  if(data.get('file')?.size>30*1024**2)throw Error('El PDF supera los 30 MB.');
  if(data.get('status')==='published'){
    if(!docForm.elements.public_access_verified.checked||data.get('publication_note').trim().length<10)throw Error('Confirma el acceso público y escribe una nota de revisión de al menos 10 caracteres.');
    if(!confirm('¿Publicar «'+data.get('title')+'» en la biblioteca del Atlas?'))return;
  }
  if(editing){
    const body=Object.fromEntries(data);delete body.file;
    body.public_access_verified=docForm.elements.public_access_verified.checked;body.updated_at=editing.updated_at;
    await api('/api/admin/documents/'+editing.id,{method:'PATCH',body});
  }else await api('/api/admin/documents',{method:'POST',body:data});
  resetDocument();await Promise.all([loadOverview(),loadDocs()]);message('Documento guardado.');
});
async function loadProfile(){
  const id=picker.value, current=++seq,submit=profile.querySelector('button.primary');
  submit.disabled=true;profileId='';revision=null;
  const internal=el('profile-internal'), sources=el('profile-sources');
  internal.hidden=true;internal.open=false;sources.replaceChildren();
  if(!id)return;
  const [data,source]=await Promise.all([api('/api/areas/'+id+'?include_private=1'),api('/api/admin/documents?area_id='+id)]);
  if(current!==seq || picker.value!==id)return;
  const origin=data.decree?.repository_source;
  if(origin){
    const note=document.createElement('p');
    note.textContent=[origin.title,origin.sheet,origin.row?'Fila '+origin.row:''].filter(Boolean).join(' · ');
    sources.append(note);
  }
  for(const f of data.original_sig||[]){
    if(https(f.url)==='#')continue;
    const a=document.createElement('a');
    a.href=f.url;a.textContent=f.title||'Archivo SIG';a.target='_blank';a.rel='noopener noreferrer';
    const row=document.createElement('p');row.append(a);sources.append(row);
  }
  internal.hidden=!sources.childElementCount;
  const options=source.documents.filter(d=>['decreto','programa_manejo','plan_manejo'].includes(d.kind)).map(d=>new Option(d.title,d.id));
  el('profile-source').replaceChildren(new Option('Seleccionar documento fuente',''),...options);
  for(const k of ['date','instrument','surface_ha','validity','status','municipalities','source_document_id'])profile.elements[k].value=data.decree?.[k]??'';
  profile.elements.verified.checked=data.decree?.verified===true;
  profileId=id;revision=data.revision;dirty.delete(profile);submit.disabled=false;
}
picker.onchange=()=>{
  if(pending||!discard(profile)){picker.value=profileId;return}
  loadProfile().catch(failed);
};
el('reload-profile').onclick=()=>{if(!pending&&discard(profile))loadProfile().catch(failed)};
profile.onsubmit=action(profile.querySelector('button.primary'),async()=>{
  if(!revision||picker.value!==profileId)throw Error('Recarga la ficha antes de guardar.');
  const body=Object.fromEntries(new FormData(profile));
  body.surface_ha=body.surface_ha===''?null:Number(body.surface_ha);
  body.verified=profile.elements.verified.checked;body.revision=revision;
  if(!confirm('¿Guardar la revisión manual de '+picker.selectedOptions[0].text+'? Reemplazará la transcripción del repositorio en la ficha.'))return;
  await api('/api/admin/areas/'+profileId+'/profile',{method:'PATCH',body});
  await loadProfile();message('Ficha actualizada.');
});
async function loadSources(){
  const response=await api('/api/admin/document-sources');
  sourceData=response.sources||{};
  el('sources-result').textContent=JSON.stringify(sourceData,null,2);
  renderSources();
}
function renderSources(){const folders=sourceData?.folders||[],q=el('source-search').value.toLocaleLowerCase('es'),verified=sourceData?.access_status==='verified_corporate';el('sources-summary').textContent=verified?`${folders.length} carpetas verificadas con ${sourceData.required_account}. ${sourceData.summary?.pdfs_found} PDFs encontrados; ${sourceData.summary?.associated_documents} vinculados a ${sourceData.summary?.areas_with_documents} áreas. Los permisos Drive son institucionales; revisar publicación por documento.`:`${folders.length} carpetas del Excel pendientes de acceso.`;el('source-list').innerHTML='<table><thead><tr><th>Área / fila Excel</th><th>PDFs localizados</th><th>Carpeta de consulta</th></tr></thead><tbody>'+folders.filter(f=>(f.anp+' '+f.type+' '+(f.files||[]).map(d=>d.title).join(' ')).toLocaleLowerCase('es').includes(q)).map(f=>`<tr><td><strong>${escape(f.anp)}</strong><br>Fila ${escape(f.row)} · ${escape(f.level)}<br>${escape(f.type)}<br><small>${escape((f.linked_areas||[]).join('; ')||'Sin asociación automática con la capa activa')}</small></td><td>${f.files?.length?`<details><summary>${f.files.length} PDFs de consulta</summary>${f.files.map(d=>`<div class="item"><a href="${escape(https(d.url))}" target="_blank" rel="noopener noreferrer">${escape(d.title)}</a><br><small>${(Number(d.size||0)/1048576).toFixed(1)} MB · acceso institucional</small></div>`).join('')}</details>`:(verified?'Sin PDFs localizados en esta carpeta':'Pendiente de acceso')}</td><td>${/^https:\/\/drive\.google\.com\//.test(f.url)?`<a href="${escape(f.url)}" target="_blank" rel="noopener noreferrer">Abrir carpeta en Drive</a>`:'Enlace por revisar'}<br>${verified?'Acceso corporativo verificado':'Pendiente de acceso'}</td></tr>`).join('')+'</tbody></table>'}
el('source-search').oninput=renderSources;

const access=el('user-access'), signup=el('new-user'), changeEmail=el('change-email');
function cancelAccess(){access.hidden=true;access.reset();delete access.dataset.id}
el('cancel-access').onclick=cancelAccess;
async function loadUsers(){
  const data=await api('/api/admin/users');
  cancelAccess();
  el('users').replaceChildren(...data.users.map(u=>{
    const row=document.createElement('div'), label=document.createElement('strong'), info=document.createElement('small');
    row.className='item';label.textContent=u.username+(u.id===data.current_id?' · Tú':'');
    info.textContent=(u.enabled?'Activa':'Suspendida')+' · Alta '+date(u.created_at);
    row.append(label,info);
    if(u.id!==data.current_id){
      const button=document.createElement('button');
      button.textContent=u.enabled?'Suspender acceso':'Reactivar acceso';
      button.onclick=()=>{
        cancelAccess();access.dataset.id=u.id;access.dataset.enable=String(!u.enabled);
        el('access-title').textContent=button.textContent+' · '+u.username;
        access.hidden=false;access.elements.current_password.focus();
      };
      row.append(button);
    }
    return row;
  }));
}
access.onsubmit=action(access.querySelector('button.primary'),async()=>{
  const enabled=access.dataset.enable==='true';
  try{
    await api('/api/admin/users/'+access.dataset.id,{method:'PATCH',body:{enabled,current_password:access.elements.current_password.value}});
    message(enabled?'Acceso reactivado.':'Acceso suspendido.');await loadUsers();
  }finally{access.reset()}
});
signup.onsubmit=action(signup.querySelector('button'),async()=>{
  const data=Object.fromEntries(new FormData(signup));
  if(data.password!==data.repeat)throw Error('Las contraseñas de la nueva cuenta no coinciden.');
  delete data.repeat;
  if(!confirm('¿Dar permisos completos de administración a '+data.email+'?'))return;
  try{
    await api('/api/admin/users',{method:'POST',body:data});
    signup.reset();message('Cuenta creada. La persona ya puede iniciar sesión.');await loadUsers();
  }finally{signup.elements.current_password.value=''}
});
changeEmail.onsubmit=action(changeEmail.querySelector('button'),async()=>{
  const data=Object.fromEntries(new FormData(changeEmail));
  if(!confirm('¿Cambiar tu acceso a '+data.email+' y cerrar las otras sesiones?'))return;
  try{
    const r=await api('/api/admin/account',{method:'PATCH',body:data});
    el('identity').textContent=' · '+r.username;changeEmail.elements.email.value=r.username;
    message('Correo de acceso actualizado. Tu contraseña se conserva.');await loadAudit();
  }finally{changeEmail.elements.current_password.value=''}
});
async function loadAudit(){
  const {events}=await api('/api/admin/audit');
  const labels={admin_created:'Alta de administrador',admin_disabled:'Acceso suspendido',admin_enabled:'Acceso reactivado',admin_renamed:'Cambio de correo',login:'Inicio de sesión',document_updated:'Documento editado',document_created:'Documento registrado',document_unpublished:'Documento retirado',dataset_restored:'Capa restaurada',dataset_activated:'Capa activada',dataset_previewed:'Capa validada',area_profile_updated:'Ficha actualizada',password_changed:'Contraseña actualizada'};
  el('audit').innerHTML=events.map(event=>'<div class="item"><strong>'+escape(labels[event.action]||event.action)+'</strong><small>'+date(event.at)+'</small><small>'+escape(event.actor||'Sistema')+'</small><small>'+escape(event.account||event.object_id)+'</small></div>').join('');
}
el('password-form').onsubmit=action(el('password-form').querySelector('button'),async()=>{
  await api('/api/admin/password',{method:'POST',body:Object.fromEntries(new FormData(el('password-form')))});
  el('password-form').reset();message('Contraseña actualizada. Se cerraron las otras sesiones.');
});
session().catch(failed);
})();

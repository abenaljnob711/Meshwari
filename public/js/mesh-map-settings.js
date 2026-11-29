/* Meshwari map & navigation preferences — shared by passenger, driver and admin. */
(function(){
 'use strict';
 const KEY='mw_map_preferences_v1';
 const defaults={orientation:'auto',view:'2d',language:'ar',voice:true,voiceLanguage:'ar-YE',distanceUnit:'km',followHeading:true,nightMode:'auto'};
 const read=()=>{try{return {...defaults,...JSON.parse(localStorage.getItem(KEY)||'{}')}}catch(_){return {...defaults}}};
 let prefs=read();
 const save=()=>{try{localStorage.setItem(KEY,JSON.stringify(prefs));window.dispatchEvent(new CustomEvent('meshwari:map-preferences-changed',{detail:{...prefs}}))}catch(e){console.warn('Map preferences could not be saved',e)}};
 const css=`
 #mwMapSettingsButton{position:fixed;z-index:1200;top:64px;inset-inline-start:12px;width:46px;height:46px;border:1px solid #ffffff88;border-radius:15px;background:#ffffffed;color:#10251d;box-shadow:0 4px 18px #0003;font-size:21px;font-weight:900}
 #mwMapSettingsPanel{position:fixed;z-index:1300;inset:0;background:#07111dcc;display:none;align-items:flex-end;justify-content:center;padding:12px;font-family:Tahoma,Arial,sans-serif}
 #mwMapSettingsPanel.open{display:flex}
 #mwMapSettingsPanel .mwms-sheet{width:min(560px,100%);max-height:88dvh;overflow:auto;background:#fff;color:#10251d;border-radius:22px;padding:18px;box-shadow:0 15px 50px #0006}
 #mwMapSettingsPanel h2{font-size:19px;font-weight:900;margin:0 0 5px}
 #mwMapSettingsPanel .mwms-sub{font-size:12px;color:#64756e;margin:0 0 14px}
 #mwMapSettingsPanel .mwms-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 0;border-bottom:1px solid #e5e7eb}
 #mwMapSettingsPanel label{font-size:14px;font-weight:800;display:block}
 #mwMapSettingsPanel small{display:block;color:#64756e;font-size:11px;margin-top:3px;line-height:1.5}
 #mwMapSettingsPanel select{min-width:130px;max-width:48%;padding:9px;border:1px solid #cbd5e1;border-radius:10px;background:#fff;color:#10251d;font:inherit}
 #mwMapSettingsPanel input[type=checkbox]{width:20px;height:20px;accent-color:#059669}
 #mwMapSettingsPanel button{border:0;border-radius:12px;padding:10px 14px;font-weight:800}
 #mwMapSettingsPanel .mwms-actions{display:flex;gap:8px;margin-top:15px}
 #mwMapSettingsPanel .mwms-primary{background:#059669;color:#fff;flex:1}
 #mwMapSettingsPanel .mwms-secondary{background:#e5e7eb;color:#10251d}
 #mwMapSettingsPanel .mwms-disabled{opacity:.55}
 @media(min-width:760px){#mwMapSettingsPanel{align-items:center}#mwMapSettingsButton{top:72px}}
 `;
 function add(tag,attrs,parent,txt){const el=document.createElement(tag);Object.entries(attrs||{}).forEach(([k,v])=>el.setAttribute(k,v));if(txt!==undefined)el.textContent=txt;(parent||document.body).appendChild(el);return el}
 function option(value,label,selected,disabled){const o=document.createElement('option');o.value=value;o.textContent=label;o.selected=value===selected;if(disabled)o.disabled=true;return o}
 function build(){
  if(document.getElementById('mwMapSettingsButton'))return;
  add('style',{id:'mwMapSettingsStyles'},document.head,css);
  const btn=add('button',{id:'mwMapSettingsButton','aria-label':'إعدادات الخريطة','title':'إعدادات الخريطة','type':'button'},document.body,'⚙');
  const panel=add('div',{id:'mwMapSettingsPanel','role':'dialog','aria-modal':'true','aria-labelledby':'mwmsTitle'},document.body);
  const sheet=add('section',{class:'mwms-sheet'},panel);
  add('h2',{id:'mwmsTitle'},sheet,'إعدادات الخريطة والملاحة');
  add('p',{class:'mwms-sub'},sheet,'تُحفظ الخيارات محلياً داخل هذا التطبيق على هذا الجهاز');
  const row=(labelText,help)=>{const r=add('div',{class:'mwms-row'},sheet);const l=add('div',{},r);add('label',{},l,labelText);if(help)add('small',{},l,help);return r};
  const selectRow=(labelText,help,key,items)=>{const r=row(labelText,help),s=add('select',{'data-pref':key},r);items.forEach(it=>s.appendChild(option(it[0],it[1],prefs[key],it[2])));s.value=prefs[key];s.addEventListener('change',()=>{prefs[key]=s.value;save();if(key==='orientation')applyOrientation();});return s};
  selectRow('اتجاه الشاشة','تدوير الشاشة عمودياً أو أفقياً عند دعم الجهاز والتطبيق','orientation',[['auto','تلقائي'],['portrait','عمودي'],['landscape','أفقي']]);
  selectRow('منظور الخريطة','الخريطة الحالية مبنية على Leaflet وخرائط 2D؛ المنظور ثلاثي الأبعاد يحتاج محرك خرائط مختلفاً.','view',[['2d','ثنائي الأبعاد'],['3d','ثلاثي الأبعاد (غير متاح حالياً)',true]]);
  selectRow('لغة أسماء الأماكن والتوجيه','يحفظ اختيار اللغة للنطق؛ لم يتم بعد تغيير لغة أسماء بلاطات الخريطة تلقائياً.','language',[['ar','العربية'],['en','English']]);
  const vr=row('التوجيه الصوتي','تشغيل أو إيقاف نطق التعليمات التي يرسلها التطبيق');const vc=add('input',{type:'checkbox','data-pref':'voice'},vr);vc.checked=!!prefs.voice;vc.addEventListener('change',()=>{prefs.voice=vc.checked;save()});
  selectRow('لغة الصوت','لغة النطق عبر محرك الصوت المتاح في الهاتف','voiceLanguage',[['ar-YE','العربية'],['en-US','English']]);
  selectRow('وحدة المسافة','يحفظ وحدة المسافة المفضلة؛ لم يتم بعد ربط جميع أرقام المسافات في الشاشات بها.','distanceUnit',[['km','كيلومتر'],['m','متر'],['mi','ميل']]);
  const fr=row('تدوير الخريطة مع اتجاه الحركة','يُحفظ التفضيل فقط حالياً؛ لم يتم بعد ربط البوصلة وتدوير الخريطة.');const fc=add('input',{type:'checkbox','data-pref':'followHeading'},fr);fc.checked=!!prefs.followHeading;fc.addEventListener('change',()=>{prefs.followHeading=fc.checked;save()});
  const nr=row('الوضع الليلي للخريطة','يُحفظ التفضيل فقط؛ تغيير شكل البلاطات يحتاج مزود خرائط ليلياً.');const nc=add('select',{'data-pref':'nightMode'},nr);[['auto','تلقائي'],['light','نهاري'],['dark','ليلي']].forEach(it=>nc.appendChild(option(it[0],it[1],prefs.nightMode)));nc.value=prefs.nightMode;nc.addEventListener('change',()=>{prefs.nightMode=nc.value;save()});
  const actions=add('div',{class:'mwms-actions'},sheet);
  const test=add('button',{type:'button',class:'mwms-secondary'},actions,'اختبار الصوت');
  test.addEventListener('click',()=>window.MeshwariMapSettings.speak(prefs.language==='ar'?'هذا اختبار للتوجيه الصوتي في مشواري':'This is a Meshwari voice guidance test.'));
  const close=add('button',{type:'button',class:'mwms-primary'},actions,'حفظ وإغلاق');
  close.addEventListener('click',()=>{save();panel.classList.remove('open')});
  btn.addEventListener('click',()=>{panel.classList.add('open');});
  panel.addEventListener('click',e=>{if(e.target===panel)panel.classList.remove('open')});
  document.addEventListener('keydown',e=>{if(e.key==='Escape')panel.classList.remove('open')});
  applyOrientation();
 }
 async function applyOrientation(){
  if(prefs.orientation==='auto')return;
  try{if(screen.orientation&&screen.orientation.lock)await screen.orientation.lock(prefs.orientation);else throw new Error('unsupported')}
  catch(e){console.info('Screen orientation lock is unavailable until the app is installed or device permits it.',e)}
 }
 window.MeshwariMapSettings={
  get:()=>({...prefs}),
  formatDistance(meters){const m=Math.max(0,Number(meters)||0);if(prefs.distanceUnit==='m')return Math.round(m)+' م';if(prefs.distanceUnit==='mi')return (m/1609.344).toFixed(1)+' ميل';return (m/1000).toFixed(m<1000?2:1)+' كم'},
  speak(message){if(!prefs.voice||!('speechSynthesis'in window))return false;try{speechSynthesis.cancel();const u=new SpeechSynthesisUtterance(String(message||''));u.lang=prefs.voiceLanguage; speechSynthesis.speak(u);return true}catch(e){return false}},
  applyOrientation
 };
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',build,{once:true});else build();
})();

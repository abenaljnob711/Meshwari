(function(){
'use strict';
const KEY='mw_appearance_v1';
const P={
 base:['#1e2a4a','#26385f','#60a5fa','#ffffff','#172033'],
 white:['#344054','#475467','#667085','#ffffff','#1d2939'],
 red:['#7f1d1d','#991b1b','#dc2626','#ffffff','#301010'],
 blue:['#123b75','#1d4f91','#2563eb','#ffffff','#10233f'],
 green:['#14532d','#166534','#16a34a','#ffffff','#163322'],
 purple:['#4c1d95','#5b21b6','#7c3aed','#ffffff','#2e1850'],
 orange:['#7c2d12','#9a3412','#ea580c','#ffffff','#3b2115']
};
const names={base:'الأساسي (كحلي وأخضر)',white:'أبيض',red:'أحمر',blue:'أزرق',green:'أخضر',purple:'بنفسجي',orange:'برتقالي'};
let s={palette:'base',mode:localStorage.getItem('mw_theme')||'dark'};
try{s=Object.assign(s,JSON.parse(localStorage.getItem(KEY)||'{}'))}catch(e){}
if(!P[s.palette])s.palette='base';
if(!['light','dark'].includes(s.mode))s.mode='light';
function save(){localStorage.setItem(KEY,JSON.stringify(s));localStorage.setItem('mw_theme',s.mode)}
function apply(){
 const p=P[s.palette]||P.base,d=s.mode==='dark';
 const isAdmin=document.title.includes('إدارة مشواري')||location.pathname.endsWith('/admin.html');
 const v={
  navy:d&&isAdmin?'#020d1b':p[0],navy2:d&&isAdmin?'#09283e':p[1],green:p[2],active:'#10b981',
  bg:d?(isAdmin?'#020d1b':'#0d1412'):p[3],card:d?(isAdmin?'#071b2c':'#15201c'):p[3],
  fg:d?(isAdmin?'#f4f8ff':'#f3f4f6'):p[4],heading:d?(isAdmin?'#f4faff':'#f3f4f6'):p[0],
  muted:d?(isAdmin?'#b6c9d7':'#aab7ca'):'#667085',line:d?(isAdmin?'#1c6178':'#263831'):'#e5e7eb',
  greenSoft:d?(isAdmin?'#0b3448':'#143628'):'#dcfce7'
 };
 const root=document.documentElement;
 Object.entries(v).forEach(([k,x])=>root.style.setProperty('--mw-'+k,x));
 [
  ['--bg',v.bg],['--card',v.card],['--fg',v.fg],['--muted',v.muted],
  ['--green',v.active],['--accent',v.green],['--primary',v.green],
  ['--green-dark',v.active],['--primary-dark',v.green],
  ['--green-soft',v.greenSoft],['--primary-soft',v.greenSoft],
  ['--border',v.line],['--line',v.line],['--surface',v.card],
  ['--soft',v.bg],['--navy',v.navy],['--navy2',v.navy2],
  ['--header-bg',v.navy],['--gold',v.active],['--cyan',v.green]
 ].forEach(([k,x])=>root.style.setProperty(k,x));
 root.dataset.mwMode=s.mode;root.dataset.mwPalette=s.palette;
 document.body.dataset.theme=s.mode;
 document.body.style.setProperty('background',v.bg,'important');
 document.body.style.setProperty('color',v.fg,'important');
 const meta=document.querySelector('meta[name="theme-color"]');if(meta)meta.content=v.navy;
 const themeBtn=document.getElementById('themeBtn');if(themeBtn)themeBtn.textContent=d?'☀':'☾';
}
const css=`
body{background:var(--mw-bg)!important;color:var(--mw-fg)!important}
.wrap,main#app{background:var(--mw-bg)!important;color:var(--mw-fg)!important}
.mw-card,.trip-card,.notif-card,.profile-card,.account-menu-list,.vehicle-slide-card,.trip-type-card{background:var(--mw-card)!important;color:var(--mw-fg)!important;border-color:var(--mw-line)!important}
.section-title-row h3,.account-page-heading,.pickup-main,.chat-title,.vehicle-name,.trip-type-title,.profile-name{color:var(--mw-heading)!important}
.muted,.pickup-sub,.chat-sub,.vehicle-desc,.trip-type-sub{color:var(--mw-muted)!important}
.passenger-bottom-nav{background:var(--mw-card)!important;border-color:var(--mw-line)!important}
.passenger-nav-btn{color:var(--mw-muted)!important}
.passenger-nav-btn.active{background:#10b981!important;color:#fff!important}
.btn-trip-main,.dest-new-btn,.chat-now-btn,.count-pill,.vehicle-tag-pill,.verified-pill,.mw-map-settings button{background:var(--mw-green)!important;color:#fff!important}
.vehicle-slide-card.active,.trip-type-card.active{border-color:#10b981!important;background:var(--mw-greenSoft)!important}
input:not([type=file]),select,textarea{background:var(--mw-card)!important;color:var(--mw-fg)!important;border-color:var(--mw-line)!important}
.top-mini-btn{background:var(--mw-card)!important;color:var(--mw-fg)!important;border-color:var(--mw-line)!important}
.mw-app-drawer{background:var(--mw-navy)!important;color:#fff!important}
.mw-app-drawer button{background:var(--mw-navy2)!important;color:#fff!important;border-color:#ffffff22!important}
.mw-app-drawer .mw-app-drawer-head button{background:transparent!important}
.mw-map-settings{background:var(--mw-bg)!important;color:var(--mw-fg)!important}
.mw-map-settings h2{color:var(--mw-heading)!important}
.account-menu-item{background:var(--mw-card)!important;color:var(--mw-fg)!important}
.account-menu-item.danger-item{background:var(--danger-soft,#fee2e2)!important;color:#dc2626!important}
.notice{color:var(--mw-fg)}
header,.admin-sidebar,.side-brand{background:var(--mw-navy)!important;color:#fff!important}
.workspace-top h2,.admin-main h2,.side-caption{color:var(--mw-heading)!important}
.side-link.active,.side-link:hover{background:var(--mw-navy2)!important}
.primary,.gold,.mw-trip-next,.mw-stop-action{background:var(--mw-green)!important;color:#fff!important}
.card,.mw-trip-sheet,.admin-map-hero{background:var(--mw-card)!important;color:var(--mw-fg)!important}
#mwDriverDrawer{position:fixed;z-index:2147482000;top:0;right:0;bottom:0;width:min(82vw,330px);padding:20px;background:var(--mw-navy);color:white;transform:translateX(110%);transition:transform .2s;display:flex;flex-direction:column;gap:10px;box-shadow:-8px 0 30px #0003}
#mwDriverDrawer.open{transform:translateX(0)}
#mwDriverDrawer button,#mwDriverDrawerOpen{background:var(--mw-navy2);color:white;padding:14px;border-radius:12px;text-align:right}
#mwDriverDrawer .mw-driver-drawer-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:20px}
#mwDriverDrawerOpen{position:fixed;z-index:2147481000;top:12px;right:12px;width:48px;height:48px;padding:0;text-align:center;font-size:22px;box-shadow:0 2px 10px #0003}
#mwDriverMapSettingsPage{position:fixed;inset:0;z-index:2147482500;overflow:auto;background:var(--mw-bg);color:var(--mw-fg);padding:24px 16px}
#mwDriverMapSettingsPage button{background:var(--mw-green);color:white;padding:13px;border-radius:12px;width:100%;margin:10px 0}
#mwAppearancePage{position:fixed;inset:0;z-index:2147483000;overflow:auto;background:var(--mw-bg);color:var(--mw-fg);padding:20px 16px;font-family:Tahoma,Arial}
#mwAppearancePage>div{max-width:620px;margin:auto}
#mwAppearancePage h2{color:var(--mw-heading);font-size:22px;margin:18px 0}
#mwAppearancePage .opt{display:flex;align-items:center;gap:12px;width:100%;text-align:right;background:var(--mw-card);color:var(--mw-fg);border:1px solid var(--mw-line);padding:13px;margin:8px 0;border-radius:12px}
#mwAppearancePage .opt[aria-pressed=true]{border:2px solid var(--mw-green)}
#mwAppearancePage .sw{width:38px;height:28px;border-radius:7px;background:linear-gradient(90deg,var(--a) 50%,var(--b) 50%)}
#mwAppearancePage .save{width:100%;background:var(--mw-green);color:white;padding:14px;border-radius:12px}
`;
function open(){
 document.getElementById('mwAppearancePage')?.remove();
 const n=document.createElement('section');n.id='mwAppearancePage';n.dir='rtl';
 let h='<div><button class="opt" id="mwBack">← رجوع</button><h2>لون التطبيق</h2>';
 Object.keys(P).forEach(k=>{const p=P[k];h+='<button class="opt" data-p="'+k+'" aria-pressed="'+(s.palette===k)+'"><span class="sw" style="--a:'+p[0]+';--b:'+p[2]+'"></span>'+names[k]+'</button>'});
 h+='<h2>الوضع</h2><button class="opt" data-m="light" aria-pressed="'+(s.mode==='light')+'">☀️ الوضع الفاتح</button><button class="opt" data-m="dark" aria-pressed="'+(s.mode==='dark')+'">🌙 الوضع الداكن</button><button class="save" id="mwSave">حفظ الاختيار</button></div>';
 n.innerHTML=h;document.body.appendChild(n);
 n.querySelectorAll('[data-p]').forEach(b=>b.onclick=()=>{s.palette=b.dataset.p;save();n.querySelectorAll('[data-p]').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));apply()});
 n.querySelectorAll('[data-m]').forEach(b=>b.onclick=()=>{s.mode=b.dataset.m;save();n.querySelectorAll('[data-m]').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));apply()});
 n.querySelector('#mwBack').onclick=()=>n.remove();
 n.querySelector('#mwSave').onclick=()=>{save();apply();n.remove()};
}
function add(parent,cls){
 if(!parent||parent.querySelector('[data-mw-appearance]'))return;
 const b=document.createElement('button');b.type='button';b.dataset.mwAppearance='1';b.textContent='لون التطبيق والوضع';b.className=cls||'';b.onclick=open;parent.appendChild(b);
}
function mountDriverDrawer(){
 if(!(document.getElementById('driverHomeMap')||document.getElementById('passengerMap')))return;
 if(!document.getElementById('mwDriverDrawer')&&!document.getElementById('passengerDrawer')&&!document.getElementById('adminSidebar')){
  const d=document.createElement('aside');d.id='mwDriverDrawer';d.dir='rtl';
  d.innerHTML='<div class="mw-driver-drawer-head"><b>مشواري</b><button type="button" id="mwDriverDrawerClose">✕</button></div><button type="button" id="mwDriverMapSettings">إعدادات الخريطة</button><button type="button" id="mwDriverAppearance">لون التطبيق والوضع</button>';
  const b=document.createElement('button');b.id='mwDriverDrawerOpen';b.type='button';b.textContent='☰';b.setAttribute('aria-label','فتح القائمة');document.body.appendChild(b);document.body.appendChild(d);
  b.onclick=()=>d.classList.add('open');d.querySelector('#mwDriverDrawerClose').onclick=()=>d.classList.remove('open');
  d.querySelector('#mwDriverAppearance').onclick=()=>{d.classList.remove('open');open()};
  d.querySelector('#mwDriverMapSettings').onclick=()=>{d.classList.remove('open');let p=document.getElementById('mwDriverMapSettingsPage');if(!p){p=document.createElement('section');p.id='mwDriverMapSettingsPage';p.dir='rtl';p.innerHTML='<button type="button" id="mwDriverMapBack">← رجوع إلى الخريطة</button><h2>إعدادات الخريطة</h2><p>تحديث موقعك أثناء استخدام الخريطة.</p><button type="button" id="mwDriverLocate">تحديث موقعي الحالي</button>';document.body.appendChild(p);p.querySelector('#mwDriverMapBack').onclick=()=>p.remove();p.querySelector('#mwDriverLocate').onclick=()=>window.centerDriverHomeMap?.()}};
 }
}
function mount(){
 mountDriverDrawer();
 if(!document.getElementById('mwAppearanceStyle')){const st=document.createElement('style');st.id='mwAppearanceStyle';st.textContent=css;document.head.appendChild(st)}
 apply();
 const themeBtn=document.getElementById('themeBtn');
 if(themeBtn)themeBtn.onclick=()=>{s.mode=s.mode==='light'?'dark':'light';save();apply()};
 const pd=document.getElementById('passengerDrawer');
 if(pd&&!pd.querySelector('[data-mw-appearance]')){
  const b=document.createElement('button');b.type='button';b.dataset.mwAppearance='1';b.textContent='لون التطبيق والوضع';b.onclick=()=>{togglePassengerDrawer(false);open()};
  const map=[...pd.querySelectorAll('button')].find(x=>x.textContent.includes('إعدادات الخريطة'));
  if(map)map.after(b);else{const back=pd.querySelector('.mw-drawer-back');pd.insertBefore(b,back||null)}
 }
 const an=document.querySelector('#adminSidebar .side-nav');
 if(an&&!an.querySelector('[data-mw-appearance]')){
  const b=document.createElement('button');b.type='button';b.className='side-link';b.dataset.mwAppearance='1';
  b.innerHTML='<span class="side-icon">◐</span><span>لون التطبيق والوضع</span><span class="side-arrow">‹</span>';b.onclick=open;
  const map=[...an.querySelectorAll('.side-link')].find(x=>x.textContent.includes('إعدادات الخريطة')||x.textContent.includes('Map settings'));
  if(map)map.after(b);else an.appendChild(b);
 }
 add(document.getElementById('settingsPanel'),'primary w-full mt-2');
}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount);else mount();
new MutationObserver(mount).observe(document.documentElement,{childList:true,subtree:true});
window.mwOpenAppearanceSettings=open;
})();
/* Admin palette follows the selected mode; dark is the default, light only on explicit choice. */
html[data-mw-mode="dark"] body .stat-card,
html[data-mw-mode="dark"] body .work-panel,
html[data-mw-mode="dark"] body .rail-card,
html[data-mw-mode="dark"] body .directory-tools,
html[data-mw-mode="dark"] body .directory-list>article{
 background:linear-gradient(145deg,#0b2638,#071a2b)!important;color:#f4faff!important;border-color:#1c6c82!important;
}
html[data-mw-mode="dark"] body .stat-card small,
html[data-mw-mode="dark"] body .stat-card strong,
html[data-mw-mode="dark"] body .work-panel,
html[data-mw-mode="dark"] body .rail-title,
html[data-mw-mode="dark"] body .quick-card>b{color:#f4faff!important}
html[data-mw-mode="dark"] body .tab,
html[data-mw-mode="dark"] body .directory-filter,
html[data-mw-mode="dark"] body .quick-card button,
html[data-mw-mode="dark"] body .directory-back{background:#092b43!important;color:#dff6ff!important;border:1px solid #1b6a82!important}
html[data-mw-mode="dark"] body .directory-filter.active,
html[data-mw-mode="dark"] body button.primary,
html[data-mw-mode="dark"] body .primary{background:#20d978!important;color:#031b19!important;border-color:#7affb5!important}
html[data-mw-mode="light"] body .stat-card,
html[data-mw-mode="light"] body .work-panel,
html[data-mw-mode="light"] body .rail-card,
html[data-mw-mode="light"] body .directory-tools,
html[data-mw-mode="light"] body .directory-list>article{
 background:#fff!important;color:#172033!important;border-color:#e5e7eb!important;
}
html[data-mw-mode="light"] body .tab,
html[data-mw-mode="light"] body .directory-filter,
html[data-mw-mode="light"] body .quick-card button,
html[data-mw-mode="light"] body .directory-back{background:#f5f8fc!important;color:#172033!important;border:1px solid #dce5ee!important}
html[data-mw-mode="light"] body .directory-filter.active,
html[data-mw-mode="light"] body button.primary,
html[data-mw-mode="light"] body .primary{background:#10b981!important;color:#fff!important}

/* Meshwari map & navigation preferences — shared by passenger, driver and admin. */
(function(){
 'use strict';
 const KEY='mw_map_preferences_v1';
 const defaults={orientation:'auto',view:'2d',language:'ar',voice:true,voiceLanguage:'ar-YE',distanceUnit:'km',followHeading:false,nightMode:'auto'};
 let previewMap=null,heading=0,headingHandler=null,previewMarker=null;
 const read=()=>{try{const stored=JSON.parse(localStorage.getItem(KEY)||'{}');return {...defaults,...stored,language:stored.language||localStorage.getItem('mw_lang')||localStorage.getItem('mw_admin_lang')||defaults.language}}catch(_){return {...defaults,language:localStorage.getItem('mw_lang')||localStorage.getItem('mw_admin_lang')||defaults.language}}};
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
  const selectRow=(labelText,help,key,items)=>{const r=row(labelText,help),s=add('select',{'data-pref':key},r);items.forEach(it=>s.appendChild(option(it[0],it[1],prefs[key],it[2])));s.value=prefs[key];s.addEventListener('change',()=>{prefs[key]=s.value;save();if(key==='orientation')applyOrientation();if(key==='view'){if(prefs.view==='3d')open3DPreview();else close3DPreview()}if(key==='language')applyLanguage();});return s};
  selectRow('اتجاه الشاشة','تدوير الشاشة عمودياً أو أفقياً عند دعم الجهاز والتطبيق','orientation',[['auto','تلقائي'],['portrait','عمودي'],['landscape','أفقي']]);
  selectRow('منظور الخريطة','عرض ثلاثي الأبعاد تجريبي بمبانٍ بارزة عبر OpenFreeMap؛ يعتمد على اتصال الإنترنت وتغطية بيانات المباني.','view',[['2d','ثنائي الأبعاد'],['3d','ثلاثي الأبعاد']]);
  selectRow('لغة التطبيق وأسماء الأماكن','تبديل لغة الواجهات المدعومة بين العربية والإنجليزية.','language',[['ar','العربية'],['en','English']]);
  const vr=row('التوجيه الصوتي','تشغيل أو إيقاف نطق التعليمات التي يرسلها التطبيق');const vc=add('input',{type:'checkbox','data-pref':'voice'},vr);vc.checked=!!prefs.voice;vc.addEventListener('change',()=>{prefs.voice=vc.checked;save()});
  selectRow('لغة الصوت','لغة النطق عبر محرك الصوت المتاح في الهاتف','voiceLanguage',[['ar-YE','العربية'],['en-US','English']]);
  selectRow('وحدة المسافة','اختر طريقة عرض المسافات في الأجزاء المرتبطة بإعدادات الخريطة.','distanceUnit',[['km','كيلومتر'],['m','متر'],['mi','ميل']]);
  const fr=row('تدوير الخريطة مع اتجاه الحركة','يستخدم بوصلة الجهاز أو اتجاه GPS عند توفره؛ قد يتطلب إذن مستشعر الاتجاه.');const fc=add('input',{type:'checkbox','data-pref':'followHeading'},fr);fc.checked=!!prefs.followHeading;fc.addEventListener('change',()=>{prefs.followHeading=fc.checked;save();if(fc.checked)enableHeading();else if(previewMap)previewMap.easeTo({bearing:0})});
  const nr=row('الوضع الليلي للخريطة','يُحفظ التفضيل فقط؛ تغيير شكل البلاطات يحتاج مزود خرائط ليلياً.');const nc=add('select',{'data-pref':'nightMode'},nr);[['auto','تلقائي'],['light','نهاري'],['dark','ليلي']].forEach(it=>nc.appendChild(option(it[0],it[1],prefs.nightMode)));nc.value=prefs.nightMode;nc.addEventListener('change',()=>{prefs.nightMode=nc.value;save()});
  const actions=add('div',{class:'mwms-actions'},sheet);
  const test=add('button',{type:'button',class:'mwms-secondary'},actions,'اختبار الصوت');
  test.addEventListener('click',()=>window.MeshwariMapSettings.speak(prefs.language==='ar'?'هذا اختبار للتوجيه الصوتي في مشواري':'This is a Meshwari voice guidance test.'));
  const close=add('button',{type:'button',class:'mwms-primary'},actions,'حفظ وإغلاق');
  close.addEventListener('click',()=>{save();panel.classList.remove('open')});
  btn.addEventListener('click',()=>{panel.classList.add('open');if(prefs.orientation!=='auto')applyOrientation();});
  panel.addEventListener('click',e=>{if(e.target===panel)panel.classList.remove('open')});
  document.addEventListener('keydown',e=>{if(e.key==='Escape')panel.classList.remove('open')});
  applyOrientation();applyLanguage();if(!window.__mwLanguageObserver){window.__mwLanguageObserver=new MutationObserver(()=>translateDocument());window.__mwLanguageObserver.observe(document.body,{childList:true,subtree:true,characterData:true});}document.addEventListener('click',e=>{if(e.target?.closest?.('#langBtn,#lang')){prefs.language=prefs.language==='ar'?'en':'ar';save();applyLanguage()}},true);if(prefs.followHeading)enableHeading();if(prefs.view==='3d')open3DPreview();
 }
 const translations={
 'مشواري - واجهة الراكب':'Meshwari - Passenger','مشواري - السائق':'Meshwari - Driver','إدارة مشواري':'Meshwari Admin','مشواري':'Meshwari','تهيئة التطبيق':'Initializing app…',
 'الرئيسية':'Home','رحلاتي':'My Trips','حسابي':'My Account','محفظتي':'Wallet','إرسال':'Send','رجوع':'Back','إلغاء':'Cancel','حفظ':'Save','حفظ وإغلاق':'Save & Close','إعدادات الخريطة':'Map Settings','إعدادات الخريطة والملاحة':'Map & Navigation Settings',
 'بوابة السائق':'Driver Portal','مرحبًا بك':'Welcome','السائق':'Driver','جارٍ تحميل حالة الحساب...':'Loading account status…','استقبال الرحلات':'Receive Trips','تحكم في استقبال الرحلات الجديدة':'Control incoming trip requests','جارٍ التحميل...':'Loading…','بيانات الحساب':'Account Details','رقم الهاتف':'Phone Number','نوع السيارة':'Vehicle Type','الموديل':'Model','اللون':'Color','رقم اللوحة':'License Plate','الرحلات':'Trips','الخدمات':'Services','المحفظة':'Wallet','الوثائق والمركبة':'Documents & Vehicle','الدعم والمساعدة':'Help & Support','الإعدادات':'Settings','اللغة':'Language','العربية':'Arabic','المظهر':'Appearance','الوضع الداكن':'Dark Mode','الحساب والأمان':'Account & Security','تحديث بيانات الحساب':'Update Account Details','تسجيل الخروج':'Log Out',
 'طلبات الرحلات المؤكدة':'Confirmed Trip Requests','طلبات التفاوض قبل الرحلة ستظهر هنا. اتفق مع الراكب على الأجرة قبل قبول المشوار.':'Fare negotiation requests appear here. Agree on the fare with the passenger before accepting the trip.',
 'جارٍ تحميل المحادثات...':'Loading conversations…','جارٍ تحميل الطلبات...':'Loading requests…','لا توجد رحلات مؤكدة حالياً':'No confirmed trips right now','لا توجد طلبات تفاوض حالياً':'No fare negotiation requests right now','اسحب للأسفل للتحديث':'Pull down to refresh',
 'الاسم الكامل':'Full Name','رقم البطاقة الشخصية':'National ID Number','رقم الجوال':'Mobile Number','صورة البطاقة — الوجه الأمامي':'ID Card Photo — Front','صورة البطاقة — الوجه الخلفي':'ID Card Photo — Back','إرسال طلب التسجيل':'Submit Registration','لدي حساب — تسجيل الدخول':'I have an account — Log In','طلب رمز الدخول':'Request Login Code','رمز التحقق المكوّن من 6 أرقام':'6-digit verification code','تأكيد الرمز والدخول':'Verify Code & Sign In','إنشاء حساب جديد':'Create New Account',
 'السائقون المتاحون بالقرب منك':'Available Drivers Nearby','تظهر هوية السائق باسم مستعار قبل الموافقة.':'The driver is shown by a nickname before accepting.','لا يوجد سائق متاح حالياً. حاول مرة أخرى بعد قليل.':'No drivers are available right now. Please try again shortly.','تحديث السائقين':'Refresh Drivers','محادثة مع سائق قريب':'Chat with a Nearby Driver','تأكيد السعر وطلب المشوار':'Confirm Fare & Request Ride','إلغاء المحادثة':'Cancel Chat','جارٍ تحميل سجل الرحلات من الخادم...':'Loading trip history from server…','لا توجد رحلات مسجلة في حسابك حتى الآن.':'No trips have been recorded on your account yet.',
 'من:':'From:','إلى:':'To:','السائق:':'Driver:','الأجرة:':'Fare:','الراكب:':'Passenger:','الوجهة:':'Destination:','قبول الرحلة':'Accept Trip','وصلت إلى الراكب':'I Have Arrived','بدء الرحلة':'Start Trip','إنهاء الرحلة':'Finish Trip','عرض الرسائل':'View Messages','إرسال الأجرة':'Send Fare',
 'لوحة إشراف مستقلة':'Independent Admin Dashboard','القائمة الرئيسية':'Main Menu','مركز الإدارة والتحكم':'Admin Control Center','نظرة عامة على العمليات':'Operations Overview','النظام متصل':'System Online','خريطة العمليات':'Operations Map','مباشر عند توفر المواقع':'Live when locations are available','جارٍ تحميل مواقع السائقين…':'Loading driver locations…','إجمالي مسجل':'Total Registered','إدارة المنصة':'Platform Management','اختصارات الإدارة':'Admin Shortcuts','طلبات المركبات':'Vehicle Requests','سياسات الاعتماد':'Approval Policies','سجل التدقيق':'Audit Log','الصلاحيات الممنوحة':'Assigned Permissions','مدير مفوض':'Delegated Admin','لوحة المدير المفوض':'Delegated Admin Dashboard','مرحباً بك في إدارة مشواري':'Welcome to Meshwari Admin','لوحة تحكم المدير':'Administrator Dashboard','اسم المستخدم':'Username','كلمة المرور (12 حرفاً على الأقل)':'Password (at least 12 characters)','الصلاحيات':'Permissions','إنشاء مدير مفوض':'Create Delegated Admin','نشط':'Active','موقوف':'Disabled','إدارة واتساب':'WhatsApp Management','إصدار OTP':'Issue OTP','حفظ الصلاحيات':'Save Permissions','تفعيل':'Enable','لا يوجد مديرون مفوضون بعد':'No delegated administrators yet','إعدادات إرسال رمز التفعيل عبر واتساب':'WhatsApp Activation Code Settings','تفعيل الإرسال التلقائي':'Enable Automatic Sending','حفظ الإعدادات':'Save Settings','إصدار رمز تفعيل':'Issue Activation Code','لا توجد حسابات معتمدة':'No approved accounts','العودة إلى لوحة الإدارة':'Back to Dashboard','الكل':'All','بانتظار الاعتماد':'Pending Approval','معتمد':'Approved','مغلق':'Closed','إرفاق/إعادة رفع مستند':'Attach / Re-upload Document','اعتماد التحقق':'Approve Verification','تم إخفاء البيانات الشخصية':'Personal data has been anonymized','نوع المستند':'Document Type','اختر الصورة':'Choose Image','رفع المستند':'Upload Document',
 'موقع الانطلاق':'Pickup Location','تحديد وجهة الوصول':'Set Destination','إضافة نقطة توقف':'Add Stop','التالي':'Next','أنت هنا':'You are here','الموقع الحالي':'Current Location','الموقع الحالي • المكلا، حضرموت، الشحر':'Current location • Mukalla, Hadramout, Ash Shihr','اختر نوع المركبة':'Choose Vehicle Type','تاكسي':'Taxi','فوكسي':'Foxy','باص صغير':'Minibus','باص 25 راكب':'25-seat Bus','تحديث':'Refresh','بحث':'Search','تأكيد':'Confirm','تم الحفظ':'Saved','لا توجد نتائج':'No results','اتصل بالسائق':'Call Driver','مراسلة السائق':'Message Driver',
 'اتجاه الشاشة':'Screen Orientation','تدوير الشاشة عمودياً أو أفقياً عند دعم الجهاز والتطبيق':'Rotate the screen when supported by the device and app','تلقائي':'Auto','عمودي':'Portrait','أفقي':'Landscape','منظور الخريطة':'Map View','عرض ثلاثي الأبعاد تجريبي بمبانٍ بارزة عبر OpenFreeMap؛ يعتمد على اتصال الإنترنت وتغطية بيانات المباني.':'3D buildings via OpenFreeMap; requires internet and building data coverage.','ثنائي الأبعاد':'2D','ثلاثي الأبعاد':'3D','لغة التطبيق وأسماء الأماكن':'App Language & Place Names','العربية':'Arabic','English':'English','التوجيه الصوتي':'Voice Guidance','تشغيل أو إيقاف نطق التعليمات التي يرسلها التطبيق':'Turn spoken navigation instructions on or off','لغة الصوت':'Voice Language','لغة النطق عبر محرك الصوت المتاح في الهاتف':'Speech language provided by your device','وحدة المسافة':'Distance Unit','اختر طريقة عرض المسافات في الأجزاء المرتبطة بإعدادات الخريطة.':'Choose how distances are displayed in supported map features.','كيلومتر':'Kilometers','متر':'Meters','ميل':'Miles','تدوير الخريطة مع اتجاه الحركة':'Rotate Map with Direction of Travel','يستخدم بوصلة الجهاز أو اتجاه GPS عند توفره؛ قد يتطلب إذن مستشعر الاتجاه.':'Uses the device compass or GPS heading when available; sensor permission may be required.','الوضع الليلي للخريطة':'Map Night Mode','يُحفظ التفضيل فقط؛ تغيير شكل البلاطات يحتاج مزود خرائط ليلياً.':'Preference is saved; changing map tile appearance requires a night-style map provider.','نهاري':'Day','ليلي':'Night','اختبار الصوت':'Test Voice','حفظ وإغلاق':'Save & Close'
 };
 Object.assign(translations,{
 'تطبيق النقل الذكي':'Smart Transport App','اختر نوع الحساب للتسجيل':'Choose account type','أنا راكب':'I am a passenger','أنا سائق':'I am a driver',
 'طلبك قيد المراجعة. ستتواصل معك الإدارة.':'Your application is under review. The administration will contact you.',
 'طلب رمز من الإدارة':'Request a code from administration','تأكيد الدخول':'Verify and sign in','رمز الدخول المكوّن من 6 أرقام':'6-digit access code',
 'التوفر للرحلات':'Trip availability','السعر التقديري':'Estimated fare','طلب تاكسي':'Request a taxi','استقبال الرحلات':'Receive trip requests',
 'تشغيل استقبال الرحلات':'Start receiving trips','إيقاف استقبال الرحلات':'Stop receiving trips','طلب تغيير السيارة':'Request vehicle change',
 'السيارة الجديدة لا تستخدم في الرحلات حتى تعتمدها الإدارة. تبقى بيانات السيارة السابقة محفوظة في سجل المركبات.':'The new vehicle cannot be used for trips until approved by administration. Your previous vehicle remains in your vehicle history.',
 'إرسال طلب تغيير السيارة':'Submit vehicle change request','تم إرسال طلب تغيير السيارة. انتظر اعتماد الإدارة.':'Vehicle change request submitted. Wait for administration approval.',
 'لديك طلب سيارة قيد المراجعة':'You already have a vehicle request under review','سجل المركبات':'Vehicle history','السيارة الحالية':'Current vehicle',
 'بانتظار اعتماد الإدارة':'Awaiting administration approval','بانتظار الاعتماد':'Pending approval','معتمدة':'Approved','مرفوضة':'Rejected',
 'سبب الرفض':'Rejection reason','تاريخ الطلب':'Request date','لا يوجد سجل مركبات بعد':'No vehicle history yet',
 'سجل الدخول أولاً':'Please sign in first','أدخل اللون كما يظهر في صورة السيارة ووثائقها.':'Enter the vehicle color as shown in its photo and documents.',
 'رابط صورة السيارة (اختياري)':'Vehicle photo URL (optional)','الحساب مغلق أو موقوف':'Account closed or suspended',
 'صورة البطاقة الشخصية - الوجه الأمامي':'National ID — front side','صورة البطاقة الشخصية - الوجه الخلفي':'National ID — back side',
 'صور وثائق السيارة (يمكن إرفاق حتى 3 صور)':'Vehicle documents (up to 3 images)','صورة سيلفي واضحة للسائق':'Clear driver selfie',
 'صورة السيارة نفسها':'Photo of the vehicle','يمكنك التقاط صورة بالكاميرا أو اختيار صورة محفوظة في الجوال':'Take a photo with the camera or choose an image saved on your phone',
 'فتح الكاميرا':'Open camera','تحميل ملف من المعرض':'Choose from gallery','تم اختيار الملفات':'Files selected',
 'أكمل جميع الصور المطلوبة قبل إرسال الطلب':'Complete all required images before submitting','جارٍ تجهيز الصور وإرسال الطلب...':'Preparing images and submitting…',
 'الرحلات والطلبات':'Trips & Requests','الطلبات والرحلات':'Trips and Requests','محادثات التفاوض':'Fare Negotiations',
 'طلبات الرحلات المؤكدة':'Confirmed Trip Requests','طلبات التفاوض قبل الرحلة ستظهر هنا. اتفق مع الراكب على الأجرة قبل قبول المشوار.':'Pre-trip negotiation requests appear here. Agree on the fare with the passenger before accepting the trip.',
 'لا توجد رحلات مؤكدة حالياً':'No confirmed trips right now','لا توجد طلبات تفاوض حالياً':'No fare negotiation requests right now',
 'الراكب:':'Passenger:','السائق:':'Driver:','الوجهة:':'Destination:','الأجرة:':'Fare:','المسافة:':'Distance:',
 'قبول الرحلة':'Accept trip','وصلت إلى الراكب':'Arrived at passenger','بدء الرحلة':'Start trip','إنهاء الرحلة':'Complete trip',
 'ابدأ الملاحة إلى الوجهة':'Start navigation to destination','الملاحة الصوتية':'Voice navigation','جارٍ تجهيز المسار...':'Preparing route…',
 'تم تحديث المسار':'Route updated','اتبع المسار الأزرق':'Follow the blue route','الآن:':'Now:','بعد قليل،':'In a moment,',
 'مركز الإدارة والتحكم':'Administration & Control Center','لوحة إشراف مستقلة':'Independent Administration Dashboard',
 'القائمة الرئيسية':'Main Menu','نظرة عامة على العمليات':'Operations Overview','النظام متصل':'System Online',
 'خريطة العمليات':'Operations Map','مباشر عند توفر المواقع':'Live when locations are available','جارٍ تحميل مواقع السائقين…':'Loading driver locations…',
 'إجمالي مسجل':'Total Registered','إدارة المنصة':'Platform Management','اختصارات الإدارة':'Administration Shortcuts',
 'طلبات المركبات':'Vehicle Requests','سياسات الاعتماد':'Approval Policies','سجل التدقيق':'Audit Log','الصلاحيات الممنوحة':'Assigned Permissions',
 'مدير مفوض':'Delegated Administrator','لوحة المدير المفوض':'Delegated Administrator Dashboard','مرحباً بك في إدارة مشواري':'Welcome to Meshwari Administration',
 'لوحة تحكم المدير':'Administrator Dashboard','اسم المستخدم':'Username','كلمة المرور':'Password','كلمة المرور الجديدة':'New password',
 'تأكيد كلمة المرور':'Confirm password','تغيير كلمة المرور':'Change password','كلمة المرور الحالية':'Current password',
 'إنشاء مدير مفوض':'Create delegated administrator','حفظ الصلاحيات':'Save permissions','إصدار رمز تفعيل':'Issue activation code',
 'لا توجد حسابات معتمدة':'No approved accounts','العودة إلى لوحة الإدارة':'Back to administration dashboard',
 'الكل':'All','بانتظار الاعتماد':'Pending approval','معتمد':'Approved','مغلق':'Closed','إرفاق/إعادة رفع مستند':'Attach / re-upload document',
 'اعتماد التحقق':'Approve verification','تم إخفاء البيانات الشخصية':'Personal data anonymized','نوع المستند':'Document type',
 'اختر الصورة':'Choose image','رفع المستند':'Upload document','المديرون والصلاحيات':'Managers & Permissions','إصدار الرموز':'Issue Codes',
 'واتساب OTP':'WhatsApp OTP','إعدادات واتساب':'WhatsApp Settings','إدارة إعدادات واتساب':'Manage WhatsApp settings',
 'تفعيل الإرسال التلقائي':'Enable automatic sending','حفظ الإعدادات':'Save settings','إصدار رمز':'Issue code',
 'رمز تأكيد المستخدم':'User verification code','انسخ الرمز واحفظه الآن؛ لن يظهر مرة أخرى.':'Copy and save this code now; it will not be shown again.',
 'حفظت الرمز والمتابعة':'Saved — continue','تعذر الاتصال بالخادم.':'Could not connect to the server.',
 'حدث خطأ، حاول مرة أخرى':'An error occurred. Please try again.','يرجى انتظار اعتماد الإدارة':'Please wait for administration approval',
 'تسجيل الخروج':'Sign out','إلغاء القفل الإضافي':'Disable additional lock','استعادة ضبط المصنع':'Factory reset',
 'سيتم تسجيل خروجك ومسح بيانات التطبيق المحلية من هذا الجهاز فقط.':'This will sign you out and clear local app data on this device only.',
 'هل تريد استعادة ضبط المصنع على هذا الجهاز؟':'Do you want to factory reset this device?',
 'تم مسح بيانات التطبيق من هذا الجهاز. يمكنك تسجيل الدخول مجدداً.':'App data cleared from this device. You can sign in again.',
 'طريقة قفل لوحة الإدارة':'Administration lock method','افتح لوحة الإدارة':'Unlock administration',
 'ارسم نمط الحماية للمتابعة.':'Draw your security pattern to continue.','مسح النمط':'Clear pattern',
 'إظهار كلمة المرور':'Show password','إخفاء كلمة المرور':'Hide password','نسخ الرمز':'Copy code','تم النسخ':'Copied',
 'لا توجد سجلات':'No records','لا توجد رحلات':'No trips','لا توجد حسابات':'No accounts',
 'سيتم رفع ملف نصي اصطناعي مؤقت إلى R2 ثم قراءته وحذفه. لن تُستخدم صور هويات. هل تتابع؟':'A temporary synthetic text file will be uploaded to R2, read, and deleted. No identity images will be used. Continue?',
 'نجح اختبار R2: رفع وقراءة وحذف الملف المؤقت.':'R2 test passed: temporary object uploaded, read, and deleted.',
 'فشل اختبار R2. حالة التنظيف: ':'R2 test failed. Cleanup status: ',
 'موقع الانطلاق':'Pickup location','تحديد وجهة الوصول':'Set destination','إضافة نقطة توقف':'Add stop','أنت هنا':'You are here',
 'الموقع الحالي':'Current location','المكلا، حضرموت، الشحر':'Mukalla, Hadramout, Ash Shihr',
 'اختر نوع المركبة':'Choose vehicle type','تاكسي':'Taxi','فوكسي':'Foxy','باص صغير':'Minibus','باص 25 راكب':'25-seat bus',
 'تأكيد السعر وطلب المشوار':'Confirm fare and request trip','محادثة مع سائق قريب':'Chat with a nearby driver',
 'لا يوجد سائق متاح حالياً. حاول مرة أخرى بعد قليل.':'No drivers are available right now. Please try again shortly.',
 'جارٍ تحميل سجل الرحلات من الخادم...':'Loading trip history from server…',
 'لا توجد رحلات مسجلة في حسابك حتى الآن.':'No trips have been recorded on your account yet.',
 'الموقع الحالي • المكلا، حضرموت، الشحر':'Current location • Mukalla, Hadramout, Ash Shihr',
 'الاسم الكامل':'Full name','رقم البطاقة':'ID number','رقم البطاقة الشخصية':'National ID number','رقم الجوال':'Phone number',
 'إرسال طلب التسجيل':'Submit registration','لدي حساب - دخول':'I have an account — Sign in','تأكيد الدخول':'Verify and sign in',
 'طلب رمز من الإدارة':'Request code from administration','جارٍ التحميل...':'Loading…','تم الحفظ':'Saved','حفظ':'Save',
 'تحديث':'Refresh','بحث':'Search','التالي':'Next','رجوع':'Back','إلغاء':'Cancel','تأكيد':'Confirm','إرسال':'Send',
 'الدعم والمساعدة':'Help & Support','الإعدادات':'Settings','حسابي':'My Account','رحلاتي':'My Trips','الرئيسية':'Home','محفظتي':'Wallet'
 });
 Object.assign(translations,{
 'المظهر':'Appearance','التنقل الرئيسي للراكب':'Passenger navigation','سيارات الأجرة المسجلة':'Registered taxis','داخل المدينة':'In the city','مركبات فوكسي المسجلة':'Registered Foxy vehicles','حافلات صغيرة مسجلة':'Registered minibuses','حافلات 25 راكب المسجلة':'Registered 25-seat buses','سعة أكبر':'More seats',
 'خريطة تحديد موقع الانطلاق والوجهة':'Pickup and destination map','اكتب رسالة الاتفاق...':'Write a negotiation message…','مركبة مسجلة':'Registered vehicle','إعادة تحميل الخريطة':'Reload map','جار إعادة تحميل الخريطة':'Reloading map…','تعذر تحميل خرائط الطرق. تحقق من الإنترنت ثم أعد المحاولة.':'Could not load road maps. Check your connection and try again.','خدمة تحديد الموقع غير متاحة على هذا الجهاز.':'Location services are unavailable on this device.','جارٍ تحديد موقعك':'Finding your location…','اسمح للتطبيق بالوصول إلى الموقع من إعدادات الهاتف.':'Allow location access in your phone settings.','انتهت مهلة تحديد الموقع. حاول مرة أخرى.':'Location request timed out. Try again.',
 'يرجى تحديد الوجهة أولاً.':'Please select a destination first.','قيد التنفيذ':'In progress','من:':'From:','إلى:':'To:','متفق عليه':'Agreed','إلى الوجهة:':'to destination:','المستحقات المسجلة على حسابك':'Outstanding amounts on your account','ليست رصيد محفظة':'Not a wallet balance','راكب مشواري':'Meshwari Passenger','الجوال:':'Phone:','غير محدد':'Not specified','المستحقات المسجلة:':'Recorded outstanding amount:','مركز الدعم متاح لخدمتك على مدار الساعة.':'Support is available 24/7.','اسحب للأسفل للتحديث':'Pull down to refresh','أفلت للتحديث':'Release to refresh','يتم التحديث...':'Refreshing…',
 'إنشاء حساب راكب':'Create passenger account','تسجيل الدخول':'Sign in','صورة البطاقة':'ID photo','الوجه الأمامي':'Front side','الوجه الخلفي':'Back side','لدي حساب':'I have an account','طلب رمز الدخول':'Request sign-in code','رمز التحقق المكوّن من':'Verification code containing','أرقام':'digits','بعد طلب الرمز، اطلب من الإدارة إصدار رمز دخول لحسابك.':'After requesting a code, ask administration to issue your sign-in code.','تأكيد الرمز والدخول':'Verify code and sign in','إنشاء حساب جديد':'Create new account','أرفق وجهي البطاقة الشخصية':'Attach both sides of your ID','تعذر قراءة الصورة':'Could not read image','الصورة غير صالحة':'Invalid image','حجم الصورة كبير؛ اختر صورة أصغر':'Image is too large; choose a smaller image','تم استلام طلب التسجيل.':'Registration request received.','تم طلب رمز الدخول.':'Sign-in code requested.','هذا الحساب ليس حساب راكب. استخدم تطبيق السائق إذا كان حسابك للسائق.':'This is not a passenger account. Use the Driver app if this is your driver account.','تعذر تحميل الحساب':'Could not load account',
 'السائقون المتاحون بالقرب منك':'Available drivers nearby','تظهر هوية السائق باسم مستعار قبل الموافقة.':'The driver is shown by a nickname before accepting.','سائق قريب':'Nearby driver','تحديث السائقين':'Refresh drivers','حدد الوجهة أولاً.':'Select a destination first.','جارٍ البحث عن السائقين المتاحين...':'Searching for available drivers…','تم الاتفاق على الأجرة':'Fare agreed','بانتظار الاتفاق':'Awaiting agreement','الأجرة المتفق عليها:':'Agreed fare:','اكتب رسالة للسائق...':'Write a message to the driver…','إلغاء المحادثة':'Cancel chat','تم إرسال طلب الرحلة للسائق':'Trip request sent to driver','اختر سائقاً قريباً وابدأ محادثة الاتفاق على الأجرة قبل تأكيد المشوار.':'Choose a nearby driver and agree on the fare before confirming the trip.','بانتظار قبول السائق':'Waiting for driver acceptance','وافق السائق':'Driver accepted','وصل السائق':'Driver arrived','الرحلة جارية':'Trip in progress','مكتملة':'Completed','ملغاة':'Cancelled','رحلة':'Trip','لم يحدد بعد':'Not set yet','إلغاء الطلب':'Cancel request','هل تريد إلغاء طلب الرحلة؟':'Do you want to cancel the trip request?','لا يعرض النظام حالياً رصيداً مالياً للراكب من واجهة الخادم؛ هذه قيمة المستحقات فقط وليست رصيد محفظة.':'The server currently does not expose a passenger wallet balance; this is an outstanding amount, not a wallet balance.',
 'لفين وجهتك ؟':'Where are you going?','موقع الانطلاق':'Pickup location','جارٍ تحديد موقعك...':'Finding your location…','حدد وجهة الوصول':'Set destination','إضافة نقطة توقف':'Add a stop','اختر نوع السيارة':'Choose a vehicle','مرّر يميناً ويساراً':'Swipe left and right','أنواع السيارات المتاحة':'Available vehicle types','سيارة سيدان':'Sedan','اقتصادية':'Economy','سيارة دفع رباعي':'SUV','دفع رباعي':'SUV','سيارة عائلية':'Family car','عائلية':'Family','مساحة أكبر':'More space','سيارة فاخرة':'Luxury car','فاخرة':'Luxury','اختر البطاقة المناسبة لعرض السائقين المتاحين من هذا النوع':'Choose a vehicle card to view available drivers of this type','خريطة موقع السائق':'Driver location map','التنقل الرئيسي':'Main navigation','تعذر تحديد اسم الموقع':'Could not identify location','جارٍ تحديد اسم موقعك...':'Finding your location name…','جارٍ تحديد اسم الوجهة...':'Finding destination name…','اضغط على الخريطة لتحديد موقع الانطلاق':'Tap the map to set your pickup location','اضغط على الخريطة لتحديد وجهة الوصول':'Tap the map to set your destination','حدد وجهة الوصول أولاً، ثم أضف نقطة التوقف':'Set the destination first, then add a stop','اضغط على الخريطة لتحديد نقطة التوقف':'Tap the map to set a stop','نقطة توقف':'Stop','موقع محدد':'Location selected','حذف نقطة التوقف':'Remove stop','حدد موقع الانطلاق ووجهة الوصول أولاً':'Set pickup and destination first',
 'تعذر تحميل مكتبة الخريطة. تحقق من اتصال الإنترنت.':'Could not load the map library. Check your internet connection.','الاتصال بطيء: ستظهر أجزاء الخريطة المحفوظة، ويمكنك مواصلة تحديد الوجهة.':'Slow connection: cached map tiles will appear, and you can continue selecting your destination.','الاتصال بطيء':'Slow connection','تم تحميل أجزاء الخريطة المتاحة':'Available map tiles loaded','موقع الانطلاق المحدد':'Pickup location selected','جارٍ تحديد الاسم...':'Finding name…','نقطة توقف محددة':'Stop selected','الوجهة المحددة':'Destination selected','تم تحديد موقع الوجهة على الخريطة باللون الأحمر':'Destination marked in red on the map','الوجهة المحددة على الخريطة':'Destination selected on map','الموقع الجغرافي غير مدعوم في هذا الجهاز':'Geolocation is not supported on this device','موقعك الحالي':'Your current location','اسمح للتطبيق بالوصول إلى الموقع حتى تظهر مواقع السائقين':'Allow location access to show driver locations','جارٍ حساب مسار الطريق والمسافة والوقت التقريبي...':'Calculating route, distance and estimated time…','تعذر الوصول إلى خدمة المسارات':'Could not reach the routing service','لا يوجد مسار طرق متاح بين النقطتين':'No road route is available between these points','مسافة الطريق التقريبية:':'Approximate road distance:','الوقت بالسيارة:':'Driving time:','دقيقة':'minutes','ساعة و':'hour and ','تم حساب المسار. المسافة':'Route calculated. Distance','الوقت التقريبي':'Estimated time','تعذر حساب مسار الطرق حالياً. يمكنك متابعة تحديد الوجهة؛ سيبقى موقعك والوجهة محفوظين.':'Could not calculate a road route now. You can continue selecting your destination; pickup and destination will remain saved.','السائقون المتاحون ظاهرون على الخريطة':'Available drivers are shown on the map','تحديث اقتصادي للبيانات':'Data-saving refresh','لم يظهر سائق متاح قريب حالياً. تأكد أن السائق فعّل استقبال الرحلات.':'No nearby available driver found. Make sure drivers have enabled trip requests.','الاتصال ضعيف أو منقطع؛ نحتفظ بآخر مواقع السائقين المحمّلة ونحاول لاحقاً.':'Connection is weak or lost; we keep the last loaded driver locations and retry later.','سيدان اقتصادية':'Economy sedan','كل أنواع السيارات':'All vehicle types',
 'هذا التطبيق مخصص لـ السائق':'This app is for drivers only','حجم الصورة كبير. التقط صورة أوضح بحجم أصغر.':'Image is too large. Take a clearer, smaller photo.','إجمالي حجم الصور كبير. اختر صوراً أصغر.':'Total image size is too large. Choose smaller images.','تعذر الاتصال بالخادم':'Could not connect to server','رصيد المحفظة':'Wallet balance','تغيير المظهر':'Change appearance','جارٍ تجهيز التطبيق...':'Preparing app…','تحديث الصفحة':'Refresh page','نوع السيارة':'Vehicle type','الموديل':'Model','اللون':'Color','رقم اللوحة':'Plate number','رقم الملكية':'Registration number',
 'إدارة مشواري':'Meshwari Administration','لوحة إشراف مستقلة':'Independent administration dashboard','طلبات معلقة':'Pending requests','غير نشطة +6 أشهر':'Inactive for 6+ months','موقوفة مؤقتاً':'Temporarily suspended','سياسات اعتماد الحسابات':'Account approval policies','سياسة اعتماد حسابات الركاب':'Passenger account approval policy','سياسة اعتماد حسابات السائقين':'Driver account approval policy','بموافقة الإدارة':'Admin approval','اعتماد تلقائي':'Automatic approval','حالة التحقق':'Verification status','إيقاف مؤقت':'Suspend','إعادة تفعيل':'Reactivate','إغلاق الحساب':'Close account','حذف البيانات نهائياً':'Permanently erase data','دخول آمن':'Secure sign-in','دخول الإدارة':'Administrator sign-in','نسيت كلمة المرور؟':'Forgot password?','إعداد حساب المدير لأول مرة':'Set up the first administrator','رمز التهيئة من إعدادات الخادم':'Setup secret from server settings','استعادة كلمة مرور المدير':'Recover administrator password','رمز الاستعادة':'Recovery code','إصدار رمز استعادة طارئ':'Issue emergency recovery code','إعدادات أمان المدير':'Administrator security settings','طريقة قفل لوحة الإدارة':'Administration lock method','اختر أربع نقاط مختلفة على الأقل وارسم النمط نفسه عند فتح الإدارة.':'Choose at least four different points and repeat the same pattern when opening administration.','يجب أن يحتوي النمط على أربع نقاط مختلفة على الأقل.':'The pattern must contain at least four different points.','افتح لوحة الإدارة':'Unlock administration','ارسم نمط الحماية للمتابعة.':'Draw your security pattern to continue.','كلمة المرور الحالية':'Current password','استخدم 12 حرفاً على الأقل.':'Use at least 12 characters.','إنشاء رمز استعادة جديد':'Generate a new recovery code','تم تغيير كلمة المرور وتحديث الجلسة.':'Password changed and session renewed.','كلمتا المرور غير متطابقتين':'Passwords do not match','آخر استخدام':'Last activity','تاريخ التسجيل':'Registration date','اكتب سبب العملية:':'Enter a reason:','أدخل كلمة مرور المدير الحالية:':'Enter the current administrator password:','هل تريد إغلاق الحساب؟ لن يستطيع صاحبه استخدام الخدمة.':'Close this account? Its owner will no longer be able to use the service.','مستندات التسجيل':'Registration documents','عرض الصور والمستندات':'View photos and documents','لا توجد مستندات مرفوعة':'No documents uploaded','وثائق السيارة':'Vehicle documents','تعذر تحميل المستندات':'Could not load documents','المديرون والصلاحيات':'Managers and permissions','مركز الإدارة والتحكم':'Administration and control center','القائمة الرئيسية':'Main menu','المدير الرئيسي':'Owner administrator','مساحة العمل':'Workspace','نظرة عامة على العمليات':'Operations overview','النظام متصل':'System online','خريطة العمليات':'Operations map','مباشر عند توفر المواقع':'Live when locations are available','جارٍ تحميل مواقع السائقين':'Loading driver locations','متاح':'Available','مشغول':'Busy','مرحباً بك في إدارة مشواري':'Welcome to Meshwari Administration','تابع أداء المنصة وأدر العمليات من مكان واحد':'Monitor platform performance and manage operations in one place','لوحة تحكم المدير':'Administrator dashboard','اختصارات الإدارة':'Administration shortcuts','اختبار تخزين':'Storage test','الصلاحيات الممنوحة':'Assigned permissions','مدير مفوض':'Delegated administrator','لوحة المدير المفوض':'Delegated administrator dashboard','تظهر هنا الوظائف التي منحك المدير الرئيسي صلاحيتها فقط.':'Only functions granted by the owner administrator appear here.','لا توجد صلاحيات مفعلة لهذا الحساب.':'No permissions are enabled for this account.','إدارة المديرين المفوضين':'Manage delegated administrators','إنشاء مدير مفوض':'Create delegated administrator','حفظ الصلاحيات':'Save permissions','لا يوجد مديرون مفوضون بعد':'No delegated administrators yet','إعدادات إرسال رمز التفعيل عبر واتساب':'WhatsApp activation code settings','تفعيل الإرسال التلقائي':'Enable automatic sending','اسم قالب OTP المعتمد في Meta':'Meta-approved OTP template name','لغة القالب (مثل ar أو en)':'Template language (e.g. ar or en)','إصدار رمز تفعيل':'Issue activation code','لا توجد حسابات معتمدة':'No approved accounts'
 });
 const originalText=new WeakMap(),originalAttrs=new WeakMap();
 function translateText(value,toEnglish){
  const raw=String(value??''),trimmed=raw.trim();if(!trimmed)return raw;
  let result=trimmed;
  if(toEnglish){
   if(translations[trimmed])result=translations[trimmed];
   else {for(const [ar,en] of Object.entries(translations)){if(trimmed.startsWith(ar)&&ar.length>3){result=en+trimmed.slice(ar.length);break}}}
  }else{
   for(const [ar,en] of Object.entries(translations)){if(trimmed===en){result=ar;break}if(trimmed.startsWith(en)&&en.length>3){result=ar+trimmed.slice(en.length);break}}
  }
  return result===trimmed?raw:raw.replace(trimmed,result);
 }
 function translateDocument(){
  const en=prefs.language==='en';
  const walker=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
  let node;while((node=walker.nextNode())){
   if(node.parentElement?.closest('script,style,textarea,[contenteditable="true"]'))continue;
   if(!originalText.has(node))originalText.set(node,node.nodeValue);
   const original=originalText.get(node),next=translateText(original,en);
   if(node.nodeValue!==next)node.nodeValue=next;
  }
  document.querySelectorAll('input[placeholder],textarea[placeholder],button[aria-label],button[title],[aria-label]').forEach(el=>{
   let saved=originalAttrs.get(el);if(!saved){saved={};originalAttrs.set(el,saved)}
   ['placeholder','aria-label','title'].forEach(a=>{if(el.hasAttribute(a)){if(!(a in saved))saved[a]=el.getAttribute(a);const next=translateText(saved[a],en);if(el.getAttribute(a)!==next)el.setAttribute(a,next)}})
  });
 }
 function applyLanguage(){
  document.documentElement.lang=prefs.language;
  document.documentElement.dir=prefs.language==='ar'?'rtl':'ltr';
  document.documentElement.dataset.language=prefs.language;
  try{localStorage.setItem('mw_map_preferences_v1',JSON.stringify(prefs));localStorage.setItem('mw_lang',prefs.language);localStorage.setItem('mw_admin_lang',prefs.language)}catch(_){}
  if(document.body)translateDocument();
  const titleOriginal=document.documentElement.dataset.mwOriginalTitle||document.title;
  document.documentElement.dataset.mwOriginalTitle=titleOriginal;
  document.title=translateText(titleOriginal,prefs.language==='en');
  window.dispatchEvent(new CustomEvent('meshwari:language-changed',{detail:{language:prefs.language}}));
 }
 function loadMapLibre(){if(window.maplibregl)return Promise.resolve();if(window.__mwMapLibrePromise)return window.__mwMapLibrePromise;window.__mwMapLibrePromise=new Promise((resolve,reject)=>{const css=document.createElement('link');css.rel='stylesheet';css.href='https://unpkg.com/maplibre-gl@5.6.1/dist/maplibre-gl.css';document.head.appendChild(css);const script=document.createElement('script');script.src='https://unpkg.com/maplibre-gl@5.6.1/dist/maplibre-gl.js';script.onload=resolve;script.onerror=()=>reject(new Error('تعذر تحميل محرك الخريطة ثلاثية الأبعاد'));document.head.appendChild(script)});return window.__mwMapLibrePromise;}
 function close3DPreview(){if(previewMap){previewMap.remove();previewMap=null}document.getElementById('mwMap3DOverlay')?.remove()}
 async function open3DPreview(){
  if(document.getElementById('mwMap3DOverlay'))return;
  const overlay=add('div',{id:'mwMap3DOverlay'},document.body);overlay.style.cssText='position:fixed;inset:0;z-index:1250;background:#081522;display:flex;flex-direction:column';
  const bar=add('div',{},overlay);bar.style.cssText='padding:12px;display:flex;gap:10px;align-items:center;color:white;background:#071b2c';add('b',{},bar,prefs.language==='en'?'3D map':'الخريطة ثلاثية الأبعاد');const close=add('button',{type:'button'},bar,prefs.language==='en'?'Close':'إغلاق');close.style.cssText='margin-inline-start:auto;background:#fff;color:#10251d';close.onclick=()=>{prefs.view='2d';const sel=document.querySelector('[data-pref="view"]');if(sel)sel.value='2d';save();close3DPreview()};const mapEl=add('div',{id:'mwMap3DCanvas'},overlay);mapEl.style.cssText='flex:1;min-height:0';
  try{await loadMapLibre();if(!document.getElementById('mwMap3DCanvas'))return;let center=[49.125,14.5404],zoom=14;
   if(navigator.geolocation){try{const pos=await new Promise((resolve,reject)=>navigator.geolocation.getCurrentPosition(resolve,reject,{enableHighAccuracy:true,timeout:7000,maximumAge:60000}));center=[pos.coords.longitude,pos.coords.latitude]}catch(_){}}
   previewMap=new maplibregl.Map({container:mapEl,style:'https://tiles.openfreemap.org/styles/liberty',center,zoom,pitch:58,antialias:true});previewMap.addControl(new maplibregl.NavigationControl({visualizePitch:true}),'top-right');previewMap.on('load',()=>{try{const source=previewMap.getStyle().sources?.openmaptiles;if(source&&!previewMap.getLayer('mw-settings-buildings'))previewMap.addLayer({id:'mw-settings-buildings',source:'openmaptiles','source-layer':'building',type:'fill-extrusion',minzoom:13,paint:{'fill-extrusion-color':['interpolate',['linear'],['coalesce',['get','render_height'],['get','height'],8],0,'#d7e0e8',80,'#8295a8'],'fill-extrusion-height':['coalesce',['get','render_height'],['get','height'],8],'fill-extrusion-base':['coalesce',['get','render_min_height'],0],'fill-extrusion-opacity':.86}})}catch(e){console.warn('3D building data unavailable',e)};if(prefs.followHeading)enableHeading()});
  }catch(e){add('p',{},overlay,e.message)}
 }
 function enableHeading(){if(headingHandler)return;headingHandler=e=>{let h=Number.isFinite(e.webkitCompassHeading)?e.webkitCompassHeading:Number.isFinite(e.alpha)?(360-e.alpha)%360:NaN;if(!Number.isFinite(h))return;heading=h;if(previewMap)previewMap.setBearing(heading);window.dispatchEvent(new CustomEvent('meshwari:heading',{detail:{heading}}))};if(typeof DeviceOrientationEvent!=='undefined'&&typeof DeviceOrientationEvent.requestPermission==='function'){DeviceOrientationEvent.requestPermission().then(v=>{if(v==='granted')window.addEventListener('deviceorientation',headingHandler,true)}).catch(()=>{})}else if(typeof DeviceOrientationEvent!=='undefined')window.addEventListener('deviceorientation',headingHandler,true)}
 async function applyOrientation(){
  if(prefs.orientation==='auto'){try{if(screen.orientation?.unlock)screen.orientation.unlock()}catch(_){}return true;}
  try{
   if(!screen.orientation||typeof screen.orientation.lock!=='function')throw new Error('orientation-lock-unsupported');
   await screen.orientation.lock(prefs.orientation);
   return true;
  }catch(e){console.info('Screen orientation lock is unavailable in this browser/WebView or outside an allowed user gesture.',e);return false;}
 }
 window.MeshwariMapSettings={
  get:()=>({...prefs}),
  setLanguage(language){if(language!=='ar'&&language!=='en')return false;prefs.language=language;save();applyLanguage();return true},
  translate(value){return translateText(value,prefs.language==='en')},
  formatDistance(meters){const m=Math.max(0,Number(meters)||0);const en=prefs.language==='en';if(prefs.distanceUnit==='m')return Math.round(m).toLocaleString(en?'en-US':'ar')+(en?' m':' م');if(prefs.distanceUnit==='mi')return (m/1609.344).toLocaleString(en?'en-US':'ar',{maximumFractionDigits:2})+(en?' mi':' ميل');return (m/1000).toLocaleString(en?'en-US':'ar',{minimumFractionDigits:1,maximumFractionDigits:2})+(en?' km':' كم')},
  speak(message){if(!prefs.voice||!('speechSynthesis'in window))return false;try{speechSynthesis.cancel();const u=new SpeechSynthesisUtterance(String(message||''));u.lang=prefs.language==='en'&&prefs.voiceLanguage==='ar-YE'?'en-US':prefs.voiceLanguage; speechSynthesis.speak(u);return true}catch(e){return false}},
  applyOrientation,open3DPreview,close3DPreview,enableHeading
 };
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',build,{once:true});else build();
})();

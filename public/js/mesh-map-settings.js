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
  formatDistance(meters){const m=Math.max(0,Number(meters)||0);const en=prefs.language==='en';if(prefs.distanceUnit==='m')return Math.round(m).toLocaleString(en?'en-US':'ar')+(en?' m':' م');if(prefs.distanceUnit==='mi')return (m/1609.344).toLocaleString(en?'en-US':'ar',{maximumFractionDigits:2})+(en?' mi':' ميل');return (m/1000).toLocaleString(en?'en-US':'ar',{minimumFractionDigits:1,maximumFractionDigits:2})+(en?' km':' كم')},
  speak(message){if(!prefs.voice||!('speechSynthesis'in window))return false;try{speechSynthesis.cancel();const u=new SpeechSynthesisUtterance(String(message||''));u.lang=prefs.language==='en'&&prefs.voiceLanguage==='ar-YE'?'en-US':prefs.voiceLanguage; speechSynthesis.speak(u);return true}catch(e){return false}},
  applyOrientation,open3DPreview,close3DPreview,enableHeading
 };
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',build,{once:true});else build();
})();

'use strict';
const crypto = require('crypto');
const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');
const configured = Boolean(process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY && process.env.R2_BUCKET_NAME);
let client;
function getClient(){ if(!configured) throw new Error('Cloudflare R2 storage is not configured'); if(!client) client=new S3Client({region:'auto',endpoint:process.env.R2_ENDPOINT || `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,credentials:{accessKeyId:process.env.R2_ACCESS_KEY_ID,secretAccessKey:process.env.R2_SECRET_ACCESS_KEY},forcePathStyle:true}); return client; }
const passengerTypes=new Set(['national_id_front','national_id_back']);
const driverTypes=new Set(['national_id_front','national_id_back','vehicle_documents','driver_selfie','vehicle_photo']);
function prepare(input,role,options={}){ if(!Array.isArray(input)) throw new Error('أرفق صور الهوية المطلوبة'); if(!['passenger','driver'].includes(role)) throw new Error('نوع الحساب غير صالح للمستندات'); const allowed=role==='driver'?driverTypes:passengerTypes; const required=role==='driver'?['national_id_front','national_id_back','vehicle_documents','driver_selfie','vehicle_photo']:['national_id_front','national_id_back']; const counts={}; let total=0; const docs=[]; for(const item of input){ const type=String(item?.type||''); if(!allowed.has(type)) throw new Error('نوع المستند غير مسموح لهذا النوع من الحسابات'); const m=/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(item?.dataUrl||'')); if(!m) throw new Error('صيغة صورة غير مدعومة'); const body=Buffer.from(m[2],'base64'); if(!body.length||body.length>3*1024*1024) throw new Error('حجم الصورة غير مسموح'); const jpeg=m[1]==='image/jpeg'&&body[0]===255&&body[1]===216&&body[2]===255; const png=m[1]==='image/png'&&body.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])); const webp=m[1]==='image/webp'&&body.toString('ascii',0,4)==='RIFF'&&body.toString('ascii',8,12)==='WEBP'; if(!jpeg&&!png&&!webp) throw new Error('محتوى الصورة غير صالح'); total+=body.length; counts[type]=(counts[type]||0)+1; if(counts[type]>(type==='vehicle_documents'?3:1)) throw new Error('عدد الصور غير مسموح'); docs.push({type,body,contentType:m[1],ext:m[1]==='image/jpeg'?'jpg':m[1]==='image/png'?'png':'webp',fileName:String(item.fileName||'document').replace(/[^\w.\-ء-ي]/g,'_').slice(0,120)}); } if(total>12*1024*1024||(!options.allowPartial&&required.some(t=>!counts[t]))||(!docs.length)) throw new Error('أكمل مستندات التسجيل المطلوبة'); return docs; }
async function put(accountId,doc){ const key=`identity/${accountId}/${crypto.randomUUID()}.${doc.ext}`; await getClient().send(new PutObjectCommand({Bucket:process.env.R2_BUCKET_NAME,Key:key,Body:doc.body,ContentType:doc.contentType,CacheControl:'private, no-store'})); return key; }
async function get(key){return getClient().send(new GetObjectCommand({Bucket:process.env.R2_BUCKET_NAME,Key:key}));}
async function remove(key){if(!key)return;if(!configured)throw new Error('Cloudflare R2 storage is not configured');await getClient().send(new DeleteObjectCommand({Bucket:process.env.R2_BUCKET_NAME,Key:key}));}
async function selfTest(){
  const key=`diagnostics/${crypto.randomUUID()}.txt`;
  const payload=Buffer.from('Meshwari private R2 storage self-test','utf8');
  let stage='upload';
  let putAttempted=false;
  let writeRead=false;
  let cleanup='not_needed';
  let failure=null;
  try{
    putAttempted=true;
    await getClient().send(new PutObjectCommand({
      Bucket:process.env.R2_BUCKET_NAME,Key:key,Body:payload,
      ContentType:'text/plain; charset=utf-8',CacheControl:'private, no-store'
    }));
    stage='read';
    const object=await getClient().send(new GetObjectCommand({Bucket:process.env.R2_BUCKET_NAME,Key:key}));
    const bytes=Buffer.from(await object.Body.transformToByteArray());
    if(!bytes.equals(payload))throw new Error('R2 self-test payload mismatch');
    writeRead=true;
  }catch(error){
    failure=stage;
  }finally{
    if(putAttempted){
      try{
        await getClient().send(new DeleteObjectCommand({Bucket:process.env.R2_BUCKET_NAME,Key:key}));
        cleanup='deleted';
      }catch(error){
        cleanup='failed';
        failure=failure||'cleanup';
        console.error('R2 self-test cleanup failed; diagnostic object may remain:',error.message);
      }
    }
  }
  return {ok:!failure&&writeRead&&cleanup==='deleted',writeRead,cleanup,failure};
}
module.exports={configured,prepare,put,get,remove,selfTest};

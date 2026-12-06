// Candidate encryption primitive only. A trusted, authenticated credential owner
// supplies the key and exact tenant/supplier/revision. No HTTP route or logging.
const enc=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true});
const label=x=>typeof x==='string'&&x.trim().length>0&&x.length<=200;
const base64=bytes=>btoa(String.fromCharCode(...bytes));
function bytes(value,max){if(typeof value!=='string'||value.length>max||! /^[A-Za-z0-9+/]+={0,2}$/.test(value))throw Error('INVALID_CREDENTIAL_ENVELOPE');try{return Uint8Array.from(atob(value),c=>c.charCodeAt(0))}catch{throw Error('INVALID_CREDENTIAL_ENVELOPE')}}
function aad({tenantId,supplierId,revision,keyId}){
 if(!label(tenantId)||!label(supplierId)||!label(keyId)||!Number.isSafeInteger(revision)||revision<1)throw Error('INVALID_CREDENTIAL_SCOPE');
 return enc.encode(JSON.stringify(['supplier-portal-credential.v1',tenantId,supplierId,revision,keyId]));
}
async function keyFor(secret){
 const raw=bytes(secret,64);if(raw.length!==32)throw Error('INVALID_CREDENTIAL_KEY');
 return crypto.subtle.importKey('raw',raw,{name:'AES-GCM'},false,['encrypt','decrypt']);
}
export async function encryptSupplierPortalCredential({scope,secret,username,password}){
 if(typeof username!=='string'||!username.trim()||username.length>512||typeof password!=='string'||!password.length||password.length>2048)throw Error('INVALID_PORTAL_CREDENTIAL');
 const additionalData=aad(scope),key=await keyFor(secret),iv=crypto.getRandomValues(new Uint8Array(12));
 const plaintext=enc.encode(JSON.stringify({username,password}));
 try{const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData,tagLength:128},key,plaintext);return {version:1,keyId:scope.keyId,iv:base64(iv),ciphertext:base64(new Uint8Array(ciphertext))}}
 finally{plaintext.fill(0)}
}
export async function decryptSupplierPortalCredential({scope,secret,envelope}){
 const additionalData=aad(scope);
 if(!envelope||envelope.version!==1||envelope.keyId!==scope.keyId)throw Error('INVALID_CREDENTIAL_ENVELOPE');
 const iv=bytes(envelope.iv,32),ciphertext=bytes(envelope.ciphertext,32768);
 if(iv.length!==12||ciphertext.length<17)throw Error('INVALID_CREDENTIAL_ENVELOPE');
 const key=await keyFor(secret);
 let raw;try{raw=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData,tagLength:128},key,ciphertext));const v=JSON.parse(dec.decode(raw));if(typeof v.username!=='string'||typeof v.password!=='string')throw Error('INVALID');return {username:v.username,password:v.password}}catch{throw Error('CREDENTIAL_DECRYPTION_FAILED')}finally{raw?.fill(0)}
}

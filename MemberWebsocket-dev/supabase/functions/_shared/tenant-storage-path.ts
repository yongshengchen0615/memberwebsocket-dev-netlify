export const tenantStoragePath=(path:unknown,tenantId:string)=>{
 const p=String(path||'');if(!p||p.startsWith('/')||p.split('/').some(x=>x==='..'||x==='.')||p.includes('\\'))throw Error('INVALID_STORAGE_PATH');
 return tenantId+'/'+p;
};

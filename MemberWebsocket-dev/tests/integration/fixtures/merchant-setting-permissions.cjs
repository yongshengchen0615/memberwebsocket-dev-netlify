const path=require('node:path'),fs=require('node:fs');
const dir=path.resolve(__dirname,'../../../supabase/migrations');
module.exports=async(db)=>{
 const exists=async f=>(await db.query('select to_regprocedure($1) is not null as present',[f])).rows[0].present;
 if(!await exists('public.platform_save_title_for_merchant(text,uuid,timestamptz,integer,uuid,text,text)'))
  await db.exec(fs.readFileSync(path.join(dir,'20261102113000_merchant_client_page_titles.sql'),'utf8'));
 if(!await exists('public.platform_operator_authorization(text,uuid,timestamptz)')){
  for(const file of ['20261203175500_merchant_operator_admin_access.sql','20261203194500_root_operator_review_remove.sql'])
   await db.exec(fs.readFileSync(path.join(dir,file),'utf8'));
 }
 if(!await exists('public.platform_merchant_setting_context(text,uuid,timestamptz)'))
  await db.exec(fs.readFileSync(path.join(dir,'20261204110000_merchant_admin_setting_permissions.sql'),'utf8'));
};

// Root-reviewed merchant operators receive only the intersection of tenant
// features and their own grant. Never infer rights from notification bindings.
export function operatorFeatureScope(tenantFeatures,operatorGrants){
 if(!tenantFeatures||typeof tenantFeatures!=='object'||Array.isArray(tenantFeatures)
   ||!operatorGrants||typeof operatorGrants!=='object'||Array.isArray(operatorGrants))return null;
 const scoped=Object.create(null);
 for(const [feature,enabled] of Object.entries(tenantFeatures)){
  if(feature==='technician'){
   // Merchant-level revocation follows the operator into the booking workspace,
   // but is not itself a grant of operator or booking access.
   if(enabled===false)scoped[feature]=false;
   continue;
  }
  scoped[feature]=enabled===true&&Object.hasOwn(operatorGrants,feature)
    &&operatorGrants[feature]===true;
 }
 return Object.values(scoped).some(Boolean)?scoped:null;
}

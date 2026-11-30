// Deterministic decision aid. Prices are historical CLP per physical unit, not supplier offers.
export function comparePurchaseOptions(relations,requiredUnits){
 const target=Number(requiredUnits);
 if(!Number.isFinite(target)||target<=0||target>1e7)throw new Error('Cantidad física fuera de rango');
 return (relations||[]).map(r=>{
  const pack=Number(r.unitsPerOrderUnit),minimum=Number(r.minimumQuantity??0),multiple=Number(r.quantityMultiple??1),price=Number(r.lastGrossUnitPrice);
  if(!Number.isFinite(pack)||pack<=0||!Number.isFinite(multiple)||multiple<=0||!Number.isFinite(minimum)||minimum<0)return{supplierId:r.supplierId,supplierName:r.supplierName,eligible:false,reason:'Formato inválido'};
  const qty=Math.ceil((Math.max(target/pack,minimum)/multiple)-1e-9)*multiple;
  const quantity=Number(qty.toFixed(6)),physicalUnits=Number((quantity*pack).toFixed(6));
  const known=Number.isFinite(price)&&price>0;
  return{supplierId:r.supplierId,supplierName:r.supplierName,relationId:r.id,eligible:true,orderUnit:r.orderUnit,quantity,physicalUnits,excessUnits:Number(Math.max(0,physicalUnits-target).toFixed(6)),pricePerPhysicalUnit:known?price:null,estimatedGross:known?Math.round(physicalUnits*price):null};
 }).sort((a,b)=>(a.estimatedGross??Infinity)-(b.estimatedGross??Infinity)||String(a.supplierName||'').localeCompare(String(b.supplierName||'')));
}
